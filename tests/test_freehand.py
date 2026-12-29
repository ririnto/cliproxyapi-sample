import os
from pathlib import Path
import subprocess
import tempfile
import unittest


class FreeHandTest(unittest.TestCase):
    def test_runs_uv_with_the_same_arguments_in_terminal_and_herdr(self):
        launcher = Path(__file__).resolve().parents[1] / ".local/bin/freehand"
        with tempfile.TemporaryDirectory() as directory:
            uv = Path(directory, "uv")
            uv.write_text('#!/bin/sh\nprintf "%s\\n" "$@"\nexit 7\n', encoding="utf-8")
            uv.chmod(0o700)

            for environment in ({}, {"HERDR_ENV": "1"}):
                with self.subTest(environment=environment):
                    result = subprocess.run(
                        (launcher, "--resume", "a b"),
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
                            "freehand", "--resume", "a b",
                        ],
                    )
