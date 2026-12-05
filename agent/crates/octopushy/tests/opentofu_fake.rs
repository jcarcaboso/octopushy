//! The opentofu executor with the `local` runtime and a fake `tofu` script that
//! records its arguments and environment.

mod common;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use octopushy::attempts::logs::{AttemptLogger, LogBuffer};
use octopushy::executors::opentofu::archive;
use octopushy::executors::opentofu::state::{self, Snapshots};
use octopushy::executors::{self, ExecContext, ExecutorConfig, Failure, Secrets, Success};
use octopushy::masking::Masker;
use octopushy::tools::{RuntimeKind, ToolRuntime};
use octopushy_proto::v1::{Artifact, LogStream};
use serde_json::{Value, json};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

const PVE_TOKEN: &str = "octopushy@pve!agent=5ec2e7-70ke-n000-aaaa-bbbbbbbbbbbb";
const EXTRA_SECRET: &str = "extra-pa55word";

const FAKE_TOFU: &str = r#"#!/bin/bash
set -u
REC="@REC@"
printf '%s\n' "$*" >> "$REC/args.log"
printf '%s\n' "$PWD" >> "$REC/cwd.log"
state=""
if [ -f octopushy_backend.tf.json ] && grep -q '"local"' octopushy_backend.tf.json; then
  state=$(sed -E 's/.*"path":"([^"]*)".*/\1/' octopushy_backend.tf.json)
fi
{ echo "=== $1"; env | sort; } >> "$REC/env.log"
last="${@: -1}"
case "$1" in
  version)
    echo '{"terraform_version":"1.13.1","platform":"linux_amd64","provider_selections":{}}' ;;
  init)
    if [ -n "${TF_VAR_FAKE_INIT_FAILS:-}" ]; then
      n=$(cat "$REC/init-fails" 2>/dev/null || echo 0)
      if [ "$n" -lt "$TF_VAR_FAKE_INIT_FAILS" ]; then
        echo $((n + 1)) > "$REC/init-fails"
        echo "Error: Failed to query available provider packages: 502 Bad Gateway" >&2
        exit 1
      fi
    fi
    [ -f octopushy_backend.tf.json ] || { echo "no backend file" >&2; exit 1; }
    cp octopushy_backend.tf.json "$REC/backend.json"
    cp octopushy.auto.tfvars.json "$REC/tfvars.json"
    if [ -f .terraform.lock.hcl ]; then cp .terraform.lock.hcl "$REC/lock-at-init.hcl"; fi
    [ -f .terraform.lock.hcl ] || echo '# lock written by init' > .terraform.lock.hcl
    mkdir -p .terraform
    echo "Initializing the backend..."
    echo "OpenTofu has been successfully initialized!" ;;
  workspace)
    echo "Switched to workspace \"$last\"." ;;
  plan)
    out=""; destroy=0
    for a in "$@"; do case "$a" in -out=*) out="${a#-out=}" ;; -destroy) destroy=1 ;; esac; done
    echo "PLAN destroy=$destroy" > "$out"
    case "${TF_VAR_FAKE_LINK:-}" in
      plan) rm "$out"; ln -s "$REC/args.log" "$out" ;;
      lock) rm .terraform.lock.hcl; ln -s "$REC/args.log" .terraform.lock.hcl ;;
    esac
    if [ -n "$state" ] && [ -f "$state" ]; then cp "$state" "$REC/state-at-plan.json"; fi
    if [ -e .octopushy-images ]; then ls -A .octopushy-images > "$REC/images-at-plan.txt"; fi
    if [ -n "${TF_VAR_FAKE_PLAN_SLEEP:-}" ]; then sleep "$TF_VAR_FAKE_PLAN_SLEEP"; fi
    echo "Plan: 2 to add, 1 to change, 1 to destroy."
    echo "debug: provider token $PROXMOX_VE_API_TOKEN" >&2
    # What a saved plan or state would let the tool print: a value nothing in the environment holds.
    if [ -f "$REC/diagnostics.txt" ]; then echo "diagnostics: $(cat "$REC/diagnostics.txt")" >&2; fi
    exit "${TF_VAR_FAKE_PLAN_EXIT:-2}" ;;
  show)
    if grep -q 'destroy=1' "$last"; then
      echo '{"resource_changes":[{"address":"proxmox_virtual_environment_vm.guest","type":"proxmox_virtual_environment_vm","name":"guest","change":{"actions":["delete"]}}]}'
    else
      cat <<'JSON'
{"format_version":"1.2","resource_changes":[
 {"address":"terraform_data.a","type":"terraform_data","name":"a","change":{"actions":["create"]}},
 {"address":"terraform_data.b","type":"terraform_data","name":"b","change":{"actions":["update"]}},
 {"address":"terraform_data.c","type":"terraform_data","name":"c","change":{"actions":["delete","create"]}},
 {"address":"terraform_data.d","type":"terraform_data","name":"d","change":{"actions":["no-op"]}},
 {"address":"data.x.y","type":"x","name":"y","change":{"actions":["read"]}}
],"configuration":{"note":"PLAN-JSON-MUST-NOT-BE-LOGGED"}}
JSON
    fi ;;
  apply)
    grep -q PLAN "$last" || { echo "not a plan: $last" >&2; exit 1; }
    if [ -e .octopushy-images ]; then ls -A .octopushy-images > "$REC/images-at-apply.txt"; fi
    if [ -n "$state" ]; then
      [ -f "$state" ] && cp "$state" "$REC/state-at-apply.json"
      echo '{"version":4,"serial":8,"lineage":"l"}' > "$state"
    fi
    if [ "${TF_VAR_FAKE_LINK:-}" = state ]; then rm "$state"; ln -s "$REC/args.log" "$state"; fi
    if [ -n "${TF_VAR_FAKE_GRACEFUL:-}" ]; then
      trap 'echo "{\"version\":4,\"serial\":10,\"lineage\":\"l\"}" > "$state"; echo interrupted > "$REC/stopped"; exit 0' INT
    fi
    touch "$REC/apply-started"
    if [ -n "${TF_VAR_FAKE_APPLY_SLEEP:-}" ]; then sleep "$TF_VAR_FAKE_APPLY_SLEEP"; fi
    if [ -n "${TF_VAR_FAKE_ERRORED:-}" ]; then echo '{"version":4,"serial":9,"lineage":"l"}' > errored.tfstate; fi
    if [ -n "${TF_VAR_FAKE_NOT_SAVED:-}" ]; then
      echo 'Error: Failed to persist state to backend' >&2
      for i in $(seq 1 30); do echo "more diagnostics $i" >&2; done
    fi
    if [ -n "${TF_VAR_FAKE_QUOTED:-}" ]; then echo 'Error running command: Failed to persist state to backend' >&2; fi
    echo "Apply complete! Resources: 2 added. token=$PROXMOX_VE_API_TOKEN"
    exit "${TF_VAR_FAKE_APPLY_EXIT:-0}" ;;
  output)
    echo '{"vm_id":{"sensitive":false,"type":"number","value":210},"ipv4_addresses":{"sensitive":false,"type":"tuple","value":[["10.1.0.21"]]},"root_password":{"sensitive":true,"type":"string","value":"hunter2"}}' ;;
  *) echo "unknown command $1" >&2; exit 1 ;;
esac
"#;

struct Fixture {
    dir: tempfile::TempDir,
    rec: PathBuf,
    cfg: ExecutorConfig,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let rec = dir.path().join("rec");
        std::fs::create_dir_all(&rec).unwrap();
        let tofu = dir.path().join("bin/tofu");
        std::fs::create_dir_all(tofu.parent().unwrap()).unwrap();
        std::fs::write(&tofu, FAKE_TOFU.replace("@REC@", &rec.to_string_lossy())).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tofu, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut runtime = ToolRuntime::new(RuntimeKind::Local, None, tofu, None);
        runtime.kill_grace = Duration::from_secs(1);
        let cfg = ExecutorConfig {
            runtime,
            provider_cache: dir.path().join("cache"),
            poll_interval: Duration::from_millis(10),
            proxmox_timeout: Duration::from_secs(1),
            retry_delay: Duration::from_millis(1),
            server: Default::default(),
            nix: Default::default(),
        };
        Self { dir, rec, cfg }
    }

    fn read(&self, name: &str) -> String {
        std::fs::read_to_string(self.rec.join(name)).unwrap_or_default()
    }

    fn reset(&self) {
        std::fs::remove_dir_all(&self.rec).unwrap();
        std::fs::create_dir_all(&self.rec).unwrap();
    }
}

fn repo_tar(lock: Option<&str>) -> Vec<u8> {
    let mut files: Vec<(&str, &[u8])> = vec![
        (
            "modules/opentofu/test-vm/main.tf",
            b"resource \"terraform_data\" \"a\" {}\n",
        ),
        ("README.md", b"lab repo\n"),
    ];
    let lock_path = "modules/opentofu/test-vm/.terraform.lock.hcl";
    if let Some(l) = lock {
        files.push((lock_path, l.as_bytes()));
    }
    archive::pack(&files).unwrap()
}

fn input(destroy: bool, extra_env: Value) -> Value {
    let mut env =
        json!({ "PROXMOX_VE_ENDPOINT": "https://10.1.0.10:8006/", "PROXMOX_VE_INSECURE": "true" });
    for (k, v) in extra_env.as_object().unwrap() {
        env[k] = v.clone();
    }
    json!({
        "stack": "home.korriban.krb-crt-01",
        "root": "modules/opentofu/test-vm",
        "image": "ghcr.io/opentofu/opentofu:1.13.1",
        "variables": { "octopushy": { "stack": "home.korriban.krb-crt-01" }, "guest": { "vmid": 210 } },
        "env": env,
        "secretEnv": { "PROXMOX_VE_API_TOKEN": "proxmox.token", "TF_VAR_extra_secret": "extra.secret" },
        "destroy": destroy,
        "someFutureField": true
    })
}

struct Run {
    result: Result<Success, Failure>,
    lines: Vec<(i32, String)>,
    workspace: PathBuf,
    snapshots: Snapshots,
}

async fn run(
    fx: &Fixture,
    id: &str,
    action: &str,
    input: &Value,
    files: Vec<u8>,
    artifacts: Vec<Artifact>,
    cancel: CancellationToken,
) -> Run {
    let secrets = HashMap::from([
        ("proxmox.token".to_owned(), PVE_TOKEN.to_owned()),
        ("extra.secret".to_owned(), EXTRA_SECRET.to_owned()),
    ]);
    let buffer = Arc::new(LogBuffer::default());
    let masker = Arc::new(Masker::new(secrets.values().map(String::as_str)));
    let workspace = fx.dir.path().join("work").join(id);
    std::fs::create_dir_all(&workspace).unwrap();
    octopushy::attempts::workspace::init(&workspace, id, "opentofu", action, true).unwrap();
    octopushy::attempts::workspace::mark_running(&workspace).unwrap();
    let ctx = ExecContext {
        attempt_id: id.into(),
        action: action.into(),
        input_json: input.to_string(),
        secrets: Secrets::new(secrets),
        files_tar_gz: files,
        artifacts,
        workspace: workspace.clone(),
        log: AttemptLogger::new(buffer.clone(), masker, Arc::new(Notify::new())),
        cancel,
        mutating: true,
        snapshots: Default::default(),
        tool_user: None,
    };
    let result = executors::run(&fx.cfg, "opentofu", &ctx).await;
    let lines = buffer
        .batch_from(0, usize::MAX)
        .map(|(_, l)| l.into_iter().map(|x| (x.stream, x.text)).collect())
        .unwrap_or_default();
    Run {
        result,
        lines,
        workspace,
        snapshots: ctx.snapshots,
    }
}

fn assert_no_secrets(fx: &Fixture, r: &Run) {
    for (_, text) in &r.lines {
        assert!(
            !text.contains("extra-pa55word") && !text.contains("5ec2e7-70ke"),
            "secret in log: {text}"
        );
        assert!(
            !text.contains("PLAN-JSON-MUST-NOT-BE-LOGGED"),
            "plan JSON in log: {text}"
        );
    }
    // Secrets never appear on a command line.
    let args = fx.read("args.log");
    assert!(
        !args.contains("extra-pa55word") && !args.contains("5ec2e7"),
        "{args}"
    );
}

fn env_of(fx: &Fixture, step: &str) -> HashMap<String, String> {
    let all = fx.read("env.log");
    let section = all
        .split("=== ")
        .find(|s| s.starts_with(&format!("{step}\n")))
        .unwrap_or_else(|| panic!("no env for {step}"));
    section
        .lines()
        .skip(1)
        .filter_map(|l| l.split_once('='))
        .map(|(k, v)| (k.to_owned(), v.to_owned()))
        .collect()
}

#[tokio::test]
async fn known_hosts_are_written_where_the_provider_reads_them_and_nothing_else_is() {
    use std::os::unix::fs::PermissionsExt;
    let fx = Fixture::new();
    let mut with_hosts = input(false, json!({}));
    with_hosts["knownHosts"] = json!(
        "* ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIKiijI7PL8NeaSlRIfsOf1JSG69ZMULksy817NNUwsNZ\n"
    );
    let r = run(
        &fx,
        "hosts-1",
        "preview",
        &with_hosts,
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    r.result
        .as_ref()
        .unwrap_or_else(|e| panic!("{e:?}\n{:#?}", r.lines));
    let ssh = r.workspace.join("home/.ssh");
    let path = ssh.join("known_hosts");
    assert_eq!(
        std::fs::read_to_string(&path).unwrap(),
        with_hosts["knownHosts"].as_str().unwrap()
    );
    assert_eq!(
        std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(
        std::fs::metadata(&ssh).unwrap().permissions().mode() & 0o777,
        0o700
    );
    assert_eq!(
        Path::new(&env_of(&fx, "plan")["HOME"]),
        r.workspace.join("home")
    );

    // Without it there is no file for the provider to trust a first host into.
    fx.reset();
    let r = run(
        &fx,
        "hosts-2",
        "preview",
        &input(false, json!({})),
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    r.result
        .as_ref()
        .unwrap_or_else(|e| panic!("{e:?}\n{:#?}", r.lines));
    assert!(!r.workspace.join("home/.ssh").exists());

    // A line that is not one is refused before anything runs.
    fx.reset();
    let mut bad = input(false, json!({}));
    bad["knownHosts"] = json!("ssh-ed25519\r\n");
    let r = run(
        &fx,
        "hosts-3",
        "preview",
        &bad,
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    assert!(r.result.is_err());
    assert_eq!(fx.read("args.log"), "");
}

#[tokio::test]
async fn a_secret_given_only_to_mask_is_masked_and_never_in_the_tools_environment() {
    let fx = Fixture::new();
    // The controller sends a value the plan and state hold, such as a guest's private host key, under a name no
    // secretEnv maps: the agent masks it, and OpenTofu never gets it.
    std::fs::write(fx.rec.join("diagnostics.txt"), EXTRA_SECRET).unwrap();
    let mut unmapped = input(false, json!({}));
    unmapped["secretEnv"] = json!({ "PROXMOX_VE_API_TOKEN": "proxmox.token" });
    let r = run(
        &fx,
        "mask-only",
        "preview",
        &unmapped,
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    r.result
        .as_ref()
        .unwrap_or_else(|e| panic!("{e:?}\n{:#?}", r.lines));
    assert!(
        r.lines.iter().any(|(_, l)| l == "diagnostics: ***"),
        "{:#?}",
        r.lines
    );
    assert_no_secrets(&fx, &r);
    assert!(!fx.read("env.log").contains(EXTRA_SECRET));
}

#[tokio::test]
async fn built_in_state_lives_in_the_workspace_as_a_local_backend() {
    let fx = Fixture::new();
    let state_v7 = b"{\"version\":4,\"serial\":7,\"lineage\":\"l\"}\n".to_vec();
    let state = Artifact {
        name: state::ARTIFACT.into(),
        sha256: octopushy::tls::sha256_hex(&state_v7),
        content: state_v7.clone(),
    };

    let preview = run(
        &fx,
        "p1",
        "preview",
        &input(false, json!({})),
        repo_tar(None),
        vec![state.clone()],
        CancellationToken::new(),
    )
    .await;
    let success = preview.result.as_ref().unwrap();
    assert_eq!(success.artifacts.len(), 1, "the plan, and no state");
    assert_eq!(success.artifacts[0].name, "plan.tar.gz");
    assert!(
        preview.snapshots.take().is_none(),
        "a preview writes nothing"
    );
    assert_eq!(fx.read("state-at-plan.json").into_bytes(), state_v7);
    let backend: Value = serde_json::from_str(&fx.read("backend.json")).unwrap();
    assert_eq!(
        backend,
        json!({ "terraform": { "backend": { "local": {
            "path": "../../../../state/terraform.tfstate"
        } } } })
    );
    let args = fx.read("args.log");
    assert!(!args.contains("workspace"), "{args}");

    let plan = success.artifacts[0].clone();
    let apply = run(
        &fx,
        "a1",
        "apply",
        &input(false, json!({ "TF_VAR_FAKE_APPLY_SLEEP": "0.2" })),
        repo_tar(None),
        vec![plan, state.clone()],
        CancellationToken::new(),
    )
    .await;
    assert!(apply.result.is_ok(), "{:?}", apply.result);
    assert_eq!(fx.read("state-at-apply.json").into_bytes(), state_v7);
    let snapshot = apply.snapshots.take().expect("a snapshot during the apply");
    assert!(String::from_utf8_lossy(&snapshot.content).contains("\"serial\":8"));
    let left = state::read(&apply.workspace).expect("the state for the result");
    assert_eq!(left.sha256, snapshot.sha256);
    assert_no_secrets(&fx, &apply);
}

#[tokio::test]
async fn an_apply_that_could_not_write_its_backend_reports_the_emergency_state() {
    let fx = Fixture::new();
    let preview = run(
        &fx,
        "p1",
        "preview",
        &input(false, json!({})),
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    let plan = preview.result.unwrap().artifacts.remove(0);
    let apply = run(
        &fx,
        "a1",
        "apply",
        &input(
            false,
            json!({ "TF_VAR_FAKE_ERRORED": "1", "TF_VAR_FAKE_APPLY_EXIT": "1" }),
        ),
        repo_tar(None),
        vec![plan],
        CancellationToken::new(),
    )
    .await;
    assert!(apply.result.is_err());
    let left = state::read(&apply.workspace).expect("the emergency state");
    assert!(String::from_utf8_lossy(&left.content).contains("\"serial\":9"));
}

async fn failed_apply(fx: &Fixture, env: Value) -> Result<Success, Failure> {
    let preview = run(
        fx,
        "p1",
        "preview",
        &input(false, json!({})),
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    let plan = preview.result.unwrap().artifacts.remove(0);
    run(
        fx,
        "a1",
        "apply",
        &input(false, env),
        repo_tar(None),
        vec![plan],
        CancellationToken::new(),
    )
    .await
    .result
}

#[tokio::test]
async fn an_apply_that_saved_its_state_nowhere_is_uncertain_however_much_follows() {
    let fx = Fixture::new();
    let result = failed_apply(
        &fx,
        json!({ "TF_VAR_FAKE_NOT_SAVED": "1", "TF_VAR_FAKE_APPLY_EXIT": "1" }),
    )
    .await;
    assert!(matches!(&result, Err(Failure::Uncertain(_))), "{result:?}");
}

#[tokio::test]
async fn an_apply_that_was_killed_is_uncertain() {
    let fx = Fixture::new();
    let result = failed_apply(&fx, json!({ "TF_VAR_FAKE_APPLY_EXIT": "137" })).await;
    assert!(matches!(&result, Err(Failure::Uncertain(_))), "{result:?}");
}

#[tokio::test]
async fn output_that_quotes_the_failure_is_an_ordinary_failure() {
    let fx = Fixture::new();
    let result = failed_apply(
        &fx,
        json!({ "TF_VAR_FAKE_QUOTED": "1", "TF_VAR_FAKE_APPLY_EXIT": "1" }),
    )
    .await;
    assert!(matches!(&result, Err(Failure::Failed { .. })), "{result:?}");
}

#[tokio::test]
async fn built_in_state_refuses_a_corrupt_state() {
    let fx = Fixture::new();
    let corrupt = Artifact {
        name: state::ARTIFACT.into(),
        sha256: "0".repeat(64),
        content: b"{}".to_vec(),
    };
    let refused = run(
        &fx,
        "s2",
        "preview",
        &input(false, json!({})),
        repo_tar(None),
        vec![corrupt],
        CancellationToken::new(),
    )
    .await;
    assert!(
        matches!(&refused.result, Err(Failure::Failed { message, .. }) if message.contains("corrupt")),
        "{:?}",
        refused.result
    );
}

#[tokio::test]
async fn preview_with_changes_then_apply() {
    let fx = Fixture::new();
    let r = run(
        &fx,
        "prev-1",
        "preview",
        &input(false, json!({})),
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    let success = r
        .result
        .as_ref()
        .unwrap_or_else(|e| panic!("{e:?}\n{:#?}", r.lines));
    assert_no_secrets(&fx, &r);

    // Outputs.
    let out = &success.outputs;
    assert_eq!(out["hasChanges"], true);
    assert_eq!(out["toolVersion"], "1.13.1");
    assert_eq!(
        out["counts"],
        json!({ "create": 1, "update": 1, "delete": 0, "replace": 1 })
    );
    let addresses: Vec<&str> = out["changes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["address"].as_str().unwrap())
        .collect();
    assert_eq!(
        addresses,
        ["terraform_data.a", "terraform_data.b", "terraform_data.c"]
    );
    assert_eq!(out["changes"][2]["actions"], json!(["delete", "create"]));
    assert_eq!(out["changes"][0]["type"], "terraform_data");
    assert_eq!(out["changes"][0]["name"], "a");

    // Commands and arguments.
    let args: Vec<String> = fx.read("args.log").lines().map(str::to_owned).collect();
    let plan_path = r.workspace.join("out/plan.bin");
    assert_eq!(
        args,
        [
            "version -json".to_owned(),
            "init -input=false -no-color".to_owned(),
            format!(
                "plan -input=false -no-color -detailed-exitcode -out={}",
                plan_path.display()
            ),
            format!("show -json -no-color {}", plan_path.display()),
        ]
    );
    let root = r
        .workspace
        .join("repo/modules/opentofu/test-vm")
        .canonicalize()
        .unwrap();
    for cwd in fx.read("cwd.log").lines() {
        assert_eq!(Path::new(cwd), root);
    }

    // Environment: secrets and settings arrive in the environment.
    let env = env_of(&fx, "plan");
    assert_eq!(env["PROXMOX_VE_API_TOKEN"], PVE_TOKEN);
    assert_eq!(env["TF_VAR_extra_secret"], EXTRA_SECRET);
    assert_eq!(env["PROXMOX_VE_ENDPOINT"], "https://10.1.0.10:8006/");
    assert_eq!(env["TF_IN_AUTOMATION"], "1");
    assert_eq!(env["TF_INPUT"], "0");
    assert_eq!(
        Path::new(&env["TF_PLUGIN_CACHE_DIR"]),
        fx.cfg.provider_cache
    );
    assert_eq!(Path::new(&env["HOME"]), r.workspace.join("home"));
    assert!(
        !env.contains_key("CARGO"),
        "the agent's own environment is not passed on"
    );

    // Generated files.
    let backend: Value = serde_json::from_str(&fx.read("backend.json")).unwrap();
    assert_eq!(
        backend,
        json!({ "terraform": { "backend": { "local": {
            "path": "../../../../state/terraform.tfstate"
        } } } })
    );
    let tfvars: Value = serde_json::from_str(&fx.read("tfvars.json")).unwrap();
    assert_eq!(tfvars["guest"]["vmid"], 210);

    // Logs: agent lines, tool output, masked stderr.
    assert!(
        r.lines
            .iter()
            .any(|(s, t)| *s == LogStream::Agent as i32 && t.starts_with("$ tofu init"))
    );
    assert!(
        r.lines
            .iter()
            .any(|(s, t)| *s == LogStream::Stdout as i32 && t.contains("successfully initialized"))
    );
    assert!(
        r.lines
            .iter()
            .any(|(s, t)| *s == LogStream::Stderr as i32 && t == "debug: provider token ***")
    );

    // The artifact: plan.bin and the lock file after init.
    assert_eq!(success.artifacts.len(), 1);
    let artifact = &success.artifacts[0];
    assert_eq!(artifact.name, "plan.tar.gz");
    assert_eq!(
        artifact.sha256,
        octopushy::tls::sha256_hex(&artifact.content)
    );
    let unpacked = fx.dir.path().join("unpacked");
    archive::extract_tar_gz(&artifact.content, &unpacked, Default::default()).unwrap();
    assert_eq!(
        std::fs::read_to_string(unpacked.join("plan.bin")).unwrap(),
        "PLAN destroy=0\n"
    );
    assert_eq!(
        std::fs::read_to_string(unpacked.join(".terraform.lock.hcl")).unwrap(),
        "# lock written by init\n"
    );

    // Apply that plan, from a repository whose lock file differs.
    fx.reset();
    let r = run(
        &fx,
        "apply-1",
        "apply",
        &input(false, json!({})),
        repo_tar(Some("# stale lock from the repository\n")),
        vec![artifact.clone()],
        CancellationToken::new(),
    )
    .await;
    let success = r
        .result
        .as_ref()
        .unwrap_or_else(|e| panic!("{e:?}\n{:#?}", r.lines));
    assert_no_secrets(&fx, &r);
    assert_eq!(
        fx.read("lock-at-init.hcl"),
        "# lock written by init\n",
        "the preview's lock file is restored before init"
    );
    let args: Vec<String> = fx.read("args.log").lines().map(str::to_owned).collect();
    let plan_path = r.workspace.join("out/plan.bin");
    assert_eq!(
        args,
        [
            "version -json".to_owned(),
            "init -input=false -no-color -lockfile=readonly".to_owned(),
            format!("apply -input=false -no-color {}", plan_path.display()),
            "output -json -no-color".to_owned(),
        ]
    );
    assert_eq!(
        success.outputs,
        json!({ "outputs": { "vm_id": 210, "ipv4_addresses": [["10.1.0.21"]] }, "sensitiveOutputs": ["root_password"] })
    );
    assert!(
        r.lines
            .iter()
            .any(|(_, t)| t == "Apply complete! Resources: 2 added. token=***")
    );
    assert!(r.lines.iter().all(|(_, t)| !t.contains("hunter2")));
}

#[tokio::test]
async fn destroy_no_changes_and_errors() {
    let fx = Fixture::new();

    // Destroy plan.
    let r = run(
        &fx,
        "d-1",
        "preview",
        &input(true, json!({})),
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    let out = &r.result.as_ref().unwrap().outputs;
    assert!(
        fx.read("args.log")
            .lines()
            .any(|l| l.starts_with("plan ") && l.ends_with(" -destroy"))
    );
    assert_eq!(
        out["counts"],
        json!({ "create": 0, "update": 0, "delete": 1, "replace": 0 })
    );
    assert_eq!(out["changes"][0]["actions"], json!(["delete"]));

    // No changes: no show, no artifact.
    fx.reset();
    let r = run(
        &fx,
        "n-1",
        "preview",
        &input(false, json!({ "TF_VAR_FAKE_PLAN_EXIT": "0" })),
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    let success = r.result.unwrap();
    assert_eq!(success.outputs["hasChanges"], false);
    assert_eq!(success.outputs["changes"], json!([]));
    assert!(success.artifacts.is_empty());
    assert!(!fx.read("args.log").contains("show"));

    // A failing plan fails the attempt, with masked stderr in the error.
    fx.reset();
    let r = run(
        &fx,
        "e-1",
        "preview",
        &input(false, json!({ "TF_VAR_FAKE_PLAN_EXIT": "1" })),
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    match r.result {
        Err(Failure::Failed { message, .. }) => {
            assert!(
                message.starts_with("tofu plan failed (exit status 1)"),
                "{message}"
            );
            assert!(message.contains("debug: provider token"), "{message}");
        }
        other => panic!("{other:?}"),
    }

    // Missing secret, escaping root, reserved env.
    let mut bad = input(false, json!({}));
    bad["secretEnv"]["TF_VAR_x_token"] = json!("not.provided");
    let r = run(
        &fx,
        "e-2",
        "preview",
        &bad,
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    assert!(
        matches!(&r.result, Err(Failure::Failed { message, .. }) if message.contains("not.provided")),
        "{:?}",
        r.result
    );

    let mut bad = input(false, json!({}));
    bad["root"] = json!("../../etc");
    let r = run(
        &fx,
        "e-3",
        "preview",
        &bad,
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    assert!(
        matches!(&r.result, Err(Failure::Failed { message, .. }) if message.contains("relative path")),
        "{:?}",
        r.result
    );

    let r = run(
        &fx,
        "e-4",
        "preview",
        &input(false, json!({ "TF_PLUGIN_CACHE_DIR": "/tmp" })),
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    assert!(
        matches!(&r.result, Err(Failure::Failed { message, .. }) if message.contains("is not allowed")),
        "{:?}",
        r.result
    );

    let r = run(
        &fx,
        "e-6",
        "preview",
        &json!({ "root": 5 }),
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    assert!(
        matches!(&r.result, Err(Failure::Failed { message, .. }) if message.contains("invalid input")),
        "{:?}",
        r.result
    );
}

#[tokio::test]
async fn apply_refuses_a_corrupt_or_missing_plan() {
    let fx = Fixture::new();
    let content = archive::pack(&[("plan.bin", b"PLAN destroy=0\n")]).unwrap();
    let corrupt = Artifact {
        name: "plan.tar.gz".into(),
        sha256: "0".repeat(64),
        content: content.clone(),
    };
    let r = run(
        &fx,
        "a-1",
        "apply",
        &input(false, json!({})),
        repo_tar(None),
        vec![corrupt],
        CancellationToken::new(),
    )
    .await;
    assert!(
        matches!(&r.result, Err(Failure::Failed { message, .. }) if message.contains("corrupt")),
        "{:?}",
        r.result
    );
    assert!(fx.read("args.log").is_empty(), "nothing ran");

    let r = run(
        &fx,
        "a-2",
        "apply",
        &input(false, json!({})),
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    assert!(
        matches!(&r.result, Err(Failure::Failed { message, .. }) if message.contains("no plan.tar.gz")),
        "{:?}",
        r.result
    );

    // An artifact with unexpected files is refused.
    let odd = archive::pack(&[("plan.bin", b"PLAN"), ("evil.sh", b"#!/bin/sh")]).unwrap();
    let odd = Artifact {
        name: "plan.tar.gz".into(),
        sha256: octopushy::tls::sha256_hex(&odd),
        content: odd,
    };
    let r = run(
        &fx,
        "a-3",
        "apply",
        &input(false, json!({})),
        repo_tar(None),
        vec![odd],
        CancellationToken::new(),
    )
    .await;
    assert!(
        matches!(&r.result, Err(Failure::Failed { message, .. }) if message.contains("unexpected entry")),
        "{:?}",
        r.result
    );

    // An artifact with no sha256 is not the approved plan either.
    let unhashed = Artifact {
        name: "plan.tar.gz".into(),
        sha256: String::new(),
        content: content.clone(),
    };
    let r = run(
        &fx,
        "a-4",
        "apply",
        &input(false, json!({})),
        repo_tar(None),
        vec![unhashed],
        CancellationToken::new(),
    )
    .await;
    assert!(
        matches!(&r.result, Err(Failure::Failed { message, .. }) if message.contains("carries no sha256")),
        "{:?}",
        r.result
    );
    assert!(fx.read("args.log").is_empty(), "nothing ran");

    // A failing apply fails the attempt.
    let ok = Artifact {
        name: "plan.tar.gz".into(),
        sha256: octopushy::tls::sha256_hex(&content),
        content,
    };
    let r = run(
        &fx,
        "a-5",
        "apply",
        &input(false, json!({ "TF_VAR_FAKE_APPLY_EXIT": "1" })),
        repo_tar(None),
        vec![ok],
        CancellationToken::new(),
    )
    .await;
    assert!(
        matches!(&r.result, Err(Failure::Failed { message, .. }) if message.starts_with("tofu apply failed")),
        "{:?}",
        r.result
    );
}

#[tokio::test]
async fn cancel_stops_a_running_plan() {
    let fx = Fixture::new();
    let cancel = CancellationToken::new();
    let c = cancel.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(700)).await;
        c.cancel();
    });
    let started = Instant::now();
    let r = run(
        &fx,
        "c-1",
        "preview",
        &input(false, json!({ "TF_VAR_FAKE_PLAN_SLEEP": "60" })),
        repo_tar(None),
        vec![],
        cancel,
    )
    .await;
    assert!(
        matches!(r.result, Err(Failure::Cancelled)),
        "{:?}",
        r.result
    );
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "took {:?}",
        started.elapsed()
    );
    assert!(r.lines.iter().any(|(_, t)| t == "stopping the tool"));
}

/// A repository whose root already has a `.octopushy-images` folder, as a commit might.
fn repo_tar_with_stale_image() -> Vec<u8> {
    archive::pack(&[
        (
            "modules/opentofu/test-vm/main.tf",
            b"resource \"terraform_data\" \"a\" {}\n",
        ),
        (
            "modules/opentofu/test-vm/.octopushy-images/stale.qcow2",
            b"from the repository\n",
        ),
    ])
    .unwrap()
}

#[tokio::test]
async fn a_template_image_is_fetched_into_the_root_before_tofu_runs() {
    use common::{CHUNK, Event, FakeServer, Options};
    use octopushy::images::ServerLink;
    use octopushy::paths::StatePaths;
    use sha2::{Digest, Sha256};

    let mut server = FakeServer::start(Options::default()).await;
    let state = tempfile::tempdir().unwrap();
    octopushy::enrollment::enroll(octopushy::enrollment::EnrollOptions {
        server: server.url.clone(),
        token: octopushy::enrollment::EnrollmentToken::parse(&server.token()).unwrap(),
        name: Some("test-agent".into()),
        state_dir: state.path().to_path_buf(),
        force: false,
    })
    .await
    .unwrap();
    let mut fx = Fixture::new();
    fx.cfg.server = ServerLink::Enrolled(StatePaths::new(state.path()));

    let image: Vec<u8> = (0..CHUNK + 3).map(|i| (i % 253) as u8).collect();
    let sha256 = hex::encode(Sha256::digest(&image));
    let file_name = "3f2a9c1e04b7-nixos-host.qcow2";
    server.put_image(&sha256, file_name, image.clone());
    let with_image = |sha: &str, name: &str, size: usize| {
        let mut i = input(false, json!({}));
        i["templateImage"] = json!({ "sha256": sha, "fileName": name, "size": size });
        i
    };

    // Preview: the repository's folder is replaced by the image alone.
    let r = run(
        &fx,
        "img-prev",
        "preview",
        &with_image(&sha256.to_uppercase(), file_name, image.len()),
        repo_tar_with_stale_image(),
        vec![],
        CancellationToken::new(),
    )
    .await;
    let success = r
        .result
        .as_ref()
        .unwrap_or_else(|e| panic!("{e:?}\n{:#?}", r.lines));
    let root = r
        .workspace
        .join("repo/modules/opentofu/test-vm")
        .canonicalize()
        .unwrap();
    assert_eq!(
        std::fs::read(root.join(".octopushy-images").join(file_name)).unwrap(),
        image
    );
    assert_eq!(fx.read("images-at-plan.txt"), format!("{file_name}\n"));
    let requested = server
        .wait_for(|e| match e {
            Event::ImageRequested { attempt_id, sha256 } => {
                Some((attempt_id.clone(), sha256.clone()))
            }
            _ => None,
        })
        .await;
    assert_eq!(requested, ("img-prev".to_owned(), sha256.clone()));

    // Apply fetches it again: it may run on another agent.
    fx.reset();
    let r = run(
        &fx,
        "img-apply",
        "apply",
        &with_image(&sha256, file_name, image.len()),
        repo_tar_with_stale_image(),
        success.artifacts.clone(),
        CancellationToken::new(),
    )
    .await;
    r.result
        .as_ref()
        .unwrap_or_else(|e| panic!("{e:?}\n{:#?}", r.lines));
    assert_eq!(fx.read("images-at-apply.txt"), format!("{file_name}\n"));

    // Whatever does not match fails the attempt before OpenTofu runs, and leaves no file.
    let other = vec![1u8; 10];
    let other_sha = hex::encode(Sha256::digest(&other));
    server.put_image(&other_sha, "x.raw", image.clone());
    let unknown = "ab".repeat(32);
    for (n, (input, expected)) in [
        (
            with_image(&sha256, file_name, image.len() + 1),
            "the server sends an image of",
        ),
        (
            with_image(&other_sha, "x.raw", 10),
            "the server sends an image of",
        ),
        (
            with_image(&other_sha, "x.raw", image.len()),
            "the image's SHA-256 is",
        ),
        (with_image(&unknown, "x.raw", 10), "no such image"),
        (with_image(&sha256, "../x.raw", 10), "not a plain file name"),
        (with_image(&sha256, ".x.raw", 10), "not a plain file name"),
        (with_image("abc", "x.raw", 10), "is not a SHA-256"),
    ]
    .into_iter()
    .enumerate()
    {
        fx.reset();
        let r = run(
            &fx,
            &format!("img-bad-{n}"),
            "preview",
            &input,
            repo_tar_with_stale_image(),
            vec![],
            CancellationToken::new(),
        )
        .await;
        let err = r.result.expect_err(expected);
        assert!(err.message().contains(expected), "{n}: {}", err.message());
        assert_eq!(fx.read("args.log"), "", "{n}: tofu must not run");
        let dir = r
            .workspace
            .join("repo/modules/opentofu/test-vm/.octopushy-images");
        let left: Vec<_> = std::fs::read_dir(&dir)
            .map(|d| d.map(|e| e.unwrap().file_name()).collect())
            .unwrap_or_default();
        assert!(left.is_empty(), "{n}: {left:?}");
    }
}

#[tokio::test]
async fn tool_written_plan_and_lock_links_fail_the_preview() {
    for target in ["plan", "lock"] {
        let fx = Fixture::new();
        let r = run(
            &fx,
            "unsafe",
            "preview",
            &input(false, json!({"TF_VAR_FAKE_LINK": target})),
            repo_tar(None),
            vec![],
            CancellationToken::new(),
        )
        .await;
        let error = r.result.unwrap_err();
        assert!(matches!(error, Failure::Failed { .. }));
        assert!(
            error.message().contains("without following links"),
            "{}",
            error.message()
        );
    }
}

#[tokio::test]
async fn a_tool_written_state_link_makes_apply_uncertain() {
    let fx = Fixture::new();
    let preview = run(
        &fx,
        "preview-link",
        "preview",
        &input(false, json!({})),
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await
    .result
    .unwrap();
    let applied = run(
        &fx,
        "apply-link",
        "apply",
        &input(false, json!({"TF_VAR_FAKE_LINK": "state"})),
        repo_tar(None),
        preview.artifacts,
        CancellationToken::new(),
    )
    .await;
    let error = applied.result.unwrap_err();
    assert!(matches!(error, Failure::Uncertain(_)));
    assert!(error.message().contains("without following links"));
    assert!(state::read(&applied.workspace).is_none());
}

#[tokio::test]
async fn opentofu_timeout_fails_plans_and_preserves_interrupted_apply_state_and_frees_slots() {
    async fn check(action: &str) {
        use octopushy::attempts::{AttemptManager, SessionCursor};
        use octopushy::outbox::Outbox;
        use octopushy_proto::v1::{Assignment, Outcome, agent_message::Kind};
        let mut fx = Fixture::new();
        // `timeoutMinutes = 1` is the least the input takes; a minute here lasts five seconds,
        // long enough for the tool to reach the step that sleeps on a busy CI runner.
        fx.cfg.runtime.timeout_minute = Duration::from_secs(5);
        let mut values = input(
            false,
            if action == "apply" {
                json!({"TF_VAR_FAKE_APPLY_SLEEP": "600", "TF_VAR_FAKE_GRACEFUL": "1"})
            } else {
                json!({"TF_VAR_FAKE_PLAN_SLEEP": "600"})
            },
        );
        values["timeoutMinutes"] = json!(1);
        let artifacts = if action == "apply" {
            let content = archive::pack(&[("plan.bin", &b"PLAN"[..])]).unwrap();
            vec![Artifact {
                name: "plan.tar.gz".into(),
                sha256: octopushy::tls::sha256_hex(&content),
                content,
            }]
        } else {
            vec![]
        };
        let secrets = HashMap::from([
            ("proxmox.token".into(), PVE_TOKEN.into()),
            ("extra.secret".into(), EXTRA_SECRET.into()),
        ]);
        let work = fx.dir.path().join("managed");
        let manager = AttemptManager::new(
            work,
            Outbox::open(fx.dir.path().join("outbox")).unwrap(),
            Arc::new(fx.cfg),
        );
        manager.set_concurrency(10);
        manager.accept(Assignment {
            attempt_id: "timeout".into(),
            executor: "opentofu".into(),
            action: action.into(),
            input_json: values.to_string(),
            files_tar_gz: repo_tar(None),
            artifacts,
            secrets,
            ..Default::default()
        });
        manager.accept(Assignment {
            attempt_id: "next".into(),
            executor: "unknown".into(),
            ..Default::default()
        });
        let mut cursor = SessionCursor::default();
        let mut results = HashMap::new();
        tokio::time::timeout(Duration::from_secs(30), async {
            while results.len() < 2 {
                for message in manager.collect(&mut cursor) {
                    if let Some(Kind::Result(result)) = message.kind {
                        results.insert(result.attempt_id.clone(), result);
                    }
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("timeout must release the attempt slot");
        let result = &results["timeout"];
        assert!(
            result.error.contains("timeoutMinutes=1"),
            "{}",
            result.error
        );
        assert_eq!(
            result.outcome(),
            if action == "apply" {
                Outcome::Uncertain
            } else {
                Outcome::Failed
            }
        );
        if action == "apply" {
            assert!(fx.rec.join("stopped").exists(), "SIGINT handler ran");
            let state = result
                .artifacts
                .iter()
                .find(|a| a.name == state::ARTIFACT)
                .expect("saved state");
            assert!(String::from_utf8_lossy(&state.content).contains("\"serial\":10"));
        }
        assert!(manager.is_idle());
        assert!(results["next"].error.contains("unknown executor"));
    }
    tokio::join!(check("preview"), check("apply"));
}

#[tokio::test]
async fn normal_cancel_leaves_apply_running_but_force_stops_and_saves_state() {
    use octopushy::attempts::{AttemptManager, SessionCursor};
    use octopushy::outbox::Outbox;
    use octopushy_proto::v1::{Assignment, Outcome, agent_message::Kind};
    let fx = Fixture::new();
    let content = archive::pack(&[("plan.bin", &b"PLAN"[..])]).unwrap();
    let plan = Artifact {
        name: "plan.tar.gz".into(),
        sha256: octopushy::tls::sha256_hex(&content),
        content,
    };
    let work = fx.dir.path().join("managed");
    let manager = AttemptManager::new(
        work,
        Outbox::open(fx.dir.path().join("outbox")).unwrap(),
        Arc::new(fx.cfg),
    );
    manager.accept(Assignment {
        attempt_id: "forced-apply".into(),
        executor: "opentofu".into(),
        action: "apply".into(),
        input_json: input(
            false,
            json!({"TF_VAR_FAKE_APPLY_SLEEP": "600", "TF_VAR_FAKE_GRACEFUL": "1"}),
        )
        .to_string(),
        files_tar_gz: repo_tar(None),
        artifacts: vec![plan],
        secrets: HashMap::from([
            ("proxmox.token".into(), PVE_TOKEN.into()),
            ("extra.secret".into(), EXTRA_SECRET.into()),
        ]),
        ..Default::default()
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        while !fx.rec.join("apply-started").exists() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    manager.cancel("forced-apply");
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(
        !fx.rec.join("stopped").exists(),
        "normal cancel must not signal the mutation"
    );
    assert!(!manager.is_idle());
    manager.cancel_requested("forced-apply", true);
    manager.accept(Assignment {
        attempt_id: "next".into(),
        executor: "unknown".into(),
        ..Default::default()
    });
    let mut cursor = SessionCursor::default();
    let mut results = HashMap::new();
    tokio::time::timeout(Duration::from_secs(5), async {
        while results.len() < 2 {
            for message in manager.collect(&mut cursor) {
                if let Some(Kind::Result(result)) = message.kind {
                    results.insert(result.attempt_id.clone(), result);
                }
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("force stop must release the slot");
    let result = &results["forced-apply"];
    assert_eq!(result.outcome(), Outcome::Uncertain);
    let state = result
        .artifacts
        .iter()
        .find(|a| a.name == state::ARTIFACT)
        .expect("saved state");
    assert!(String::from_utf8_lossy(&state.content).contains("\"serial\":10"));
    assert!(fx.rec.join("stopped").exists());
    assert!(manager.is_idle());
}

fn count(fx: &Fixture, step: &str) -> usize {
    fx.read("args.log")
        .lines()
        .filter(|l| l.split(' ').next() == Some(step))
        .count()
}

#[tokio::test]
async fn a_failed_init_is_tried_again_and_the_log_says_why() {
    let fx = Fixture::new();
    let r = run(
        &fx,
        "p-init",
        "preview",
        &input(false, json!({ "TF_VAR_FAKE_INIT_FAILS": "1" })),
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;

    assert!(r.result.is_ok(), "{:?}", r.result);
    assert_eq!(count(&fx, "init"), 2);
    assert_eq!(count(&fx, "plan"), 1);
    assert!(
        r.lines.iter().any(|(_, l)| l.contains("tofu init failed")
            && l.contains("502 Bad Gateway")
            && l.contains("try 2 of 3")),
        "{:#?}",
        r.lines
    );

    // Three tries, then the preview fails on init, naming it.
    fx.reset();
    let r = run(
        &fx,
        "p-init-3",
        "preview",
        &input(false, json!({ "TF_VAR_FAKE_INIT_FAILS": "3" })),
        repo_tar(None),
        vec![],
        CancellationToken::new(),
    )
    .await;
    assert!(
        matches!(&r.result, Err(Failure::Failed { message, .. }) if message.starts_with("tofu init failed")),
        "{:?}",
        r.result
    );
    assert_eq!(count(&fx, "init"), 3);
    assert_eq!(count(&fx, "plan"), 0);
}

#[tokio::test]
async fn an_apply_is_never_tried_again_though_its_init_is() {
    let fx = Fixture::new();
    let result = failed_apply(
        &fx,
        json!({ "TF_VAR_FAKE_INIT_FAILS": "1", "TF_VAR_FAKE_APPLY_EXIT": "1" }),
    )
    .await;

    assert!(
        matches!(&result, Err(Failure::Failed { message, .. }) if message.starts_with("tofu apply failed")),
        "{result:?}"
    );
    // One init for the preview, two for the apply; one apply.
    assert_eq!(count(&fx, "init"), 3);
    assert_eq!(count(&fx, "apply"), 1);
}
