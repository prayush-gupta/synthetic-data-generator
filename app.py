import json
from pathlib import Path
from typing import Literal

import numpy as np
import pandas as pd
import uvicorn
from fastapi import FastAPI, HTTPException, Response
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from generator import generate, prepare
from schemas import Config

ROOT = Path(__file__).parent
TEMPLATES = {p.stem: p for p in (ROOT / "templates").glob("*.json")}
app = FastAPI(docs_url=None, redoc_url=None)


@app.exception_handler(ValueError)
@app.exception_handler(ArithmeticError)
async def invalid(request, exc):
    return JSONResponse({"detail": str(exc)}, status_code=422)


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/api/templates")
def templates():
    return {
        key: json.loads(path.read_text())["name"] for key, path in TEMPLATES.items()
    }


@app.get("/api/templates/{name}")
def template(name: str):
    if name not in TEMPLATES:
        raise HTTPException(404, "Unknown template")
    return json.loads(TEMPLATES[name].read_text())


@app.post("/api/validate")
def validate(config: Config):
    prepare(config)
    return {"valid": True}


def records(df):
    return df.to_json(orient="records", double_precision=15)


@app.post("/api/preview")
def preview(config: Config):
    df = generate(config)
    kinds = {v.name: v.type for v in config.variables}
    binary = config.target and config.target.type == "binary"
    summary = []
    for name, s in df.items():
        kind = kinds.get(name, "binary" if binary else "regression")
        entry = dict(
            name=name,
            type=kind,
            missing=int(s.isna().sum()),
            missing_pct=float(s.isna().mean() * 100),
        )
        if kind in ("id", "identity"):
            entry["distinct"] = int(s.nunique())
        if kind == "date":
            s = (s.dropna().to_numpy(dtype="datetime64[D]").astype(float))
            s = pd.Series(s)
        if (
            kind in ("integer", "decimal", "derived", "binary", "regression", "date")
            and s.count()
        ):
            entry.update(
                {
                    key: float(value)
                    for key, value in s.describe().items()
                    if pd.notna(value)
                }
            )
            values = s.dropna().to_numpy(dtype=float)
            low, high = entry["min"], entry["max"]
            if high == low:
                entry["bins"] = [len(values)]
            else:
                positions = (values - low) / (high - low)
                entry["bins"] = np.bincount(
                    np.floor(48 * positions + 0.5).astype(int), minlength=49
                ).tolist()
            entry["points"] = np.unique(np.quantile(
                values, [0, .05, .2, .5, .8, .95, 1], method="lower"
            )).tolist()
        if kind in ("categorical", "boolean", "binary"):
            entry["frequencies"] = {str(k): int(v) for k, v in s.value_counts().items()}
        summary.append(entry)
    result = dict(
        rows=len(df),
        columns=len(df.columns),
        summary=summary,
        preview=json.loads(records(df.head(100))),
    )
    if binary:
        result.update(
            requested_rate=config.target.event_rate,
            actual_rate=float(df[config.target.name].mean() * 100),
        )
    return result


@app.post("/api/generate")
def export(config: Config, format: Literal["csv", "json"] = "csv"):
    df = generate(config)
    content = df.to_csv(index=False) if format == "csv" else records(df)
    return Response(
        content,
        media_type="text/csv" if format == "csv" else "application/json",
        headers={
            "Content-Disposition": f'attachment; filename="{config.name}.{format}"'
        },
    )


app.mount("/", StaticFiles(directory=ROOT / "static", html=True))

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000)
