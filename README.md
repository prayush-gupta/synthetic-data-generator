# Synthetic Data Generator

[Generate a dataset](https://prayush-gupta.github.io/synthetic-data-generator/) · [Python setup](#install-and-start) · [HTTP API](#http-api) · [All projects](https://prayush-gupta.github.io/)

Create reproducible tabular test data with distributions, dependencies, targets and missing values. Use the browser for local CSV and JSON exports, or automate batches in Python.

![Variable designer showing the retail credit template](docs/preview.png)

## Try a credit portfolio

Choose **Retail Credit Risk**, enter **400** rows and seed **42**, then select **Generate Dataset**. Review the event rate and export CSV. The [saved configuration](docs/examples/credit-400.json) and [example CSV](docs/examples/credit-400.csv) reproduce this walkthrough with 32 synthetic defaults.

| Customer_ID | Monthly_Income | DTI | Default_Flag |
| --- | ---: | ---: | ---: |
| C0000001 | 9531.54 | 0.3115 | 1 |
| C0000002 | 2847.36 | 0.0826 | 0 |
| C0000003 | 5270.42 | 0.4818 | 0 |
| C0000004 | 4211.35 | 0.2162 | 0 |
| C0000005 | 8783.99 | 0.3816 | 0 |

DTI is a fraction of monthly income. A flag of 1 represents a generated default. These examples are illustrative. [Train and validate a baseline in Risk Modeler](https://github.com/prayush-gupta/Risk-Modeler/blob/main/docs/credit-walkthrough.md) or [inspect a separate saved demo](https://prayush-gupta.github.io/Risk-Modeler/).

| Browser | Python and HTTP |
| --- | --- |
| No installation. Generation and downloads stay in the browser. | Local environment for scripts, batches and API calls. |
| Web Worker with browser-specific seeded randomness and a compact identity pool. | Python random stream and Faker. Use the same version and engine for exact reproduction. |

## Install and start

Use Python 3.11 or newer. From this directory on macOS or Linux run

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python app.py
```

On Windows use `py -3 -m venv .venv` and `.venv\Scripts\Activate.ps1` in PowerShell, then the same pip and startup commands. Installation needs package access. Once installed, open [localhost](http://127.0.0.1:8000) offline. Use Ctrl+C to stop the server. Keep this unauthenticated, single-user app on loopback.

## First dataset

1. Choose Retail Credit Risk, Generic Machine Learning or Blank dataset. Switching templates replaces edits. Reset restores the last loaded template or imported file.
2. Choose a dataset name, record count and seed. Dataset names allow ASCII letters, digits, underscores, spaces and hyphens, beginning with a letter, digit or underscore.
3. Add variables, type unique names and choose types. Click the parameter text or sliders to expand settings. Arrows move rows. The copy button duplicates a definition. Type or distribution changes reset associated parameters. Use identifier-style names with up to 63 ASCII letters, digits and underscores, beginning with a letter or underscore. Avoid Python keywords.
4. For related values choose Derived. For example, use `Income * 5` with noise SD 500 for a loan amount. Use `Balance / Limit` for utilization with strictly positive limits. Add missing percentages in the table, outliers under parameters and duplicate percentages beside Random seed in Dataset Settings.
5. Enable a target if needed. Set its type, rate or regression settings, then choose predictor directions and strengths. None removes an effect. Disabling the target clears its settings.
6. Generate Dataset shows up to 100 rows and summary statistics across the full dataset. Check the actual rate, missingness and category counts. CSV uses blank missing cells and JSON uses null. Downloading regenerates from the exact preview configuration. Edits invalidate the preview.
7. Save config downloads validated JSON. Import config loads it for further editing. The templates directory holds editable examples. Restart after adding a new JSON template. Keep the software environment and variable order fixed for reproducibility. Record installed versions with `python -m pip freeze` when sharing experiments.

## Python

```python
import json
from pathlib import Path
from generator import generate

config = json.loads(Path("templates/credit_risk.json").read_text())
config["rows"] = 100_000
df = generate(config)
df.to_csv("dataset.csv", index=False)
print(df.Default_Flag.mean())
```

The engine accepts a dictionary or schemas.Config. It returns a pandas DataFrame. Dates are ISO strings. A minimal configuration is

```json
{
  "variables": [
    {"name":"x","type":"decimal","distribution":"normal","mean":20,"sd":4},
    {"name":"y","type":"derived","expression":"100 - 2*x","noise":3}
  ],
  "target":{"name":"outcome","type":"binary","event_rate":15,
            "predictors":{"x":{"direction":"positive","strength":"high"}}}
}
```

## HTTP API

All POST bodies are the full configuration as application/json. Invalid configuration returns HTTP 422 with detail. The machine-readable schema is at /openapi.json.

| Method | Path | Result |
|---|---|---|
| GET | /api/health | Server status |
| GET | /api/templates | Template keys and display names |
| GET | /api/templates/credit_risk or /api/templates/generic | Configuration JSON |
| POST | /api/validate | Schema, formula syntax and dependency checks |
| POST | /api/preview | Counts, summary, first 100 rows and binary rates in percent |
| POST | /api/generate?format=csv | Full CSV attachment (default) |
| POST | /api/generate?format=json | Full JSON array attachment |

```sh
curl -f -H 'Content-Type: application/json' --data-binary @templates/generic.json \
  'http://127.0.0.1:8000/api/generate?format=csv' -o generic.csv
```

## Statistical methods

NumPy and US English Faker use local streams seeded from seed (default 42). Dependency order is computed topologically, then columns are returned in designer order followed by the optional target. Cycles and unknown references fail validation.

- Uniform defaults to 0 through 100. Integer endpoints are inclusive. Normal uses mean and sd. Lognormal uses the underlying normal's mean and sd on the natural log scale. Exponential uses scale, Poisson uses rate and binomial uses trials and probability. Numeric samples are clipped to configured bounds then rounded to precision or the nearest integer. Clipping can create concentrations at bounds.
- Categorical weights are probabilities totaling 1 in label order. Boolean probability controls the true fraction. Dates are uniform over inclusive days. IDs start at 1 with a prefix and minimum zero-padded width. Faker generates names, emails, cities, phone numbers and companies. Identity values can repeat and coincidental real-world matches are possible.
- Formulas accept numerical constants, numeric and boolean columns, parentheses, +, -, *, /, single comparisons, min(a,b), max(a,b), abs(x), round(x), log(x), exp(x) and where(condition,a,b). Compare categorical labels with equality or inequality, for example `where(Segment == 'North', 2*x, x)`. The engine interprets an allowlist of syntax nodes. Both conditional branches are evaluated eagerly. For a nonnegative denominator use `x / max(y, 0.01)` if a floor makes sense. Data-dependent errors such as zero divisors are checked during generation. Independent Gaussian noise is added before clipping and rounding. Coefficients and noise control association, without guaranteeing a particular correlation.
- Numeric and boolean predictors are centered and divided by their population standard deviation. Constant predictors contribute zero. None, low, medium and high weights are 0, 0.25, 0.55 and 1, with signs set by direction. Overall low, medium and high multiply the sum by 0.5, 1 or 1.6. Correlated predictors can reinforce or cancel effects.
- Binary targets use the logistic function of score plus intercept. SciPy's Brent solver finds the intercept making the mean probability equal to event_rate divided by 100. Each outcome is a seeded Bernoulli draw. With no influences this gives a constant probability. Sampling and duplication can move the actual rate away from the requested rate, especially in small datasets.
- Regression adds intercept and independent normal noise with configured standard deviation to the scaled score. Zero noise permits deterministic regression.
- Clean predictors and target are generated first. Each numeric variable independently receives optional random shifts of plus or minus six standard deviations (unit scale for constants), then bounds and rounding apply again. Selected outliers can be masked by clipping. Independent missing masks apply per variable. Finally whole rows are replaced with copies drawn from retained rows, preserving total count. Duplicate count is rounded to the nearest row with at least one original retained. Missing and outlier settings are sampling probabilities. Downstream columns and targets are never recomputed after corruption, so formulas can intentionally cease to hold.

The credit template uses monthly monetary amounts, annual percentage interest, amortizing installments and DTI and utilization as fractions. Bureau score responds to delinquency, enquiries and tenure. These are illustrative assumptions for testing. They have no empirical calibration to a lending portfolio. The generic template includes unrelated segment and noise fields.

## Testing and capacity

Run `python -m pytest -q`. Tests include a 100,000-row generation, parser rejection, distributions, targets, dependencies, quality settings and API round trips.

On macOS arm64 with Python 3.14.2, NumPy 2.5.5, pandas 3.1.2 and SciPy 1.18.1, three successive calls to generate with the credit template, 100,000 rows, 20 output columns and seed 42 took 0.213, 0.095 and 0.129 seconds. Median was 0.129 seconds. Peak process RSS was 158.2 MiB including imports, measured with resource.getrusage. The frame used 29.6 MiB according to memory_usage(deep=True). Actual default rate was 8.061%. Timing used perf_counter around generate only, deleting each frame between calls. Preview summaries, serialization, network transfer and browser rendering are excluded.

Limits are 200,000 rows, 100 input variables and 5 million output cells. Generation and export are in memory. Long strings and concurrent requests increase memory use. Faker fields run per record and can take considerably longer. JSON uses pandas floating-point serialization with up to 15 decimal places. Exact output across package versions is not guaranteed. Use trusted configurations and import CSV text columns as text when opening in spreadsheet software.

## Maintaining GitHub Pages

The ready-to-publish site lives in `docs/`. In the repository, open **Settings → Pages**, choose **Deploy from a branch**, select **main** and **/docs**, and save. Use the site URL shown in Pages after deployment. No build workflow or backend is needed. Only include public example data in the bundled templates.

The browser runs generation in a local Web Worker. Configuration imports, generated rows and downloads stay in the browser. The browser has its own seeded random stream and a smaller built-in pool of synthetic identities. Use the same engine and version when reproducing a dataset. Browser formulas support the documented arithmetic and function subset with a 120-token limit. Very large Poisson rates or binomial trial counts may require the Python version.

For an offline preview from the repository root, run `python3 -m http.server 8080 --bind 127.0.0.1 --directory docs` and open [the static app](http://127.0.0.1:8080/). Opening the HTML file directly can block workers and local fetches.

After editing `static/`, `templates/` or `schemas.py`, use the installed Python environment to run `python build_pages.py` and commit the regenerated files in `docs/`. Edit the browser engine and adapter directly in `docs/engine.js` and `docs/pages.js`. Run `python -m pytest` before publishing. The browser engine tests also run when Node.js 18+ is installed.
