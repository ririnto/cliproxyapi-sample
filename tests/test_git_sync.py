import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


GIT_SYNC = Path(__file__).resolve().parents[1] / ".local/bin/git-sync"


class GitSyncTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name).resolve()
        self.git_env = {
            **{
                name: value
                for name, value in os.environ.items()
                if not name.startswith("GIT_")
            },
            "GIT_CONFIG_GLOBAL": str(root / "gitconfig"),
            "GIT_CONFIG_NOSYSTEM": "1",
            "LC_ALL": "C",
        }
        self.scan = root / "scan"
        self.scan.mkdir()
        self.clone = self.scan / "clone"
        self.worktree = self.scan / "linked worktree"
        remote = root / "remote.git"
        source = root / "source"
        self.git(root, "init", "--bare", "--initial-branch=main", remote)
        self.git(root, "init", "--initial-branch=main", source)
        self.commit(source, "initial")
        self.git(source, "push", remote, "HEAD:refs/heads/main", "HEAD:refs/heads/topic")
        self.git(root, "clone", remote, self.clone)
        self.git(
            self.clone,
            "worktree",
            "add",
            "--track",
            "-b",
            "topic",
            self.worktree,
            "origin/topic",
        )
        self.updated = self.commit(source, "upstream")
        self.git(source, "push", remote, "HEAD:refs/heads/main", "HEAD:refs/heads/topic")

    def git(self, repo, *args):
        result = subprocess.run(
            ["git", "-C", repo, *args],
            env=self.git_env,
            capture_output=True,
            text=True,
            timeout=60,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout.strip()

    def commit(self, repo, text):
        (repo / "tracked.txt").write_text(text + "\n", encoding="utf-8")
        self.git(repo, "add", "tracked.txt")
        self.git(
            repo,
            "-c",
            "user.name=Git Sync Test",
            "-c",
            "user.email=test@example.com",
            "commit",
            "-m",
            text,
        )
        return self.git(repo, "rev-parse", "HEAD")

    def sync(self):
        return subprocess.run(
            [sys.executable, str(GIT_SYNC), self.scan, "--jobs", "4"],
            env=self.git_env,
            capture_output=True,
            text=True,
            timeout=60,
        )

    def test_updates_clone_and_linked_worktree(self):
        result = self.sync()

        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        for checkout in (self.clone, self.worktree):
            with self.subTest(checkout=checkout.name):
                self.assertIn(f"{checkout.name}: UPDATED", result.stdout)
                self.assertEqual(self.git(checkout, "rev-parse", "HEAD"), self.updated)

    def test_reports_failed_fast_forward_and_updates_clone(self):
        diverged = self.commit(self.worktree, "local")

        result = self.sync()

        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn(f"{self.worktree.name}: FAILED", result.stdout)
        self.assertIn("Not possible to fast-forward", result.stdout)
        self.assertIn("## FAILED REPOSITORIES", result.stdout)
        self.assertEqual(self.git(self.worktree, "rev-parse", "HEAD"), diverged)
        self.assertEqual(self.git(self.clone, "rev-parse", "HEAD"), self.updated)


if __name__ == "__main__":
    unittest.main()
