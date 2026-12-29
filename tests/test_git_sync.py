import os
from pathlib import Path
import subprocess
import tempfile
import unittest


class GitSyncTest(unittest.TestCase):
    def setUp(self):
        self.env = {
            **os.environ,
            "GIT_CONFIG_GLOBAL": os.devnull,
            "GIT_CONFIG_NOSYSTEM": "1",
            "GIT_AUTHOR_NAME": "Git sync test",
            "GIT_AUTHOR_EMAIL": "git-sync@example.invalid",
            "GIT_COMMITTER_NAME": "Git sync test",
            "GIT_COMMITTER_EMAIL": "git-sync@example.invalid",
            "LC_ALL": "C",
        }
        directory = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.root = directory / "checkouts"
        self.root.mkdir()
        self.remote = directory / "origin.git"
        self.seed = directory / "seed"
        self.clone = self.root / "clone"
        self.git(directory, "init", "--bare", "--initial-branch=main", self.remote)
        self.git(directory, "init", "--initial-branch=main", self.seed)
        self.commit(self.seed, "local.txt", "initial local content\n")
        self.git(self.seed, "remote", "add", "origin", self.remote.as_uri())
        self.git(self.seed, "push", "origin", "main")
        self.git(self.root, "clone", self.remote.as_uri(), self.clone)

    def git(self, directory, *args):
        return subprocess.run(
            ("git", "-C", directory, *args),
            env=self.env,
            capture_output=True,
            text=True,
            check=True,
        ).stdout.strip()

    def commit(self, directory, name, contents):
        (directory / name).write_text(contents, encoding="utf-8")
        self.git(directory, "add", "--", name)
        self.git(directory, "commit", "-m", name)
        return self.git(directory, "rev-parse", "HEAD")

    def advance_origin(self):
        tip = self.commit(self.seed, "upstream.txt", "new upstream content\n")
        self.git(self.seed, "push", "origin", "main")
        return tip

    def linked_worktree(self):
        linked = self.root / "linked worktree"
        self.git(self.clone, "worktree", "add", "--track", "-b", "linked", linked, "origin/main")
        return linked

    def sync(self, expected_status=0, *, env=None):
        settings = self.git(self.clone, "config", "--local", "--null", "--list")
        result = subprocess.run(
            (Path(__file__).resolve().parents[1] / ".local/bin/git-sync", self.root, "--jobs", "2"),
            env={**self.env, **(env or {})},
            capture_output=True,
            text=True,
            check=False,
            timeout=60,
        )
        self.assertEqual(result.returncode, expected_status, result.stdout + result.stderr)
        self.assertEqual(self.git(self.clone, "config", "--local", "--null", "--list"), settings)
        return result.stdout

    def assert_tip(self, directory, ref, expected):
        self.assertEqual(self.git(directory, "rev-parse", "--verify", ref), expected)

    def test_ignores_inherited_repository_environment(self):
        outside = self.root.parent / "outside"
        self.git(self.root, "clone", self.remote.as_uri(), outside)
        before = self.git(outside, "rev-parse", "HEAD")
        tip = self.advance_origin()

        self.sync(env={"GIT_DIR": str(outside / ".git"), "GIT_WORK_TREE": str(outside)})

        self.assert_tip(self.clone, "HEAD", tip)
        self.assert_tip(self.clone, "@{upstream}", tip)
        self.assert_tip(outside, "HEAD", before)
        self.assert_tip(outside, "@{upstream}", before)
        self.assertFalse((outside / "upstream.txt").exists())

    def test_updates_clone_and_linked_worktree(self):
        linked = self.linked_worktree()
        tip = self.advance_origin()

        self.sync()

        for checkout in (self.clone, linked):
            with self.subTest(checkout=checkout.name):
                self.assert_tip(checkout, "HEAD", tip)
                self.assert_tip(checkout, "@{upstream}", tip)
                self.assertEqual((checkout / "upstream.txt").read_text(), "new upstream content\n")

    def test_refuses_divergent_worktree_and_updates_other_clone(self):
        linked = self.linked_worktree()
        original = self.git(linked, "rev-parse", "HEAD")
        local_tip = self.commit(linked, "local.txt", "divergent local content\n")
        self.git(linked, "update-ref", "ORIG_HEAD", original)
        other = self.root / "other"
        self.git(self.root, "clone", self.remote.as_uri(), other)
        remote_tip = self.advance_origin()

        failures = self.sync(expected_status=1)
        self.assertIn(f"./{linked.name}", failures.splitlines())

        self.assert_tip(linked, "HEAD", local_tip)
        self.assert_tip(linked, "ORIG_HEAD", original)
        self.assertEqual((linked / "local.txt").read_text(), "divergent local content\n")
        self.assert_tip(other, "HEAD", remote_tip)

    def test_follows_non_origin_upstream_with_custom_refspec(self):
        vendor = self.remote.with_name("vendor.git")
        self.git(self.root, "init", "--bare", "--initial-branch=release", vendor)
        self.git(self.seed, "remote", "add", "vendor", vendor.as_uri())
        self.git(self.seed, "push", "vendor", "main:refs/heads/release")
        self.git(self.clone, "remote", "add", "vendor", vendor.as_uri())
        self.git(self.clone, "config", "remote.vendor.fetch", "+refs/heads/release:refs/remotes/vendor/promoted")
        self.git(self.clone, "fetch", "vendor")
        self.git(self.clone, "branch", "--set-upstream-to=vendor/promoted")
        origin_tip = self.advance_origin()
        self.git(self.seed, "switch", "-c", "release", "HEAD^")
        vendor_tip = self.commit(self.seed, "vendor.txt", "vendor release\n")
        self.git(self.seed, "push", "vendor", "release")

        self.sync()

        self.assert_tip(self.clone, "HEAD", vendor_tip)
        self.assert_tip(self.clone, "@{upstream}", vendor_tip)
        self.assert_tip(self.clone, "origin/main", origin_tip)

    def test_fetches_skipped_upstream_despite_stale_fetch_head(self):
        self.git(self.clone, "fetch", "origin")
        self.git(self.clone, "config", "remote.origin.skipFetchAll", "true")
        tip = self.advance_origin()

        self.sync()

        self.assert_tip(self.clone, "HEAD", tip)
        self.assert_tip(self.clone, "@{upstream}", tip)

    def test_reports_other_remote_fetch_failure_and_updates_upstream(self):
        self.git(self.clone, "remote", "add", "unavailable", (self.root / "missing.git").as_uri())
        tip = self.advance_origin()

        output = self.sync(expected_status=1)

        self.assertIn("fetch failed", output)
        self.assert_tip(self.clone, "HEAD", tip)
        self.assert_tip(self.clone, "@{upstream}", tip)

    def test_skips_detached_head(self):
        before = self.git(self.clone, "rev-parse", "HEAD")
        self.git(self.clone, "checkout", "--detach")
        self.advance_origin()

        output = self.sync()

        self.assertIn("SKIPPED (detached HEAD)", output)
        self.assert_tip(self.clone, "HEAD", before)

    def test_refuses_missing_upstream(self):
        before = self.git(self.clone, "rev-parse", "HEAD")
        self.git(self.clone, "branch", "--unset-upstream")
        tip = self.advance_origin()

        self.sync(expected_status=1)

        self.assert_tip(self.clone, "HEAD", before)
        self.assert_tip(self.clone, "origin/main", tip)

    def test_preserves_pull_rebase_dirty_checkout_refusal(self):
        before = self.git(self.clone, "rev-parse", "HEAD")
        self.git(self.clone, "config", "pull.rebase", "true")
        local_file = self.clone / "local.txt"
        local_file.write_text("unsaved local content\n", encoding="utf-8")
        tip = self.advance_origin()

        self.sync(expected_status=1)

        self.assert_tip(self.clone, "HEAD", before)
        self.assert_tip(self.clone, "origin/main", tip)
        self.assertEqual(local_file.read_text(), "unsaved local content\n")

    def test_skips_repository_without_origin_and_keeps_punctuation_in_its_name(self):
        local = self.root / "local; files"
        self.git(self.root, "clone", "--origin", "vendor", self.remote.as_uri(), local)
        before = self.git(local, "rev-parse", "HEAD")
        tip = self.advance_origin()

        output = self.sync()

        self.assertIn(f"./{local.name}", output)
        self.assert_tip(local, "HEAD", before)
        self.assert_tip(local, "@{upstream}", before)
        self.assert_tip(self.clone, "HEAD", tip)

    def test_leaves_current_checkout_in_place(self):
        tip = self.git(self.clone, "rev-parse", "HEAD")
        reflog = self.git(self.clone, "reflog", "show", "--format=%H", "HEAD")

        self.sync()

        self.assert_tip(self.clone, "HEAD", tip)
        self.assertEqual(self.git(self.clone, "reflog", "show", "--format=%H", "HEAD"), reflog)


if __name__ == "__main__":
    unittest.main()
