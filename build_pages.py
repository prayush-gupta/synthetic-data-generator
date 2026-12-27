"""Bundle validated templates and schema for offline browser generation."""
import json
import keyword
from pathlib import Path

from generator import prepare
from schemas import Config

ROOT = Path(__file__).parent


def bundle():
    templates = {}
    for path in sorted((ROOT / "templates").glob("*.json")):
        data = json.loads(path.read_text())
        prepare(data)
        templates[path.stem] = data
    return dict(templates=templates, schema=Config.model_json_schema(), keywords=keyword.kwlist)


if __name__ == "__main__":
    (ROOT / "docs" / "config.json").write_text(json.dumps(bundle(), indent=2) + "\n")
    for name in ("app.js", "style.css", "index.html"):
        content = (ROOT / "static" / name).read_text()
        if name == "index.html":
            content = content.replace(
                '<script defer src="app.js">',
                '<script defer src="pages.js"></script>\n    <script defer src="app.js">',
            )
        (ROOT / "docs" / name).write_text(content)
