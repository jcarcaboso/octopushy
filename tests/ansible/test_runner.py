"""octopushy-ansible with a fake ansible-playbook: no Ansible, ssh or network needed."""
import importlib.machinery
import importlib.util
import json
import os
import signal
import stat
import subprocess
import sys
import tempfile
import textwrap
import time
import types
import unittest
from pathlib import Path
from unittest import mock

RUNNER = Path(__file__).resolve().parents[2] / "agent/ansible/octopushy-ansible"
KEY = "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----"


def load():
    loader = importlib.machinery.SourceFileLoader("octopushy_ansible", str(RUNNER))
    spec = importlib.util.spec_from_loader("octopushy_ansible", loader)
    module = importlib.util.module_from_spec(spec)
    loader.exec_module(module)
    return module


class Recap(unittest.TestCase):
    def callback(self, enabled=True):
        """The callback, with just enough of Ansible for it to import."""
        ansible = types.ModuleType("ansible")
        plugins = types.ModuleType("ansible.plugins")
        callback = types.ModuleType("ansible.plugins.callback")
        callback.CallbackBase = type("CallbackBase", (), {"__init__": lambda self: None})
        modules = {"ansible": ansible, "ansible.plugins": plugins, "ansible.plugins.callback": callback}
        environment = {"OCTOPUSHY_RECAP": "1"} if enabled else {}
        with mock.patch.dict(sys.modules, modules), mock.patch.dict(os.environ, environment):
            spec = importlib.util.spec_from_file_location("octopushy_recap", RUNNER.with_name("octopushy_recap.py"))
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module.CallbackModule()

    def finish(self, callback, custom=None):
        stats = types.SimpleNamespace(processed={"g": 1}, summarize=lambda host: {"ok": 2}, custom=custom or {})
        with mock.patch("os.write") as write:
            callback.v2_playbook_on_stats(stats)
        if not write.called:
            return None
        fd, line = write.call_args.args
        self.assertEqual(fd, 2)
        text = line.decode()
        self.assertTrue(text.startswith("octopushy-recap: ") and text.endswith("\n"), text)
        self.assertEqual(text.count("\n"), 1)
        return json.loads(text.removeprefix("octopushy-recap: "))

    def test_nothing_is_reported_until_the_playbook_ends(self):
        callback = self.callback()
        with mock.patch("os.write") as write:
            callback.v2_playbook_on_task_start(None, False)
            callback.v2_runner_on_ok(None)
        write.assert_not_called()
        recap = self.finish(callback)
        self.assertEqual((recap["tasks"], recap["reached"], recap["stats"]["ok"]), (1, True, 2))

    def test_a_preview_reports_nothing(self):
        self.assertIsNone(self.finish(self.callback(enabled=False)))

    def test_an_outcome_of_any_scope_is_reported(self):
        recap = self.finish(self.callback(), {"_run": {"octopushy_outcome": "deferred", "octopushy_detail": "busy"}})
        self.assertEqual((recap["outcome"], recap["detail"]), ("deferred", "busy"))

    def test_reports_are_short_texts_and_nothing_else(self):
        reported = {
            "certificate_sha256": "ab" * 32,
            "cluster_role": "primary",
            "number": 5,
            "nested": {"a": "b"},
            "long": "x" * 255,
            "escaped": "\x01" * 50,
            "x" * 65: "named too long",
            "": "no name",
        }
        recap = self.finish(self.callback(), {"_run": {"octopushy_reports": reported}})
        self.assertEqual(recap["reports"], {"certificate_sha256": "ab" * 32, "cluster_role": "primary"})

    def test_reports_that_are_not_a_mapping_are_none(self):
        recap = self.finish(self.callback(), {"_run": {"octopushy_reports": "ab" * 32}})
        self.assertEqual(recap["reports"], {})

    def test_at_most_eight_reports_are_kept(self):
        reported = {f"r{i}": "v" for i in range(20)}
        recap = self.finish(self.callback(), {"_run": {"octopushy_reports": reported}})
        self.assertEqual(len(recap["reports"]), 8)

    def unreachable(self, callback, task, message):
        callback.v2_runner_on_unreachable(types.SimpleNamespace(task_name=task, _result={"msg": message}))

    def test_one_refused_login_stays_a_login_that_was_refused(self):
        callback = self.callback()
        self.unreachable(callback, "Connect", "Permission denied (publickey).")
        recap = self.finish(callback)
        self.assertFalse(recap["reached"])
        self.assertEqual(recap["unreachableTask"], "Connect")

    def test_a_refused_login_cannot_vouch_for_the_task_lost_before_it(self):
        callback = self.callback()
        self.unreachable(callback, "Remove the key", "Shared connection closed.")
        self.unreachable(callback, "Try again", "Permission denied (publickey).")
        recap = self.finish(callback)
        self.assertTrue(recap["reached"])
        self.assertEqual(recap["unreachableTask"], "Remove the key")

    def test_the_worst_recap_fits_on_the_agents_line(self):
        # Every text at the limit, in the characters that cost the most as written.
        for character in ("\U0001f600", "\x01", '"'):
            for size in (1000, 1279, 1280, 5000):
                callback = self.callback()
                text = character * size
                callback.v2_runner_on_failed(types.SimpleNamespace(task_name=text))
                self.unreachable(callback, text, text)
                stats = types.SimpleNamespace(
                    processed={"g": 1}, summarize=lambda host: {"ok": 2},
                    custom={"_run": {"octopushy_outcome": text, "octopushy_detail": text,
                                     "octopushy_reports": {f"{i:02}" + "\x01" * 10: "\x01" * 42 for i in range(8)},
                                     "octopushy_disk": {"filesystem": {"path": "/", "type": "btrfs", "size": 100, "free": 50},
                                                        "largest_kept": [f"{i}.0 GiB /path/{i}/" + "x" * 180 for i in range(25)]}}},
                )
                with mock.patch("os.write") as write:
                    callback.v2_playbook_on_stats(stats)
                line = write.call_args.args[1]
                self.assertLess(len(line), 32 * 1024, (character, size))
                json.loads(line.decode().removeprefix("octopushy-recap: "))

    def test_a_text_too_long_to_fit_is_named_not_cut(self):
        callback = self.callback()
        callback.v2_runner_on_failed(types.SimpleNamespace(task_name="\U0001f600" * 8192))
        self.assertEqual(self.finish(callback)["failedTask"], "(too long to report)")

    def test_a_long_ssh_failure_is_kept_whole_for_the_agent_to_mask(self):
        callback = self.callback()
        message = "@" * 5000 + "\nHost key verification failed."
        callback.v2_runner_on_unreachable(types.SimpleNamespace(_result={"msg": message}, task_name="Facts"))
        recap = self.finish(callback)
        self.assertEqual(recap["unreachable"], message)
        self.assertFalse(recap["reached"])

    def test_a_task_result_is_never_recorded(self):
        callback = self.callback()
        callback.v2_runner_on_failed(types.SimpleNamespace(_result={"msg": "s3cret"}, task_name="Install"))
        recap = self.finish(callback)
        self.assertEqual(recap["failedTask"], "Install")
        self.assertNotIn("s3cret", json.dumps(recap))

    def test_a_long_name_is_kept_whole_or_not_at_all(self):
        callback = self.callback()
        whole = "x" * 4000
        callback.v2_runner_on_failed(types.SimpleNamespace(task_name=whole))
        self.assertEqual(self.finish(callback)["failedTask"], whole)
        callback.v2_runner_on_failed(types.SimpleNamespace(task_name="x" * 9000))
        self.assertEqual(self.finish(callback)["failedTask"], "(too long to report)")

    def test_a_non_ascii_name_stays_as_it_is(self):
        callback = self.callback()
        callback.v2_runner_on_failed(types.SimpleNamespace(task_name="pässwörd"))
        with mock.patch("os.write") as write:
            callback.v2_playbook_on_stats(types.SimpleNamespace(processed={}, summarize=None, custom={}))
        self.assertIn("pässwörd".encode(), write.call_args.args[1])


class Mounts(unittest.TestCase):
    def mountinfo(self, *mounts):
        return "\n".join(f"1 2 0:1 / {mount} rw - {kind} none rw" for mount, kind in mounts)

    def test_the_longest_mount_over_the_path_decides(self):
        runner = load()
        self.assertTrue(runner.is_memory("/tmp", self.mountinfo(("/", "overlay"), ("/tmp", "tmpfs"))))
        self.assertFalse(runner.is_memory("/tmp", self.mountinfo(("/", "overlay"))))
        self.assertFalse(runner.is_memory("/tmp", self.mountinfo(("/", "tmpfs"), ("/tmp", "ext4"))))
        self.assertFalse(runner.is_memory("/tmp", self.mountinfo(("/", "overlay"), ("/tmpfoo", "tmpfs"))))


@unittest.skipUnless(load().tmp_is_memory(), "needs /tmp on tmpfs")
class Runs(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.bin = Path(self.dir.name) / "bin"
        self.bin.mkdir()
        self.record = Path(self.dir.name) / "record"
        self.record.mkdir()
        (self.bin / "python3").symlink_to(sys.executable)
        self.script("ansible-playbook", f"""
            #!/bin/sh
            printf '%s\\n' "$@" > {self.record}/args
            env | sort > {self.record}/env
            for a in "$@"; do case "$a" in @*)
              f="${{a#@}}"; cp "$f" {self.record}/vars; stat -c '%a' "$f" > {self.record}/mode
              stat -c '%a' "$(dirname "$f")" > {self.record}/dirmode
              echo "$f" > {self.record}/path
              sed -n 's/^"secret_src": "\\(.*\\)"$/\\1/p' "$f" > {self.record}/filepath
              [ -s {self.record}/filepath ] && cp "$(cat {self.record}/filepath)" {self.record}/file
            ;; esac; done
            [ -f {self.record}/sleep ] && sleep 30
            exit ${{FAKE_EXIT:-0}}
        """)
        self.script("ssh-agent", f"""
            #!/bin/sh
            while [ "$1" != -a ]; do shift; done
            touch "$2"
            echo running > {self.record}/agent
            exec sleep 60
        """)
        self.script("ssh-add", f"""
            #!/bin/sh
            cat > {self.record}/added
            [ -z "${{FAKE_BAD_KEY:-}}" ]
        """)

    def script(self, name, text):
        path = self.bin / name
        path.write_text(textwrap.dedent(text).lstrip())
        path.chmod(path.stat().st_mode | stat.S_IEXEC)

    def run_it(self, *args, secrets=None, env=None):
        environment = {
            "PATH": f"{self.bin}:/usr/bin:/bin",
            "HOME": self.dir.name,
            **(env or {}),
        }
        if secrets is not None:
            environment["OCTOPUSHY_STDIN"] = "1"
        return subprocess.run(
            [self.bin / "python3", RUNNER, *args],
            input=json.dumps(secrets).encode() if secrets is not None else None,
            env=environment,
            capture_output=True,
            check=False,
        )

    def test_a_preview_takes_nothing_from_stdin(self):
        done = self.run_it("--list-tasks", "site.yml")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual((self.record / "args").read_text(), "--list-tasks\nsite.yml\n")

    def test_what_a_repository_could_weaken_is_fixed(self):
        self.run_it("site.yml")
        env = (self.record / "env").read_text()
        for line in ("ANSIBLE_HOST_KEY_CHECKING=True", "ANSIBLE_PIPELINING=True", "ANSIBLE_NO_TARGET_SYSLOG=True",
                     "ANSIBLE_LOG_PATH=/dev/null", "ANSIBLE_KEEP_REMOTE_FILES=False", "ANSIBLE_VERBOSITY=0",
                     "ANSIBLE_CALLBACK_RESULT_FORMAT=yaml"):
            self.assertIn(line, env)

    def test_the_exit_status_is_passed_on(self):
        self.assertEqual(self.run_it("site.yml", env={"FAKE_EXIT": "4"}).returncode, 4)

    def test_secrets_are_private_unsafe_and_gone_afterwards(self):
        done = self.run_it("site.yml", secrets={
            "sshKey": KEY + "\r\n",
            "secretVars": {"app_password": 'pa"ss{{ x }}'},
            "secretFiles": {"secret_src": "file secret\n"},
        })
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual((self.record / "added").read_text(), KEY + "\n")
        self.assertEqual((self.record / "mode").read_text().strip(), "600")
        self.assertEqual((self.record / "dirmode").read_text().strip(), "700")
        self.assertIn('"app_password": !unsafe "pa\\"ss{{ x }}"', (self.record / "vars").read_text())
        self.assertEqual((self.record / "file").read_text(), "file secret\n")
        args = (self.record / "args").read_text()
        self.assertNotIn("ss{{ x }}", args)
        self.assertNotIn("file secret", args)
        env = (self.record / "env").read_text()
        self.assertNotIn("ss{{ x }}", env)
        self.assertNotIn("BEGIN OPENSSH", env)
        self.assertIn("SSH_AUTH_SOCK=", env)
        self.assertFalse(Path((self.record / "path").read_text().strip()).exists())

    def test_the_callback_reports_only_for_a_real_run(self):
        self.run_it("--list-tasks", "site.yml")
        self.assertNotIn("OCTOPUSHY_RECAP=", (self.record / "env").read_text())
        self.run_it("site.yml", secrets={"sshKey": KEY})
        self.assertIn("OCTOPUSHY_RECAP=1", (self.record / "env").read_text())

    def test_a_private_directory_the_agent_chose_is_removed(self):
        private = Path(tempfile.gettempdir()) / f"octopushy-attempt-test-{os.getpid()}"
        done = self.run_it("site.yml", secrets={"sshKey": KEY}, env={"OCTOPUSHY_SECRET_DIR": str(private)})
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertFalse(private.exists())

    def test_a_key_that_cannot_be_loaded_stops_the_run(self):
        done = self.run_it("site.yml", secrets={"sshKey": "nonsense"}, env={"FAKE_BAD_KEY": "1"})
        self.assertEqual(done.returncode, 78)
        self.assertIn(b"could not be loaded", done.stderr)
        self.assertNotIn(b"nonsense", done.stderr)
        self.assertFalse((self.record / "args").exists())

    def test_a_signal_reaches_ansible(self):
        (self.record / "sleep").write_text("")
        process = subprocess.Popen(
            [self.bin / "python3", RUNNER, "site.yml"],
            env={"PATH": f"{self.bin}:/usr/bin:/bin", "HOME": self.dir.name},
            stdin=subprocess.DEVNULL,
        )
        for _ in range(200):
            if (self.record / "args").exists():
                break
            time.sleep(0.02)
        process.send_signal(signal.SIGTERM)
        self.assertEqual(process.wait(timeout=10), 128 + signal.SIGTERM)


if __name__ == "__main__":
    unittest.main()
