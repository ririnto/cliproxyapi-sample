import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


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


if __name__ == "__main__":
    unittest.main()
