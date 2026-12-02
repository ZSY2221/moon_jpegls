import subprocess
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import make_overnight_review as review


class ReviewLinksTest(unittest.TestCase):
    def test_relocates_summary_and_pins_omitted_files(self):
        included = "reports/run/with spaces.json"
        baseline = "reports/run/baseline.json"
        earlier = "docs/old.md"
        source = {"reports/run": ("tree", "directory"), baseline: ("blob", "baseline")}
        base = {earlier: ("blob", "history"), baseline: ("blob", "old baseline")}
        summary = b"""[Timings](<with spaces.json#pair2>)
[Baseline][original]
[original]: baseline.json?plain=1#L2
[Archived history](../../docs/old.md#notice)
[Directory](./)
[External](https://example.com/help)
[Anchor](#overview)

```md
[literal](no-file.json)
```
"""
        new = review.root_summary(summary, "reports/run/README.md", {included},
                                  source, base, [("s" * 40, source), ("b" * 40, base)]).decode()
        self.assertIn("[Timings](<reports/run/with%20spaces.json#pair2>)", new)
        self.assertIn(f"[original]: {review.PUBLIC_REPO}/blob/{'s' * 40}/{baseline}?plain=1#L2", new)
        self.assertIn(f"[Archived history]({review.PUBLIC_REPO}/blob/{'b' * 40}/{earlier}#notice)", new)
        self.assertIn("[Directory](reports/run)", new)
        self.assertIn("[External](https://example.com/help)", new)
        self.assertIn("[Anchor](#overview)", new)
        self.assertIn("[literal](no-file.json)", new)

    def test_requires_an_included_or_published_target(self):
        target = "reports/run/private.json"
        with self.assertRaisesRegex(ValueError, f"--include {target}"):
            review.root_summary(b"[Unpublished](private.json)", "reports/run/README.md", {},
                                {target: ("blob", "unpublished")}, {}, [])
        with self.assertRaisesRegex(ValueError, "leaves the repository"):
            review.member_target("ROUND_SUMMARY.md", "%2e%2e/private.json")
        with self.assertRaisesRegex(ValueError, "Absolute Markdown link"):
            review.member_target("ROUND_SUMMARY.md", "%2fprivate.json")


class ReviewPatchTest(unittest.TestCase):
    def test_binary_patch_recreates_tree_without_changing_real_index(self):
        with TemporaryDirectory() as project_name, TemporaryDirectory() as scratch_name:
            project, scratch = Path(project_name), Path(scratch_name)

            def git(*arguments):
                return subprocess.check_output(["git", "-c", "user.name=Probe", "-c", "user.email=probe@invalid",
                                                *arguments], cwd=project)

            git("init", "--quiet")
            record = project / "fixture.bin"
            record.write_bytes(b"old\0")
            git("add", "fixture.bin")
            git("commit", "--quiet", "-m", "base")
            base = git("rev-parse", "HEAD").decode().strip()
            record.write_bytes(b"new\0binary")
            git("add", "fixture.bin")
            git("commit", "--quiet", "-m", "source")
            source = git("rev-parse", "HEAD").decode().strip()
            tree = git("rev-parse", "HEAD^{tree}").decode().strip()
            wire = git("diff", "--binary", "--full-index", base, source, "--")
            self.assertIn(b"GIT binary patch", wire)
            (scratch / "STAGE.patch").write_bytes(wire)
            index = project / ".git/index"
            before = sha256(index.read_bytes()).hexdigest()
            with patch.object(review, "ROOT", project):
                review.verify_patch(scratch, base, tree)
                with self.assertRaisesRegex(ValueError, "Patch reproduced Git tree"):
                    review.verify_patch(scratch, base, "0" * 40)
            self.assertEqual(sha256(index.read_bytes()).hexdigest(), before)
            self.assertEqual(git("rev-parse", "HEAD").decode().strip(), source)
            self.assertEqual(record.read_bytes(), b"new\0binary")


if __name__ == "__main__":
    unittest.main()
