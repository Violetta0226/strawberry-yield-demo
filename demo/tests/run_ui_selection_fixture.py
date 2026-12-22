"""Isolated localhost-only browser interaction fixture; never a real adapter.

The fixture has its own source registration so UI checks require no file-picker
automation and cannot accidentally analyze enterprise data with test fields.
Run from the repository root: python -m demo.tests.run_ui_selection_fixture
"""

import sys

from demo import app


def main():
    source = app.ROOT / "demo/checks/round3/ui-selection-test.png"
    if not source.is_file():
        raise RuntimeError("Missing synthetic geometry test image")
    app.SAMPLE_PATHS.clear()
    app.SAMPLE_PATHS["ui-selection-test"] = (source, "ui-selection-test.png", "image")
    sys.argv = [sys.argv[0], "--port", "8766", "--adapter", "python:demo.tests.ui_selection_fixture:create_adapter"]
    app.main()


if __name__ == "__main__":
    main()
