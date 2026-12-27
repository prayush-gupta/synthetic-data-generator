# MVP progress

1. Complete — inspected empty workspace, established local environment, guidance and Pydantic schema.
2. Complete — independent generation, restricted expressions, dependency ordering, targets and data quality. First 20 core tests passed.
3. Complete — two editable templates, HTTP validation, preview and exports. Initial API and engine suite passed 32 tests.
4. Complete — local single-page editor and preview. Chrome exercised blank and template workflows, edits, reset, config import/export, regression, error reporting and both downloads.
5. Complete — 36 tests passed. Chrome checked 100,000 exported IDs and targets across CSV and JSON with a 12% requested rate and 11.96% observed. Median generation took 0.129 seconds and peak RSS was 158.2 MiB for the standard 8% benchmark. See README for methods and limits.

Future work could retain browser checks in CI and tune assumptions against approved business specifications. No external integration is required.

Display update — Summary statistics show up to two decimal places. Numeric inputs, row numbers, numeric parameter summaries and numeric result columns align right. Preview and export precision stay unchanged.
Right-aligned the Parameters heading, all parameter summaries and expanded field values. The edit icon stays on the right after each value.
Dataset Settings now shows Duplicate rows (%) immediately after Random seed, with the data quality explanation in a matching tooltip.

## GitHub preparation

Keep local environments, caches, environment files and generated exports out of version control. The bundled JSON templates remain tracked.

## GitHub Pages

- Added a static site in docs/ that shares the editor, JSON schema and templates with the Python app. Rebuild shared files with python build_pages.py.
- Added a browser worker for validated seeded generation, formula parsing, targets, quality settings, previews, summaries and CSV/JSON downloads. Browser random streams and identity pools differ from Python.
- Verified Chrome under a project subpath with only static files. Checked a 10,000-row credit dataset, summary and JSON export. Added automated checks for asset synchronization, both templates, repeatability, export order, regression, quality settings and invalid inputs.

## Interactive summary statistics

- Replaced the summary table with one card per variable in dataset order. Preserve the separate row preview.
- Both engines summarize numeric and date values with 49 frequency positions and up to seven observed order statistics. Draw smoothed curves and aligned min-to-max box plots locally. Use frequency bars for discrete labels and distinct/repeat counts for identifiers.
- Check count totals, observed values, reproducibility and browser interactions.

Published example workflow — Added offline-safe page metadata, a browser preview and a 400-row CSV with matching configuration. Verified repeat browser exports and 38 tests.
