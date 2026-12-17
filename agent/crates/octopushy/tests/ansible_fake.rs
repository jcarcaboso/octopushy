//! The ansible executor with the `local` runtime and a fake `octopushy-ansible` that records
//! what it was given and writes the recap a real run would.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use octopushy::attempts::logs::{AttemptLogger, LogBuffer};
use octopushy::executors::opentofu::archive;
use octopushy::executors::opentofu::state::Snapshots;
use octopushy::executors::{self, ExecContext, ExecutorConfig, Failure, Secrets, Success};
use octopushy::masking::Masker;
use octopushy::tools::{RuntimeKind, ToolRuntime};
use octopushy_proto::v1::Artifact;
use serde_json::{Value, json};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;

const SSH_KEY: &str = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----\n";
const PASSWORD: &str = "tail\"scale\\secret";
/// Values that test how a recap is read: one with the name of a field in it, and one that
/// JSON escapes differently from how it was given.
const FIELD_NAMES: [&str; 2] = ["unreachable", "tasks"];
const UNICODE: &str = "pässwörd";
const PADDED: &str = "   padded-secret  ";
const HOST_KEY: &str =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIL4yMxTo2ZC6CYBxvdtnHHtR5HBTjQeL+w9jI3rj+PyY";

const FAKE: &str = r#"#!/bin/bash
set -u
REC="@REC@"
printf '%s\n' "$*" >> "$REC/args.log"
{ echo "=== $*"; env | sort; } >> "$REC/env.log"
if [ "$1" = "--version" ]; then echo "ansible-playbook [core 2.21.5]"; exit 0; fi
for a in "$@"; do
  case "$a" in
    --syntax-check) [ -f "$REC/syntax-fails" ] && { echo "ERROR! bad yaml" >&2; exit 4; }; exit 0 ;;
    --list-tasks) printf 'playbook: site.yml\n\n  play #1 (all): Configure\n    tasks:\n      Install tools\n'; exit 0 ;;
  esac
done
if [ -n "${OCTOPUSHY_PREPARED_FILE:-}" ]; then
  cp "$REC/prepared.json" "$OCTOPUSHY_PREPARED_FILE"
  exit 0
fi
if [ -n "${OCTOPUSHY_STDIN:-}" ]; then cat > "$REC/stdin.json"; fi
n=$(( $(cat "$REC/runs" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$REC/runs"
if [ -f "$REC/stdin.json" ]; then cp "$REC/stdin.json" "$REC/stdin.$n.json"; fi
if [ -f "$REC/recap.$n.json" ]; then cp "$REC/recap.$n.json" "$REC/recap.json"; fi
if [ -f "$REC/exit.$n" ]; then cp "$REC/exit.$n" "$REC/exit"; fi
if [ -f "$REC/sleep" ]; then sleep "$(cat "$REC/sleep")"; fi
if [ -f "$REC/kill" ]; then kill -9 $$; fi
echo "output with $(cat "$REC/echo" 2>/dev/null)"
if [ -f "$REC/recap.json" ]; then echo "octopushy-recap: $(cat "$REC/recap.json")" >&2; fi
exit "$(cat "$REC/exit" 2>/dev/null || echo 0)"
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
        let program = dir.path().join("bin/octopushy-ansible");
        std::fs::create_dir_all(program.parent().unwrap()).unwrap();
        std::fs::write(&program, FAKE.replace("@REC@", &rec.to_string_lossy())).unwrap();
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut runtime = ToolRuntime::new(RuntimeKind::Local, None, "false".into(), None);
        runtime.ansible_binary = program;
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

    fn set(&self, name: &str, content: &str) {
        std::fs::write(self.rec.join(name), content).unwrap();
    }

    fn read(&self, name: &str) -> String {
        std::fs::read_to_string(self.rec.join(name)).unwrap_or_default()
    }
}

static LONG: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| "L0ng".repeat(180));

fn repo() -> Vec<u8> {
    archive::pack(&[
        ("modules/ansible/x/site.yml", b"- hosts: all\n" as &[u8]),
        ("modules/ansible/x/prepare.yml", b"- hosts: localhost\n"),
        ("labs/home/proxmox/p/guests/g/note.txt", b"guest file\n"),
    ])
    .unwrap()
}

fn input() -> Value {
    json!({
        "root": "modules/ansible/x",
        "action": "configure",
        "playbook": "site.yml",
        "host": { "name": "g", "address": "10.0.0.5", "port": 22, "user": "ops", "hostKey": HOST_KEY },
        "vars": { "greeting": "hello" },
        "secretVars": { "tailscale_key": "ansible.var.tailscale_key" },
        "secretFiles": { "git_key_src": "ansible.file.git_key_src" },
        "sshKey": "ansible.ssh-key",
        "context": { "address": "home/p/g", "commit": "abc", "action": "configure" },
        "guestDirectory": "labs/home/proxmox/p/guests/g",
        "outcomes": ["deferred"],
        "approvedVars": {},
        "manifest": { "commit": "abc" },
        "someFutureField": true,
    })
}

fn secrets() -> Secrets {
    Secrets::new(HashMap::from([
        ("ansible.ssh-key".to_owned(), SSH_KEY.to_owned()),
        ("ansible.var.tailscale_key".to_owned(), PASSWORD.to_owned()),
        ("ansible.file.git_key_src".to_owned(), "git-key".to_owned()),
    ]))
}

fn preview_artifact(prepared: Value) -> Artifact {
    let content = serde_json::to_vec(&json!({ "schemaVersion": 1, "prepared": prepared })).unwrap();
    let sha256 = octopushy::tls::sha256_hex(&content);
    Artifact {
        name: "preview.json".into(),
        content,
        sha256,
    }
}

struct Finished {
    result: Result<Success, Failure>,
    log: String,
    workspace: PathBuf,
}

async fn exec(
    fx: &Fixture,
    action: &str,
    input: Value,
    secrets: Secrets,
    artifacts: Vec<Artifact>,
) -> Finished {
    let workspace = fx
        .dir
        .path()
        .join("work")
        .join(fastrand::u32(..).to_string());
    std::fs::create_dir_all(&workspace).unwrap();
    octopushy::attempts::workspace::init(&workspace, "attempt", "ansible", action, true).unwrap();
    octopushy::attempts::workspace::mark_running(&workspace).unwrap();
    let buffer = Arc::new(LogBuffer::default());
    let log = AttemptLogger::new(
        buffer.clone(),
        Arc::new(Masker::new(
            [SSH_KEY, PASSWORD, UNICODE, PADDED, LONG.as_str()]
                .into_iter()
                .chain(FIELD_NAMES),
        )),
        Arc::new(Notify::new()),
    );
    let ctx = ExecContext {
        attempt_id: format!("attempt-{}", fastrand::u32(..)),
        action: action.into(),
        input_json: input.to_string(),
        secrets,
        files_tar_gz: repo(),
        artifacts,
        workspace: workspace.clone(),
        log,
        cancel: CancellationToken::new(),
        mutating: true,
        snapshots: Snapshots::default(),
        tool_user: None,
    };
    let result = executors::run(&fx.cfg, "ansible", &ctx).await;
    let mut log = String::new();
    let mut next = 0;
    while let Some((first, lines)) = buffer.batch_from(next, 100) {
        next = first + lines.len() as u64;
        for line in lines {
            log.push_str(&line.text);
            log.push('\n');
        }
    }
    Finished {
        result,
        log,
        workspace,
    }
}

async fn run(fx: &Fixture) -> Finished {
    exec(
        fx,
        "run",
        input(),
        secrets(),
        vec![preview_artifact(Value::Null)],
    )
    .await
}

fn recap(reached: bool) -> Value {
    json!({
        "reached": reached, "tasks": 3,
        "stats": { "ok": 2, "changed": 1, "unreachable": 0, "failures": 0, "skipped": 0, "rescued": 0, "ignored": 0 },
    })
}

fn message(result: &Result<Success, Failure>) -> String {
    match result {
        Ok(_) => panic!("expected a failure"),
        Err(failure) => failure.message().to_owned(),
    }
}

#[tokio::test]
async fn preview_has_no_secrets_and_reports_what_will_run() {
    let fx = Fixture::new();
    let mut with_prepare = input();
    with_prepare["prepare"] = json!("prepare.yml");
    fx.set(
        "prepared.json",
        r#"{"tools":[{"name":"t3","version":"1.2.3"}]}"#,
    );
    let done = exec(
        &fx,
        "preview",
        with_prepare,
        Secrets::new(HashMap::new()),
        Vec::new(),
    )
    .await;
    let success = done.result.unwrap();
    assert_eq!(success.outputs["action"], "configure");
    assert_eq!(success.outputs["prepared"]["tools"][0]["version"], "1.2.3");
    assert_eq!(
        success.outputs["toolVersion"],
        "ansible-playbook [core 2.21.5]"
    );
    assert!(
        success.outputs["hostKeyFingerprints"][0]
            .as_str()
            .unwrap()
            .starts_with("ssh-ed25519 SHA256:")
    );
    let tasks = success.outputs["tasks"].to_string();
    assert!(tasks.contains("Install tools"), "{tasks}");
    assert_eq!(success.artifacts.len(), 1);
    assert_eq!(success.artifacts[0].name, "preview.json");
    let args = fx.read("args.log");
    assert!(args.contains("--syntax-check"), "{args}");
    assert!(args.contains("--list-tasks"), "{args}");
    assert!(args.contains("-c local"), "{args}");
    assert!(
        !args.contains("--check"),
        "check mode is not a preview: {args}"
    );
    assert!(
        fx.read("stdin.json").is_empty(),
        "a preview gets no secrets"
    );
    assert!(!fx.read("env.log").contains("OCTOPUSHY_STDIN"));
}

#[tokio::test]
async fn a_prepare_step_cannot_set_what_pins_the_connection() {
    let fx = Fixture::new();
    let mut with_prepare = input();
    with_prepare["prepare"] = json!("prepare.yml");
    fx.set(
        "prepared.json",
        r#"{"ansible_ssh_args":"-o StrictHostKeyChecking=no"}"#,
    );
    let done = exec(&fx, "preview", with_prepare, secrets(), Vec::new()).await;
    assert!(message(&done.result).contains("ansible_ssh_args"));
}

#[tokio::test]
async fn a_snapshot_is_reused_without_preparing() {
    let fx = Fixture::new();
    let mut reused = input();
    reused["prepared"] = json!({ "tools": ["from-last-run"] });
    let done = exec(
        &fx,
        "preview",
        reused,
        Secrets::new(HashMap::new()),
        Vec::new(),
    )
    .await;
    assert_eq!(
        done.result.unwrap().outputs["prepared"]["tools"][0],
        "from-last-run"
    );
}

#[tokio::test]
async fn a_broken_playbook_fails_the_preview() {
    let fx = Fixture::new();
    fx.set("syntax-fails", "");
    let done = exec(
        &fx,
        "preview",
        input(),
        Secrets::new(HashMap::new()),
        Vec::new(),
    )
    .await;
    assert!(message(&done.result).contains("bad yaml"));
}

#[tokio::test]
async fn secrets_reach_the_tool_on_stdin_and_nowhere_else() {
    let fx = Fixture::new();
    fx.set("recap.json", &recap(true).to_string());
    fx.set("echo", PASSWORD);
    let done = run(&fx).await;
    let success = done.result.unwrap();
    assert_eq!(success.outputs["recap"]["changed"], 1);

    let stdin: Value = serde_json::from_str(&fx.read("stdin.json")).unwrap();
    assert_eq!(stdin["sshKey"], SSH_KEY);
    assert_eq!(stdin["secretVars"]["tailscale_key"], PASSWORD);
    assert_eq!(stdin["secretFiles"]["git_key_src"], "git-key");

    let args = fx.read("args.log");
    let env = fx.read("env.log");
    for leak in ["b3BlbnNzaC1rZXk", "scale", "git-key"] {
        assert!(!args.contains(leak), "argv: {args}");
        assert!(!env.contains(leak), "env: {env}");
    }
    assert!(!done.log.contains("scale"), "{}", done.log);
    assert!(done.log.contains("output with ***"), "{}", done.log);

    // Nothing written to the workspace holds one.
    let mut stack = vec![done.workspace.clone()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                stack.push(path);
            } else if let Ok(text) = std::fs::read_to_string(&path) {
                assert!(
                    !text.contains("scale") && !text.contains("b3BlbnNzaC1rZXk"),
                    "{path:?}"
                );
            }
        }
    }
}

#[tokio::test]
async fn the_connection_is_pinned_and_comes_last() {
    let fx = Fixture::new();
    fx.set("recap.json", &recap(true).to_string());
    let done = run(&fx).await;
    done.result.unwrap();
    let args = fx.read("args.log");
    let vars = args.find("vars.json").unwrap();
    let connection = args.find("connection.json").unwrap();
    assert!(vars < connection, "{args}");
    let generated = done.workspace.join("ansible");
    let connection: Value =
        serde_json::from_str(&std::fs::read_to_string(generated.join("connection.json")).unwrap())
            .unwrap();
    assert_eq!(connection["ansible_host"], "10.0.0.5");
    assert_eq!(connection["ansible_user"], "ops");
    assert_eq!(connection["ansible_host_key_checking"], true);
    assert_eq!(connection["ansible_ssh_host_key_checking"], true);
    for (var, path) in [
        ("ansible_ssh_executable", "/usr/bin/ssh"),
        ("ansible_scp_executable", "/usr/bin/scp"),
        ("ansible_sftp_executable", "/usr/bin/sftp"),
    ] {
        assert_eq!(connection[var], path);
    }
    let ssh = connection["ansible_ssh_args"].as_str().unwrap();
    assert!(ssh.contains("StrictHostKeyChecking=yes"), "{ssh}");
    assert!(ssh.contains("GlobalKnownHostsFile=/dev/null"), "{ssh}");
    assert!(ssh.contains("IdentityFile=none"), "{ssh}");
    assert!(ssh.contains("ControlMaster=no"), "{ssh}");
    let known = std::fs::read_to_string(generated.join("known_hosts")).unwrap();
    assert!(known.starts_with("10.0.0.5 ssh-ed25519 AAAA"), "{known}");
    assert!(
        connection["octopushy"]["guest_directory"]
            .as_str()
            .unwrap()
            .ends_with("labs/home/proxmox/p/guests/g")
    );
}

#[tokio::test]
async fn the_approved_values_are_what_the_run_receives() {
    let fx = Fixture::new();
    fx.set("recap.json", &recap(true).to_string());
    let mut approved = input();
    approved["approvedVars"] = json!({ "allow_busy": true });
    let done = exec(
        &fx,
        "run",
        approved,
        secrets(),
        vec![preview_artifact(json!({ "tools": ["1.0"] }))],
    )
    .await;
    done.result.unwrap();
    let generated = done.workspace.join("ansible");
    assert!(
        std::fs::read_to_string(generated.join("prepared.json"))
            .unwrap()
            .contains("1.0")
    );
    assert!(
        std::fs::read_to_string(generated.join("approved.json"))
            .unwrap()
            .contains("allow_busy")
    );
}

#[tokio::test]
async fn a_changed_preview_is_refused() {
    let fx = Fixture::new();
    let mut artifact = preview_artifact(Value::Null);
    artifact.sha256 = "0".repeat(64);
    let done = exec(&fx, "run", input(), secrets(), vec![artifact]).await;
    assert!(message(&done.result).contains("corrupt"));
    assert!(fx.read("args.log").is_empty(), "nothing ran");
    assert!(!change_started(&done), "nothing reached the guest");
}

fn change_started(done: &Finished) -> bool {
    octopushy::attempts::workspace::read(&done.workspace)
        .unwrap()
        .unwrap()
        .change_started_at_ms
        .is_some()
}

#[tokio::test]
async fn the_playbook_marks_the_change_as_started() {
    let fx = Fixture::new();
    fx.set("recap.json", &recap(true).to_string());
    let done = run(&fx).await;
    assert!(done.result.is_ok(), "{:?}", done.result);
    assert!(change_started(&done));
}

#[tokio::test]
async fn a_run_without_a_preview_is_refused() {
    let fx = Fixture::new();
    let done = exec(&fx, "run", input(), secrets(), Vec::new()).await;
    assert!(message(&done.result).contains("preview.json"));
    assert!(fx.read("args.log").is_empty(), "nothing ran");
}

#[tokio::test]
async fn a_failed_task_is_a_known_failure() {
    let fx = Fixture::new();
    let mut failed = recap(true);
    failed["failedTask"] = json!("Install tools");
    fx.set("recap.json", &failed.to_string());
    fx.set("exit", "2");
    let done = run(&fx).await;
    match done.result {
        Err(Failure::Failed { message, outputs }) => {
            assert!(message.contains("Install tools"), "{message}");
            assert_eq!(outputs.unwrap()["failedTask"], "Install tools");
        }
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn a_tool_that_never_started_is_a_known_failure() {
    for code in ["78", "125", "126", "127"] {
        let fx = Fixture::new();
        fx.set("exit", code);
        let done = run(&fx).await;
        assert!(matches!(done.result, Err(Failure::Failed { .. })), "{code}");
    }
}

#[tokio::test]
async fn a_run_that_left_no_recap_is_uncertain() {
    let fx = Fixture::new();
    fx.set("exit", "1");
    let done = run(&fx).await;
    assert!(matches!(done.result, Err(Failure::Uncertain(_))));
}

#[tokio::test]
async fn a_run_that_exits_zero_with_no_recap_is_uncertain() {
    let fx = Fixture::new();
    let done = run(&fx).await;
    assert!(
        matches!(done.result, Err(Failure::Uncertain(_))),
        "{:?}",
        done.result
    );
}

#[tokio::test]
async fn a_secret_named_like_a_field_cannot_change_what_a_recap_says() {
    let fx = Fixture::new();
    let mut lost = recap(true);
    lost["outcome"] = json!("deferred");
    lost["unreachable"] = json!("Shared connection closed");
    fx.set("recap.json", &lost.to_string());
    fx.set("exit", "4");
    let done = run(&fx).await;
    assert!(
        matches!(done.result, Err(Failure::Uncertain(_))),
        "{:?}",
        done.result
    );
    assert!(!done.log.contains("octopushy-recap"), "{}", done.log);
}

#[tokio::test]
async fn a_long_secret_in_a_task_name_is_masked_whole_before_it_is_cut() {
    let fx = Fixture::new();
    let mut failed = recap(true);
    failed["failedTask"] = json!(format!("Connect with {}", *LONG));
    fx.set("recap.json", &failed.to_string());
    fx.set("exit", "2");
    let done = run(&fx).await;
    match done.result {
        Err(Failure::Failed { message, outputs }) => {
            assert!(!message.contains("L0ng"), "{message}");
            assert_eq!(outputs.unwrap()["failedTask"], "Connect with ***");
        }
        other => panic!("{other:?}"),
    }
    assert!(!done.log.contains("L0ng"), "{}", done.log);
}

#[tokio::test]
async fn a_secret_json_escaped_in_a_recap_is_masked_as_itself() {
    let fx = Fixture::new();
    fx.set(
        "recap.json",
        r#"{"reached":true,"tasks":1,"failedTask":"Install p\u00e4ssw\u00f6rd"}"#,
    );
    fx.set("exit", "2");
    let done = run(&fx).await;
    match done.result {
        Err(Failure::Failed { outputs, .. }) => {
            assert_eq!(outputs.unwrap()["failedTask"], "Install ***");
        }
        other => panic!("{other:?}"),
    }
    assert!(!done.log.contains("00e4"), "{}", done.log);
}

#[tokio::test]
async fn a_guest_lost_in_a_task_the_play_ignored_leaves_an_outcome_uncertain() {
    let fx = Fixture::new();
    let mut lost = recap(true);
    lost["outcome"] = json!("deferred");
    lost["unreachable"] = json!("Shared connection closed");
    fx.set("recap.json", &lost.to_string());
    let done = run(&fx).await;
    assert!(
        matches!(done.result, Err(Failure::Uncertain(_))),
        "{:?}",
        done.result
    );
}

#[tokio::test]
async fn a_guest_lost_in_a_task_the_play_ignored_is_uncertain_with_no_outcome_either() {
    let fx = Fixture::new();
    let mut lost = recap(true);
    lost["unreachable"] = json!("Shared connection closed");
    fx.set("recap.json", &lost.to_string());
    let done = run(&fx).await;
    assert!(
        matches!(done.result, Err(Failure::Uncertain(_))),
        "{:?}",
        done.result
    );
}

#[tokio::test]
async fn an_undeclared_outcome_is_never_repeated() {
    let fx = Fixture::new();
    let mut surprise = recap(true);
    surprise["outcome"] = json!("hidden\u{200b}password");
    fx.set("recap.json", &surprise.to_string());
    let done = run(&fx).await;
    let text = format!("{:?} {}", done.result, done.log);
    assert!(!text.contains("hidden"), "{text}");
    assert!(!text.contains("200b"), "{text}");
    assert!(message(&done.result).contains("does not declare"));
}

#[tokio::test]
async fn ssh_text_is_masked_before_it_is_cut() {
    let fx = Fixture::new();
    let mut refused = recap(false);
    refused["unreachable"] = json!(format!("{} Permission denied (publickey).", *LONG));
    fx.set("recap.json", &refused.to_string());
    fx.set("exit", "4");
    let done = run(&fx).await;
    match done.result {
        Err(Failure::Failed { message, .. }) => {
            assert!(!message.contains("L0ng"), "{message}");
            assert!(
                message.ends_with("*** Permission denied (publickey)."),
                "{message}"
            );
        }
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn a_guest_lost_after_an_outcome_was_reported_is_uncertain() {
    let fx = Fixture::new();
    let mut lost = recap(true);
    lost["outcome"] = json!("deferred");
    lost["unreachable"] = json!("Shared connection to 10.0.0.5 closed.");
    lost["unreachableTask"] = json!("Later task");
    fx.set("recap.json", &lost.to_string());
    fx.set("exit", "4");
    let done = run(&fx).await;
    assert!(
        matches!(done.result, Err(Failure::Uncertain(_))),
        "{:?}",
        done.result
    );
}

#[tokio::test]
async fn a_secret_in_a_task_name_is_masked_in_what_is_kept() {
    let fx = Fixture::new();
    let mut failed = recap(true);
    failed["failedTask"] = json!(format!("Connect with {PASSWORD}"));
    fx.set("recap.json", &failed.to_string());
    fx.set("exit", "2");
    let done = run(&fx).await;
    match done.result {
        Err(Failure::Failed { outputs, .. }) => {
            let outputs = outputs.unwrap().to_string();
            assert!(!outputs.contains("scale"), "{outputs}");
        }
        other => panic!("{other:?}"),
    }
    assert!(!done.log.contains("scale"), "{}", done.log);
    let mut stack = vec![done.workspace.clone()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                stack.push(path);
            } else if let Ok(text) = std::fs::read_to_string(&path) {
                assert!(!text.contains("scale"), "{path:?}");
            }
        }
    }
}

#[tokio::test]
async fn a_secret_in_the_task_a_guest_was_lost_on_is_masked() {
    let fx = Fixture::new();
    let mut lost = recap(false);
    lost["unreachable"] = json!("Connection refused");
    lost["unreachableTask"] = json!(format!("Connect with {PASSWORD}"));
    fx.set("recap.json", &lost.to_string());
    fx.set("exit", "4");
    let done = run(&fx).await;
    match done.result {
        Err(Failure::Failed { outputs, .. }) => {
            let outputs = outputs.unwrap().to_string();
            assert!(!outputs.contains("scale"), "{outputs}");
        }
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn a_killed_run_is_uncertain() {
    let fx = Fixture::new();
    fx.set("recap.json", &recap(true).to_string());
    fx.set("kill", "");
    let done = run(&fx).await;
    match done.result {
        Err(Failure::Uncertain(message)) => assert!(message.contains("any lock"), "{message}"),
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn a_guest_lost_during_a_task_is_uncertain() {
    let fx = Fixture::new();
    let mut lost = recap(true);
    lost["unreachable"] = json!("Shared connection to 10.0.0.5 closed.");
    lost["unreachableTask"] = json!("Install tools");
    fx.set("recap.json", &lost.to_string());
    fx.set("exit", "4");
    let done = run(&fx).await;
    assert!(matches!(done.result, Err(Failure::Uncertain(_))));
}

const OLD_ONE: &str =
    "-----BEGIN OPENSSH PRIVATE KEY-----\nb25l\n-----END OPENSSH PRIVATE KEY-----\n";
const OLD_TWO: &str =
    "-----BEGIN OPENSSH PRIVATE KEY-----\ndHdv\n-----END OPENSSH PRIVATE KEY-----\n";

async fn confirming(fx: &Fixture, keys: &str) -> Finished {
    let mut body = input();
    body["expectRefused"] = json!("ansible.refused-keys");
    let named = HashMap::from([
        ("ansible.ssh-key".to_owned(), SSH_KEY.to_owned()),
        ("ansible.refused-keys".to_owned(), keys.to_owned()),
        ("ansible.var.tailscale_key".to_owned(), PASSWORD.to_owned()),
        ("ansible.file.git_key_src".to_owned(), "git-key".to_owned()),
    ]);
    exec(
        fx,
        "run",
        body,
        Secrets::new(named),
        vec![preview_artifact(Value::Null)],
    )
    .await
}

/// Scripts what each login in turn answers, by the number of the run.
fn answers(fx: &Fixture, logins: &[(&str, i32)]) {
    for (index, (text, exit)) in logins.iter().enumerate() {
        let number = index + 1;
        let mut answer = recap(text.is_empty());
        if !text.is_empty() {
            answer["unreachable"] = json!(text);
        }
        fx.set(&format!("recap.{number}.json"), &answer.to_string());
        fx.set(&format!("exit.{number}"), &exit.to_string());
    }
}

const SSHD_SAYS_NO: &str = "ops@10.0.0.5: Permission denied (publickey).";

fn offered(fx: &Fixture, run: usize) -> String {
    let document: Value = serde_json::from_str(&fx.read(&format!("stdin.{run}.json"))).unwrap();
    document["sshKey"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn each_old_key_is_offered_alone_and_then_the_key_in_use() {
    let fx = Fixture::new();
    answers(&fx, &[(SSHD_SAYS_NO, 4), (SSHD_SAYS_NO, 4), ("", 0)]);
    let done = confirming(&fx, &format!("{OLD_ONE}\n{OLD_TWO}")).await;
    match done.result {
        Ok(success) => assert_eq!(success.outputs["refusedKeys"], json!(2)),
        Err(failure) => panic!("{}", failure.message()),
    }
    assert_eq!(fx.read("runs").trim(), "3");
    assert_eq!(offered(&fx, 1), OLD_ONE);
    assert_eq!(offered(&fx, 2), OLD_TWO);
    assert_eq!(offered(&fx, 3), SSH_KEY);
}

#[tokio::test]
async fn a_login_with_any_old_key_is_the_failure_and_says_which() {
    let fx = Fixture::new();
    answers(&fx, &[(SSHD_SAYS_NO, 4), ("", 0)]);
    let done = confirming(&fx, &format!("{OLD_ONE}{OLD_TWO}")).await;
    assert!(message(&done.result).contains("still accepts old key 2 of 2"));
    assert_eq!(fx.read("runs").trim(), "2");
}

#[tokio::test]
async fn a_session_that_failed_after_the_login_is_not_a_refusal() {
    let long = "x".repeat(2000);
    for text in [
        // As ssh reports a forced command that fails, in this order. It can quote a refusal.
        "Authenticated to g ([10.0.0.5]:22) using \"publickey\".\nPermission denied (publickey).\nTransferred: sent 1, received 1 bytes",
        // A forced command that is itself an ssh to somewhere else.
        "Authenticated to g ([10.0.0.5]:22) using \"publickey\".\nops@inner: Permission denied (publickey).",
        // Past what a report keeps, so what ssh said first has been cut by the end.
        &format!(
            "Authenticated to g ([10.0.0.5]:22) using \"publickey\".\n{long}\nops@10.0.0.5: Permission denied (publickey)."
        ),
        // One key of two: sshd took it.
        "Authenticated using \"publickey\" with partial success.\nops@10.0.0.5: Permission denied (password).",
    ] {
        let fx = Fixture::new();
        answers(&fx, &[(text, 4), ("", 0)]);
        let done = confirming(&fx, OLD_ONE).await;
        assert!(
            message(&done.result).contains("still accepts old key 1 of 1"),
            "{text}"
        );
        assert_eq!(fx.read("runs").trim(), "1", "{text}");
    }
}

#[tokio::test]
async fn a_refusal_counts_only_if_the_key_in_use_then_gets_in() {
    let fx = Fixture::new();
    // As with DenyUsers: sshd turns everyone away, so this is no answer about the key.
    answers(&fx, &[(SSHD_SAYS_NO, 4), (SSHD_SAYS_NO, 4)]);
    let done = confirming(&fx, OLD_ONE).await;
    let text = message(&done.result);
    assert!(text.contains("the key in use did not log in"), "{text}");
}

#[tokio::test]
async fn a_guest_that_did_not_answer_said_nothing_about_a_key() {
    for text in [
        "Connection timed out",
        "ssh: connect to host g port 22: Permission denied",
        // Not ssh giving up on this guest, whatever else ssh failed to report.
        "Permission denied (publickey).",
        "ops@inner: Permission denied (publickey).",
        // A banner saying it, then a login that timed out.
        "ops@10.0.0.5: Permission denied (publickey).\nConnection closed by 10.0.0.5 port 22",
        "Received disconnect from g: Too many authentication failures",
        "Host key verification failed.",
    ] {
        let fx = Fixture::new();
        answers(&fx, &[(text, 4), ("", 0)]);
        let done = confirming(&fx, OLD_ONE).await;
        assert!(done.result.is_err(), "{text}");
        assert_eq!(fx.read("runs").trim(), "1", "{text}");
    }
}

#[tokio::test]
async fn keys_that_cannot_be_told_apart_are_not_tried() {
    let fx = Fixture::new();
    for keys in [
        "",
        "not a key",
        OLD_ONE.trim_end_matches("-----END OPENSSH PRIVATE KEY-----\n"),
    ] {
        let done = confirming(&fx, keys).await;
        assert!(done.result.is_err(), "{keys}");
    }
    assert_eq!(fx.read("runs"), "");
}

#[tokio::test]
async fn a_refused_host_key_is_a_failure_that_says_so() {
    let fx = Fixture::new();
    let mut refused = recap(false);
    refused["unreachable"] = json!("Host key verification failed.");
    fx.set("recap.json", &refused.to_string());
    fx.set("exit", "4");
    let done = run(&fx).await;
    match done.result {
        Err(Failure::Failed { message, .. }) => {
            assert!(message.contains("not the pinned one"), "{message}");
            assert!(message.contains("SHA256:"), "{message}");
        }
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn a_failed_login_gives_ssh_s_reason() {
    let fx = Fixture::new();
    let mut refused = recap(false);
    refused["unreachable"] =
        json!("a banner\r\nmore banner\r\nops@g: Permission denied (publickey).\r\n");
    fx.set("recap.json", &refused.to_string());
    fx.set("exit", "4");
    let done = run(&fx).await;
    match done.result {
        Err(Failure::Failed { message, .. }) => {
            assert!(
                message.ends_with("Permission denied (publickey)."),
                "{message}"
            );
            assert!(!message.contains("banner"), "{message}");
        }
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn a_declared_outcome_is_not_a_failure() {
    let fx = Fixture::new();
    let mut deferred = recap(true);
    deferred["outcome"] = json!("deferred");
    deferred["detail"] = json!(format!("Three threads, {PASSWORD}"));
    fx.set("recap.json", &deferred.to_string());
    fx.set("exit", "2");
    let done = run(&fx).await;
    let success = done.result.unwrap();
    assert_eq!(success.outputs["outcome"], "deferred");
    assert_eq!(success.outputs["detail"], "Three threads, ***");
}

#[tokio::test]
async fn an_undeclared_outcome_is_a_failure() {
    let fx = Fixture::new();
    let mut surprise = recap(true);
    surprise["outcome"] = json!("surprise");
    fx.set("recap.json", &surprise.to_string());
    let done = run(&fx).await;
    assert!(message(&done.result).contains("does not declare"));
}

#[tokio::test]
async fn a_run_past_its_limit_is_stopped_and_uncertain() {
    let fx = Fixture::new();
    let mut quick = input();
    quick["timeoutMinutes"] = json!(0);
    fx.set("sleep", "30");
    let done = exec(
        &fx,
        "run",
        quick,
        secrets(),
        vec![preview_artifact(Value::Null)],
    )
    .await;
    match done.result {
        Err(Failure::Uncertain(message)) => assert!(message.contains("limit"), "{message}"),
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn reserved_names_and_bad_pins_are_refused_before_anything_runs() {
    let fx = Fixture::new();
    for (pointer, value) in [
        ("/vars", json!({ "ansible_ssh_common_args": "x" })),
        (
            "/secretVars",
            json!({ "ansible_password": "ansible.ssh-key" }),
        ),
        ("/approvedVars", json!({ "octopushy": 1 })),
        ("/host/hostKey", json!("not a key")),
        ("/root", json!("../outside")),
        ("/playbook", json!("../../../etc/passwd")),
    ] {
        let mut bad = input();
        *bad.pointer_mut(pointer)
            .unwrap_or_else(|| panic!("{pointer}")) = value;
        let done = exec(
            &fx,
            "run",
            bad,
            secrets(),
            vec![preview_artifact(Value::Null)],
        )
        .await;
        assert!(done.result.is_err(), "{pointer}");
    }
    assert!(fx.read("args.log").is_empty(), "nothing ran");
}

/// Recaps as a real run wrote them. This one comes from a play that ignored an unreachable
/// host: a task removed the login and lost its connection, and the next login was refused.
#[tokio::test]
async fn a_refused_login_after_a_lost_connection_stays_uncertain() {
    let fx = Fixture::new();
    fx.set(
        "recap.json",
        r#"{"reached": true, "tasks": 2, "unreachable": "Shared connection to 10.1.0.31 closed.", "unreachableTask": "Remove the login", "stats": {"unreachable": 2}}"#,
    );
    let done = run(&fx).await;
    assert!(
        matches!(&done.result, Err(Failure::Uncertain(_))),
        "{:?}",
        done.result
    );
}

#[tokio::test]
async fn a_task_failure_with_a_name_too_long_to_report_stays_a_failure() {
    let fx = Fixture::new();
    fx.set(
        "recap.json",
        r#"{"reached": true, "tasks": 1, "failedTask": "(too long to report)", "stats": {"failures": 1}}"#,
    );
    fx.set("exit", "2");
    let done = run(&fx).await;
    assert!(
        matches!(&done.result, Err(Failure::Failed { .. })),
        "{:?}",
        done.result
    );
}

#[tokio::test]
async fn a_secret_stripped_for_a_task_banner_is_masked() {
    let fx = Fixture::new();
    fx.set("echo", "TASK [padded-secret] ****");
    let done = run(&fx).await;
    assert!(!done.log.contains("padded-secret"), "{}", done.log);
    assert!(done.log.contains("TASK [***]"), "{}", done.log);
}

#[tokio::test]
async fn the_limit_still_applies_while_output_is_held_open() {
    use octopushy::tools::{Invocation, Tool};
    let fx = Fixture::new();
    let program = fx.cfg.runtime.ansible_binary.clone();
    // Exits at once, leaving a child with its output: nothing but the limit ends this.
    std::fs::write(&program, "#!/bin/sh\nsleep 60 &\nexit 0\n").unwrap();
    let log = AttemptLogger::new(
        Arc::new(LogBuffer::default()),
        Arc::new(Masker::new([])),
        Arc::new(Notify::new()),
    );
    let stop = CancellationToken::new();
    let cancel = stop.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        cancel.cancel();
    });
    let started = std::time::Instant::now();
    let invocation = Invocation {
        tool: Tool::Ansible,
        name: "held-open".into(),
        image: "",
        workspace: fx.dir.path(),
        workdir: fx.dir.path(),
        plugin_cache: None,
        args: vec![],
        settings: vec![],
        env: vec![],
        stdin: None,
        capture_stdout: false,
        stderr_mark: None,
        control_prefix: None,
        user: None,
    };
    let out = fx.cfg.runtime.run(invocation, &log, &stop).await.unwrap();
    assert!(
        started.elapsed() < Duration::from_secs(10),
        "{:?}",
        started.elapsed()
    );
    assert!(out.cancelled);
}

#[tokio::test]
async fn a_container_runtime_that_stops_answering_cannot_hold_the_run_open() {
    use octopushy::tools::{Invocation, RuntimeKind, Tool, ToolRuntime};
    use std::os::unix::fs::PermissionsExt;
    let fx = Fixture::new();
    let binary = fx.dir.path().join("fake-runtime");
    // Leaves a child holding the output, then hangs when asked to kill the container.
    std::fs::write(
        &binary,
        "#!/bin/sh\nif [ \"$1\" = kill ]; then exec sleep 60; fi\nsleep 60 &\nexit 0\n",
    )
    .unwrap();
    std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut runtime = ToolRuntime::new(RuntimeKind::Podman, None, "tofu".into(), None);
    runtime.container_binary = binary;
    runtime.kill_grace = Duration::from_millis(50);
    let log = AttemptLogger::new(
        Arc::new(LogBuffer::default()),
        Arc::new(Masker::new([])),
        Arc::new(Notify::new()),
    );
    let stop = CancellationToken::new();
    let cancel = stop.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        cancel.cancel();
    });
    let started = std::time::Instant::now();
    let invocation = Invocation {
        tool: Tool::Ansible,
        name: "stuck-runtime".into(),
        image: "example/image",
        workspace: fx.dir.path(),
        workdir: fx.dir.path(),
        plugin_cache: None,
        args: vec![],
        settings: vec![],
        env: vec![],
        stdin: None,
        capture_stdout: false,
        stderr_mark: None,
        control_prefix: None,
        user: None,
    };
    let out = tokio::time::timeout(
        Duration::from_secs(10),
        runtime.run(invocation, &log, &stop),
    )
    .await
    .expect("the run ended")
    .unwrap();
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "{:?}",
        started.elapsed()
    );
    assert!(out.cancelled);
}

#[tokio::test]
async fn force_stop_terminates_a_running_playbook_and_releases_its_slot() {
    use octopushy::attempts::{AttemptManager, SessionCursor};
    use octopushy::outbox::Outbox;
    use octopushy_proto::v1::{Assignment, Outcome, agent_message::Kind};
    let fx = Fixture::new();
    fx.set("sleep", "600");
    let manager = AttemptManager::new(
        fx.dir.path().join("managed"),
        Outbox::open(fx.dir.path().join("outbox")).unwrap(),
        Arc::new(fx.cfg),
    );
    manager.accept(Assignment {
        attempt_id: "forced-ansible".into(),
        executor: "ansible".into(),
        action: "run".into(),
        input_json: input().to_string(),
        files_tar_gz: repo(),
        artifacts: vec![preview_artifact(Value::Null)],
        secrets: HashMap::from([
            ("ansible.ssh-key".into(), SSH_KEY.into()),
            ("ansible.var.tailscale_key".into(), PASSWORD.into()),
            ("ansible.file.git_key_src".into(), "git-key".into()),
        ]),
        ..Default::default()
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        while !fx.rec.join("runs").exists() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    manager.cancel_requested("forced-ansible", true);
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
    .expect("playbook must release the slot");
    assert_eq!(results["forced-ansible"].outcome(), Outcome::Uncertain);
    assert!(manager.is_idle());
}

#[tokio::test]
async fn disk_report_passes_through_masked_on_success_and_is_dropped_on_failure() {
    let fx = Fixture::new();
    let mut ok = recap(true);
    ok["outcome"] = json!("deferred");
    ok["detail"] = json!("Could free 0.5 GiB.");
    ok["disk"] = json!({
        "filesystem": { "path": "/", "type": "btrfs", "size": 322015170560u64, "free": 154833584128u64 },
        "totals": { "node": { "eligible": 214748364u64, "kept": 0u64 } },
        "kept_by_reason": { "T3 thread": 206373175296u64 },
        "largest_kept": [format!("1.0 GiB /tmp/{PASSWORD}: kept")]
    });
    fx.set("recap.json", &ok.to_string());
    let done = run(&fx).await;
    let out = done.result.expect("declared outcome succeeds").outputs;
    let disk = out.get("disk").expect("disk object carried");
    assert_eq!(disk["filesystem"]["type"], "btrfs");
    let kept = disk["largest_kept"][0].as_str().unwrap();
    assert!(!kept.contains("scale"), "secret must be masked: {kept}");
    assert!(kept.contains("***"), "masked marker expected: {kept}");

    // Failed run carries no disk report.
    let mut failed = recap(true);
    failed["failedTask"] = json!("Scan");
    failed["disk"] = ok["disk"].clone();
    fx.set("recap.json", &failed.to_string());
    fx.set("exit", "2");
    let done = run(&fx).await;
    match done.result {
        Err(Failure::Failed { outputs, .. }) => {
            assert!(outputs.unwrap().get("disk").is_none());
        }
        other => panic!("{other:?}"),
    }

    // Non-object disk is ignored.
    let mut non_obj = recap(true);
    non_obj["disk"] = json!("not an object");
    fx.set("recap.json", &non_obj.to_string());
    fx.set("exit", "0");
    let done = run(&fx).await;
    let out = done.result.expect("succeeds").outputs;
    assert!(out.get("disk").is_none());
}
