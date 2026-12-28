import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class UpdatePluginsTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        (self.home / ".claude").mkdir()
        (self.home / ".claude/settings.json").write_text(
            '{"extraKnownMarketplaces":{"demo":{}}}', encoding="utf-8"
        )
        (self.home / ".codex").mkdir()
        (self.home / ".codex/config.toml").touch()

    def cli(self, tool, marketplaces, plugins):
        executable = self.home / tool
        executable.write_text(
            f'''#!/bin/sh
if [ "$*" = "--version" ]; then
    echo 1.0
elif [ "$*" = "plugin marketplace list --json" ]; then
    echo '{json.dumps(marketplaces)}'
elif [ "$*" = "plugin list --json" ] || [ "$*" = "plugin list --marketplace demo --json" ]; then
    echo '{json.dumps(plugins)}'
else
    : > "$HOME/unexpected-cli-calls"
    exit 1
fi
''',
            encoding="utf-8",
        )
        executable.chmod(0o700)

    def preview(self, status):
        report = self.home / "report.json"
        script = Path(__file__).resolve().parents[1] / ".local/bin/update-plugins"
        result = subprocess.run(
            (sys.executable, script, "--dry-run", "--skip-marketplaces", "--report", report),
            cwd=self.home,
            env={"HOME": str(self.home), "PATH": str(self.home)},
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertEqual(result.returncode, status, result.stdout + result.stderr)
        self.assertFalse((self.home / "unexpected-cli-calls").exists())
        return result.stdout, json.loads(report.read_text(encoding="utf-8"))

    def test_preview_reads_each_marketplace_format_without_making_changes(self):
        plugin = "example@demo"
        self.cli("claude", [{"name": "demo"}], [{"id": plugin, "scope": "user"}])
        market = {"name": "demo", "marketplaceSource": {"sourceType": "local"}}
        self.cli(
            "codex",
            {"marketplaces": [market]},
            {"installed": [{"pluginId": plugin, "enabled": True}]},
        )

        output, report = self.preview(0)

        messages = output.replace(str(self.home.resolve()), "").replace(str(self.home), "")
        self.assertNotIn(";", messages)
        self.assertTrue(report["dry_run"])
        self.assertCountEqual(
            [
                (row["tool"], row["target"], row["status"])
                for row in report["results"]
                if row["stage"] == "update"
            ],
            [("claude", plugin, "planned"), ("codex", plugin, "planned")],
        )
        self.assertEqual(report["verified_installations"], 0)
        self.assertEqual(report["removed_caches"], [])
        self.assertEqual(report["removed_registrations"], [])
        self.assertEqual(report["native_removed_caches"], [])
        self.assertEqual(report["failures"], [])

    def test_wrong_marketplace_formats_identify_the_command(self):
        self.cli("claude", {"marketplaces": []}, [])
        self.cli("codex", [], {"installed": []})
        output, report = self.preview(1)
        failures = report["failures"]
        self.assertCountEqual(
            [(row["tool"], row["stage"]) for row in failures],
            [("claude", "inventory"), ("codex", "inventory")],
        )
        for failure in failures:
            command = f'{failure["tool"]} plugin marketplace list --json'
            self.assertIn(command, failure["detail"])
            self.assertIn(command, output)
        self.assertNotIn("list indices", output)

    def snapshot_fixture(self, permanent, recoverable=False):
        (self.home / ".claude/settings.json").unlink()
        if recoverable:
            (self.home / ".codex/config.toml").write_text(
                '[marketplaces.demo]\nsource_type = "git"\nsource = "https://example.invalid/demo.git"\n',
                encoding="utf-8",
            )
        executable = self.home / "codex"
        executable.write_text(
            f"""#!/bin/sh
if [ "$*" = "--version" ]; then
    echo 1.0
    exit 0
fi
printf '%s\\n' "$*" >> "$HOME/cli-calls"
case "$*" in
    "plugin marketplace list --json")
        if [ {int(recoverable)} = 1 ] && [ -d "$CODEX_HOME/.tmp/marketplaces/demo" ]; then
            echo '{{"marketplaces":[{{"name":"demo","marketplaceSource":{{"sourceType":"git"}}}}]}}'
            exit 0
        fi
        if [ {int(permanent)} = 1 ] || [ ! -f "$HOME/marketplace-ready" ]; then
            : > "$HOME/marketplace-ready"
            echo 'marketplace snapshot unavailable' >&2
            exit 1
        fi
        echo '{{"marketplaces":[{{"name":"demo","marketplaceSource":{{"sourceType":"local"}}}}]}}'
        ;;
    "plugin marketplace upgrade demo --json")
        if [ {int(recoverable)} != 1 ]; then
            exit 1
        fi
        /bin/mkdir -p "$CODEX_HOME/.tmp/marketplaces/demo"
        echo '{{"selectedMarketplaces":["demo"],"upgradedRoots":[]}}'
        ;;
    "plugin list --json"|"plugin list --marketplace demo --json")
        if [ {int(recoverable)} = 1 ]; then
            if [ -d "$CODEX_HOME/.tmp/marketplaces/demo" ]; then
                echo '{{"installed":[]}}'
                exit 0
            fi
            exit 1
        fi
        if [ ! -f "$HOME/plugins-ready" ]; then
            : > "$HOME/plugins-ready"
            echo 'marketplace snapshot unavailable' >&2
            exit 1
        fi
        echo '{{"installed":[{{"pluginId":"example@demo","enabled":true}}]}}'
        ;;
    *) exit 1 ;;
esac
""",
            encoding="utf-8",
        )
        executable.chmod(0o700)

    def snapshot_run(self, status, *args):
        report = self.home / "report.json"
        script = Path(__file__).resolve().parents[1] / ".local/bin/update-plugins"
        result = subprocess.run(
            (sys.executable, script, "--no-prune", "--report", report, *args),
            cwd=self.home,
            env={"HOME": str(self.home), "PATH": str(self.home)},
            capture_output=True,
            text=True,
            timeout=15,
        )
        self.assertEqual(result.returncode, status, result.stdout + result.stderr)
        calls = (self.home / "cli-calls").read_text(encoding="utf-8").splitlines()
        return json.loads(report.read_text(encoding="utf-8")), calls

    def test_transient_snapshot_failure_preserves_plugin_update_plan(self):
        self.snapshot_fixture(permanent=False)
        report, calls = self.snapshot_run(0, "--dry-run")
        self.assertFalse(report["failures"])
        self.assertEqual(
            [
                row["target"]
                for row in report["results"]
                if row["stage"] == "update" and row["status"] == "planned"
            ],
            ["example@demo"],
        )
        self.assertEqual(len(calls), 4)
        self.assertEqual(calls[0], calls[1])
        self.assertEqual(calls[2], calls[3])

    def test_persistent_snapshot_failure_does_not_mutate_plugins(self):
        self.snapshot_fixture(permanent=True)
        report, calls = self.snapshot_run(1)
        self.assertEqual(len(report["failures"]), 1)
        self.assertEqual(report["failures"][0]["stage"], "inventory")
        self.assertEqual(len(calls), 4)
        self.assertEqual(set(calls), {"plugin marketplace list --json"})
        self.assertEqual(report["verified_installations"], 0)
        self.assertFalse(report["removed_caches"])
        self.assertFalse(report["removed_registrations"])


    def test_normal_update_recovers_missing_git_marketplace_once(self):
        self.snapshot_fixture(permanent=True, recoverable=True)
        report, calls = self.snapshot_run(0)
        self.assertFalse(report["failures"])
        self.assertTrue((self.home / ".codex/.tmp/marketplaces/demo").is_dir())
        self.assertEqual(calls.count("plugin marketplace upgrade demo --json"), 1)
        upgrade = calls.index("plugin marketplace upgrade demo --json")
        self.assertEqual(calls[upgrade - 1], "plugin list --marketplace demo --json")
        self.assertIn("plugin marketplace list --json", calls[upgrade + 1:])

    def test_dry_run_and_skip_do_not_recover_missing_git_marketplace(self):
        self.snapshot_fixture(permanent=True, recoverable=True)
        for flag in ("--dry-run", "--skip-marketplaces"):
            with self.subTest(flag=flag):
                report, calls = self.snapshot_run(1, flag)
                self.assertEqual(len(report["failures"]), 1)
                self.assertEqual(set(calls), {"plugin marketplace list --json"})
                self.assertFalse((self.home / ".codex/.tmp/marketplaces/demo").exists())
                (self.home / "cli-calls").unlink()


if __name__ == "__main__":
    unittest.main()
