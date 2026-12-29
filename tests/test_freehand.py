from contextlib import contextmanager, redirect_stderr
from io import StringIO
import json
import os
from pathlib import Path
import runpy
from socketserver import StreamRequestHandler, UnixStreamServer
import subprocess
import sys
import tempfile
from threading import Thread
from types import ModuleType, SimpleNamespace
import unittest
from unittest.mock import patch


LAUNCHER = Path(__file__).resolve().parents[1] / ".local/bin/freehand"
ADAPTER = LAUNCHER.with_name("freehand-herdr.py")


class FreeHandTest(unittest.TestCase):
    def test_launches_the_adapter_only_with_complete_herdr_environment(self):
        herdr = {"HERDR_ENV": "1", "HERDR_PANE_ID": "pane", "HERDR_SOCKET_PATH": "/tmp/herdr.sock"}
        with tempfile.TemporaryDirectory() as directory:
            uv = Path(directory, "uv")
            uv.write_text('#!/bin/sh\nprintf "%s\\n" "$@"\nexit 7\n', encoding="utf-8")
            uv.chmod(0o700)

            for environment, command in (
                ({}, ["freehand"]),
                ({"HERDR_ENV": "1"}, ["freehand"]),
                ({"HERDR_ENV": "1", "HERDR_PANE_ID": "pane"}, ["freehand"]),
                ({"HERDR_ENV": "1", "HERDR_SOCKET_PATH": "/tmp/herdr.sock"}, ["freehand"]),
                ({**herdr, "HERDR_ENV": "0"}, ["freehand"]),
                (herdr, ["python", "-I", str(ADAPTER)]),
            ):
                with self.subTest(environment=environment):
                    result = subprocess.run(
                        (LAUNCHER, "--resume", "a b"),
                        env={"PATH": os.pathsep.join([directory, os.defpath]), **environment},
                        capture_output=True,
                        text=True,
                        timeout=10,
                    )
                    self.assertEqual(result.returncode, 7, result.stderr)
                    self.assertEqual(
                        result.stdout.splitlines(),
                        [
                            "run", "--no-project", "--system-certs",
                            "--upgrade-package", "freehand-ai",
                            "--with", "freehand-ai", "--with", "pip-system-certs",
                            *command, "--resume", "a b",
                        ],
                    )

    def test_noninteractive_adapter_executes_freehand_with_original_arguments(self):
        main = runpy.run_path(str(ADAPTER))["main"]
        with patch.object(sys, "stdin", SimpleNamespace(isatty=lambda: False)), \
                patch.object(sys, "argv", [str(ADAPTER), "--resume", "a b"]), \
                patch.object(os, "execv", side_effect=SystemExit(7)) as execute:
            with self.assertRaises(SystemExit) as exited:
                main()
        self.assertEqual(exited.exception.code, 7)
        execute.assert_called_once_with(
            Path(sys.executable).with_name("freehand"), ["freehand", "--resume", "a b"]
        )

    def test_missing_ui_hooks_leave_freehand_running(self):
        interactive = runpy.run_path(str(ADAPTER))["interactive"]
        with patch.dict(sys.modules, {"freehand": ModuleType("freehand")}), redirect_stderr(StringIO()):
            self.assertEqual(interactive(lambda: 7), 7)

    def test_foreground_adapter_reports_states_metadata_and_release(self):
        main = runpy.run_path(str(ADAPTER))["main"]
        messages = []
        installation = []

        class HerdrHandler(StreamRequestHandler):
            def handle(self):
                messages.append(json.loads(self.rfile.readline()))
                self.wfile.write(b'{"result":{}}\n')

        class InputArea:
            def read(self):
                return None

        class Interactive:
            def open(self):
                self.dir = "/sessions/a b"

            def send(self):
                tui.select()
                return 7

        @contextmanager
        def using_installation():
            installation.append("acquired")
            try:
                yield
            finally:
                installation.append("released")

        def run_interactive():
            self.assertEqual(installation, ["acquired"])
            self.assertEqual(sys.argv[1:], ["--resume", "a b"])
            app = Interactive()
            app.open()
            InputArea().read()
            return app.send()

        def unused_hook():
            return None

        freehand = ModuleType("freehand")
        tui = SimpleNamespace(InputArea=InputArea, wait=unused_hook, select=unused_hook, ask=unused_hook)
        freehand.tui = tui
        freehand.ui = SimpleNamespace(Interactive=Interactive)
        freehand.cli = SimpleNamespace(
            main=lambda: freehand.cli.run_interactive(), run_interactive=run_interactive
        )
        updates = ModuleType("freehand.pip_updates")
        updates.using_installation = using_installation
        with tempfile.TemporaryDirectory() as directory:
            socket_path = str(Path(directory, "herdr.sock"))
            with UnixStreamServer(socket_path, HerdrHandler) as server:
                worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
                worker.start()
                try:
                    with patch.dict(sys.modules, {"freehand": freehand, "freehand.pip_updates": updates}), \
                            patch.dict(os.environ, {"HERDR_PANE_ID": "pane", "HERDR_SOCKET_PATH": socket_path}), \
                            patch.dict(main.__globals__, {"foreground": lambda: True}), \
                            patch.object(sys, "argv", [str(ADAPTER), "--resume", "a b"]):
                        self.assertEqual(main(), 7)
                finally:
                    server.shutdown()
                    worker.join()

        self.assertEqual(installation, ["acquired", "released"])
        self.assertIs(freehand.cli.run_interactive, run_interactive)
        reports = [item["params"] for item in messages if item["method"] == "pane.report_agent"]
        self.assertEqual(
            [report["state"] for report in reports], ["idle", "unknown", "working", "blocked", "working", "unknown"]
        )
        self.assertTrue(all(report["source"] == report["agent"] == "freehand" for report in reports))
        self.assertEqual(reports[0]["agent_session_id"], "a b")
        self.assertEqual(reports[0]["agent_session_path"], "/sessions/a b")
        self.assertEqual(reports[0]["resume_argv"], ["freehand", "--resume", "a b"])
        metadata, = [item["params"] for item in messages if item["method"] == "pane.report_metadata"]
        self.assertEqual(metadata["source"], "freehand:display")
        self.assertEqual(metadata["applies_to_source"], "freehand")
        self.assertEqual(messages[-1]["method"], "pane.release_agent")
        self.assertEqual(messages[-1]["params"]["source"], "freehand")
        self.assertGreater(messages[-1]["params"]["seq"], reports[-1]["seq"])
