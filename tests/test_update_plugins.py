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
        return result.stdout, json.loads(report.read_text(encoding="utf-8"))

    def test_preview_reads_each_marketplace_format_without_reporting_changes(self):
        self.cli("claude", [{"name": "demo"}], [])
        market = {"name": "demo", "marketplaceSource": {"sourceType": "local"}}
        self.cli("codex", {"marketplaces": [market]}, {"installed": []})
        output, report = self.preview(0)
        self.assertIn("[Claude] Marketplaces: demo", output)
        self.assertIn("[Codex] Marketplaces: demo", output)
        self.assertIn("Dry run", output)
        self.assertNotIn("Passed", output)
        self.assertNotIn("removed", output)
        messages = output.replace(str(self.home.resolve()), "").replace(str(self.home), "")
        self.assertNotIn(";", messages)
        self.assertTrue(report["dry_run"])
        self.assertEqual(report["verified_installations"], 0)
        self.assertEqual(report["removed_caches"], [])

    def test_wrong_marketplace_formats_identify_the_command(self):
        self.cli("claude", {"marketplaces": []}, [])
        self.cli("codex", [], {"installed": []})
        output, report = self.preview(1)
        self.assertEqual(len(report["failures"]), 2)
        for tool in ("claude", "codex"):
            self.assertIn(f"{tool} plugin marketplace list --json", output)
        self.assertNotIn("list indices", output)


if __name__ == "__main__":
    unittest.main()
