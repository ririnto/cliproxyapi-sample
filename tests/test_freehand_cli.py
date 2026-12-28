from contextlib import contextmanager
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile
from types import ModuleType
import unittest
from unittest.mock import patch


class FreeHandCliTest(unittest.TestCase):
    def test_forwards_arguments_and_exit_code_without_herdr(self):
        with tempfile.TemporaryDirectory() as directory:
            command = Path(directory, "freehand")
            command.write_text('#!/bin/sh\nprintf "%s\\n" "$@"\nexit 7\n', encoding="utf-8")
            command.chmod(0o700)
            result = subprocess.run(
                (Path(__file__).resolve().parents[1] / ".local/bin/freehand-cli", "--resume", "a b"),
                env={"HOME": directory, "PATH": os.pathsep.join([directory, str(Path(sys.executable).parent), os.defpath])},
                capture_output=True,
                text=True,
                timeout=10,
            )
            self.assertEqual(result.returncode, 7, result.stderr)
            self.assertEqual(result.stdout.splitlines(), ["--resume", "a b"])


    def test_herdr_session_holds_installation_lock(self):
        main = runpy.run_path(str(Path(__file__).resolve().parents[1] / ".local/bin/freehand-cli"))["main"]
        freehand = ModuleType("freehand")
        cli = ModuleType("freehand.cli")
        updates = ModuleType("freehand.pip_updates")
        freehand.cli = cli
        events = []

        @contextmanager
        def using_installation():
            events.append("acquired")
            try:
                yield
            finally:
                events.append("released")

        def run_interactive():
            self.assertEqual(events, ["acquired", "reported"])
            return 7

        def interactive(original):
            events.append("reported")
            return original()

        updates.using_installation = using_installation
        cli.run_interactive = run_interactive
        cli.main = lambda: cli.run_interactive()
        with patch.dict(sys.modules, {"freehand": freehand, "freehand.cli": cli, "freehand.pip_updates": updates}), \
                patch.dict(os.environ, {"HERDR_ENV": "1", "HERDR_PANE_ID": "pane", "HERDR_SOCKET_PATH": "socket"}), \
                patch.dict(main.__globals__, {"which": lambda _: "/freehand", "foreground": lambda: True,
                                              "interactive": interactive}):
            self.assertEqual(main(), 7)
        self.assertEqual(events, ["acquired", "reported", "released"])
        self.assertIs(cli.run_interactive, run_interactive)


if __name__ == "__main__":
    unittest.main()
