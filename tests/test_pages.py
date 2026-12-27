import json
import shutil
import subprocess

import pytest

from build_pages import ROOT, bundle


def test_browser_assets():
    docs = ROOT / "docs"
    assert json.loads((docs / "config.json").read_text()) == bundle()
    for name in ("app.js", "style.css", "index.html"):
        source = (ROOT / "static" / name).read_text()
        published = (docs / name).read_text()
        assert published.replace('<script defer src="pages.js"></script>\n    ', "") == source
    assert (docs / ".nojekyll").exists()


@pytest.mark.skipif(not shutil.which("node"), reason="Node.js is optional")
def test_browser_generation():
    subprocess.run(["node", "--test", "tests/pages.test.cjs"], cwd=ROOT, check=True)
