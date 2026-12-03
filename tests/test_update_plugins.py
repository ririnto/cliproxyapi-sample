import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


UPDATER = Path(__file__).resolve().parents[1] / ".local/bin/update-plugins"
FAKE_PLUGIN_CLI = r"""
import json
import os
import sys
from pathlib import Path

tool = Path(sys.argv[0]).name
args = sys.argv[1:]
if args == ["--version"]:
    print("fixture CLI")
    raise SystemExit(0)

home = Path(os.environ["CLAUDE_CONFIG_DIR" if tool == "claude" else "CODEX_HOME"])
state_file = home / "fixture.json"
state = json.loads(state_file.read_text())
if args == ["plugin", "marketplace", "list", "--json"]:
    response = state["markets"]
    if tool == "codex":
        response = {"marketplaces": response}
elif args == ["plugin", "list", "--json"]:
    rows = state["rows"]
    if tool == "codex":
        if state.get("retry_inventory"):
            state["retry_inventory"] -= 1
            state_file.write_text(json.dumps(state))
            if state["retry_inventory"] == 0:
                rows = [
                    dict(row, enabled=False) if row["pluginId"] == "transient@local" else row
                    for row in rows
                ]
        response = {"installed": rows}
    else:
        response = rows
        if state.get("project_registration_change"):
            change = state["project_registration_change"]
            if any(row["scope"] == "user" and row["version"] == "2.0.0" for row in rows):
                change["reads_after_update"] += 1
                if change["reads_after_update"] == 2:
                    state["rows"] = [
                        dict(row, version="1.5.0", installPath=change["installPath"])
                        if row["scope"] == "project" else row
                        for row in rows
                    ]
                state_file.write_text(json.dumps(state))
elif args[:3] == ["plugin", "marketplace", "update"]:
    response = {"outcome": "error" if args[3] == "broken" else "ok"}
elif args[:2] in (["plugin", "update"], ["plugin", "add"]):
    plugin = args[2]
    with (home / "updates").open("a") as log:
        log.write(plugin + "\n")
    if plugin == "retry@market" and not state.get("retry_failed"):
        state["retry_failed"] = True
        state_file.write_text(json.dumps(state))
        response = {"outcome": "error"}
    elif plugin in {"unverified@market", "transient@local"}:
        if tool == "codex":
            state["retry_inventory"] = 2
            state_file.write_text(json.dumps(state))
        response = {"outcome": "error"}
    else:
        name, _, market = plugin.rpartition("@")
        path = home / "plugins" / "cache" / market / name / "2.0.0"
        path.mkdir()
        row = next(
            row
            for row in state["rows"]
            if row["id" if tool == "claude" else "pluginId"] == plugin
            and (tool == "codex" or row["scope"] == "user")
        )
        row.update(
            version="2.0.0",
            **{"installPath" if tool == "claude" else "installedPath": str(path)},
        )
        state_file.write_text(json.dumps(state))
        response = {
            "pluginId": plugin,
            "outcome": "ok",
            "scope": "user",
            "newVersion": "2.0.0",
            "version": "2.0.0",
            "installedPath": str(path),
        }
elif args[:2] == ["plugin", "uninstall"]:
    plugin, scope = args[2], args[4]
    state["rows"] = [
        row for row in state["rows"]
        if (row["id"], row["scope"], row.get("projectPath")) != (plugin, scope, os.getcwd())
    ]
    state_file.write_text(json.dumps(state))
    response = {"pluginId": plugin, "outcome": "ok", "scope": scope}
else:
    raise AssertionError(args)
print(json.dumps(response))
"""


class UpdatePluginsTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.claude = self.root / "claude-home"
        self.codex = self.root / "codex-home"
        self.bin = self.root / "bin"
        for path in (self.claude, self.codex, self.bin):
            path.mkdir()
        claude = self.bin / "claude"
        claude.write_text(f"#!{sys.executable}\n" + FAKE_PLUGIN_CLI)
        claude.chmod(0o700)
        (self.bin / "codex").symlink_to(claude.name)

    def run_updater(self, *args):
        report = self.root / "report.json"
        result = subprocess.run(
            [sys.executable, str(UPDATER), "--jobs", "1", "--report", str(report), *args],
            env={
                "PATH": str(self.bin),
                "CLAUDE_CONFIG_DIR": str(self.claude),
                "CODEX_HOME": str(self.codex),
            },
            cwd=self.root,
            capture_output=True,
            text=True,
            timeout=20,
        )
        self.assertTrue(report.is_file(), result.stderr)
        return result.returncode, [
            (r["stage"], r["target"], r["status"])
            for r in json.loads(report.read_text())["results"]
        ]

    def configure(self, home, rows, markets=("market",), *, enabled=None):
        if home == self.claude:
            (home / "settings.json").write_text(json.dumps({
                "extraKnownMarketplaces": dict.fromkeys(markets, {}),
                "enabledPlugins": enabled or {},
            }))
            markets = [{"name": market} for market in markets]
        else:
            (home / "config.toml").touch()
        (home / "fixture.json").write_text(json.dumps({"markets": list(markets), "rows": rows}))

    def test_dry_run_keeps_scope_and_marketplace_selection(self):
        first = self.root / "first"
        second = self.root / "second"
        first.mkdir()
        second.mkdir()
        self.configure(
            self.claude,
            [
                {"id": "invalid", "scope": "user"},
                {"id": "../invalid@market", "scope": "user"},
                {"id": "filtered@other", "scope": "user"},
                {"id": "managed@market", "scope": "managed"},
                {"id": "scoped@market", "scope": "project", "projectPath": str(first)},
                {"id": "scoped@market", "scope": "project", "projectPath": str(second)},
                {
                    "id": "stale@market",
                    "scope": "project",
                    "projectPath": str(self.root / "absent"),
                },
            ]
        )
        self.configure(
            self.codex,
            [
                {
                    "pluginId": "selected@recover",
                    "enabled": True,
                    "marketplaceSource": {"sourceType": "local"},
                }
            ],
            [{"name": "unknown"}, {"name": "recover"}, {"name": "openai-bundled"}],
        )
        code, rows = self.run_updater("--dry-run")
        self.assertEqual(code, 1)
        self.assertEqual(rows.count(("update", "scoped@market", "planned")), 1)
        self.assertIn(("update", "scoped@market", "failed"), rows)
        self.assertIn(("update", "managed@market", "skipped"), rows)
        self.assertIn(("registry", "stale@market", "planned"), rows)
        self.assertIn(("inventory", "unknown", "skipped"), rows)
        self.assertIn(("inventory", "openai-bundled", "skipped"), rows)
        self.assertIn(("update", "selected@recover", "planned"), rows)
        self.assertFalse(
            any(
                target in {"invalid", "../invalid@market", "filtered@other"}
                for _, target, _ in rows
            )
        )

    def test_preserves_unverified_registrations_and_unrecognized_caches(self):
        project = self.root / "project"
        project.mkdir()
        rows = []
        caches = {}
        for plugin in (
            "pruned@market",
            "retry@market",
            "unverified@market",
            "incomplete@market",
            "ignored@broken",
        ):
            name, _, market = plugin.rpartition("@")
            cache = self.claude / "plugins" / "cache" / market / name
            for entry in ("1.0.0", "scratch"):
                (cache / entry).mkdir(parents=True)
            caches[plugin] = cache
            registered = {
                "id": plugin,
                "scope": "user",
                "version": "1.0.0",
                "installPath": str(cache / "1.0.0"),
            }
            rows.append(registered)
            if plugin in {"pruned@market", "unverified@market"}:
                rows.append(dict(registered, scope="project", projectPath=str(project)))
            if plugin == "incomplete@market":
                rows.append(
                    dict(registered, scope="project", projectPath=str(project), installPath=None)
                )
        self.configure(
            self.claude, rows, ("market", "broken"),
            enabled={"pruned@market": True, "unverified@market": True},
        )
        transient = self.codex / "plugins" / "cache" / "local" / "transient" / "1.0.0"
        transient.mkdir(parents=True)
        self.configure(
            self.codex,
            [
                {
                    "pluginId": "transient@local",
                    "version": "1.0.0",
                    "enabled": True,
                    "installedPath": str(transient),
                }
            ],
            [{"name": "local", "marketplaceSource": {"sourceType": "local"}}],
        )
        code, rows = self.run_updater()
        self.assertEqual(code, 1)
        self.assertIn(("update", "ignored@broken", "skipped"), rows)
        self.assertIn(("update", "transient@local", "skipped"), rows)
        self.assertEqual((self.codex / "updates").read_text().splitlines(), ["transient@local"])
        attempts = (self.claude / "updates").read_text().splitlines()
        self.assertEqual(attempts.count("pruned@market"), 1)
        self.assertEqual(attempts.count("retry@market"), 2)
        self.assertEqual(
            [
                status
                for stage, target, status in rows
                if (stage, target) == ("update", "retry@market")
            ],
            ["retry", "completed", "verified"],
        )
        self.assertTrue((caches["retry@market"] / "2.0.0").is_dir())
        self.assertEqual(attempts.count("unverified@market"), 2)
        self.assertNotIn("ignored@broken", attempts)
        self.assertIn(("registry", "pruned@market", "unregistered"), rows)
        self.assertIn(("registry", "unverified@market", "skipped"), rows)
        self.assertIn(("cache", "incomplete@market", "skipped"), rows)
        self.assertTrue((caches["incomplete@market"] / "1.0.0").is_dir())
        self.assertTrue((caches["pruned@market"] / "scratch").is_dir())
        self.assertFalse((caches["pruned@market"] / "1.0.0").exists())

    def test_preserves_project_registration_changed_before_uninstall(self):
        project = self.root / "project"
        project.mkdir()
        cache = self.claude / "plugins" / "cache" / "market" / "example"
        (cache / "1.0.0").mkdir(parents=True)
        changed_cache = cache / "1.5.0"
        changed_cache.mkdir()
        user = {
            "id": "example@market",
            "scope": "user",
            "version": "1.0.0",
            "installPath": str(cache / "1.0.0"),
        }
        inherited = dict(user, scope="project", projectPath=str(project))
        self.configure(self.claude, [user, inherited], enabled={"example@market": True})
        state_file = self.claude / "fixture.json"
        state = json.loads(state_file.read_text())
        state["project_registration_change"] = {
            "reads_after_update": 0,
            "installPath": str(changed_cache),
        }
        state_file.write_text(json.dumps(state))

        code, rows = self.run_updater("--skip-marketplaces")
        self.assertEqual(code, 1)
        self.assertIn(("update", "example@market", "verified"), rows)
        self.assertIn(("registry", "example@market", "failed"), rows)
        self.assertIn(
            dict(inherited, version="1.5.0", installPath=str(changed_cache)),
            json.loads(state_file.read_text())["rows"],
        )
        self.assertTrue(changed_cache.is_dir())

    def test_skips_tools_without_a_configuration(self):
        code, rows = self.run_updater("--dry-run")
        self.assertEqual(code, 0)
        self.assertEqual(rows, [
            ("inventory", str(self.claude), "skipped"),
            ("inventory", str(self.codex), "skipped"),
        ])


if __name__ == "__main__":
    unittest.main()
