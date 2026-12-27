import csv
import io
import json

import pytest
from fastapi.testclient import TestClient

from app import app
from generator import generate
from schemas import Config

client = TestClient(app)


@pytest.mark.parametrize("name", ["credit_risk", "generic"])
def test_api(name):
    assert client.get("/api/health").json()["status"] == "ok"
    assert name in client.get("/api/templates").json()
    c = client.get("/api/templates/" + name).json()
    assert client.post("/api/validate", json=c).is_success
    saved = json.loads(Config.model_validate(c).model_dump_json(exclude_unset=True))
    result = client.post("/api/preview", json=c).json()
    assert result == client.post("/api/preview", json=saved).json()
    assert len(result["preview"]) == 100
    rows = client.post("/api/generate?format=json", json=c).json()
    for field in result["summary"]:
        if "bins" in field:
            assert sum(field["bins"]) == len(rows) - field["missing"]
            if field["type"] != "date":
                assert set(field["points"]) <= {row[field["name"]] for row in rows}
    assert rows[:100] == result["preview"]
    csv_rows = list(
        csv.DictReader(io.StringIO(client.post("/api/generate", json=c).text))
    )
    assert len(csv_rows) == len(rows) == result["rows"]
    assert csv_rows[0][c["target"]["name"]] == str(rows[0][c["target"]["name"]])
    assert abs(result["actual_rate"] - result["requested_rate"]) < 1


@pytest.mark.parametrize(
    "change",
    [
        dict(rows=999999),
        dict(target={"name": "x", "event_rate": 0}),
        dict(target={"name": "x", "predictors": {"bad": {}}}),
        dict(variables=[dict(name="x", type="integer", **v) for v in [{}, {}]]),
    ]
    + [
        dict(variables=[dict(name="x", **v)])
        for v in [
            dict(type="integer", sd=0),
            dict(type="decimal", minimum=11, maximum=1),
            dict(type="date", missing=101),
            dict(type="categorical", weights=[0.5, 0.4]),
            dict(type="derived", expression="z"),
        ]
    ],
)
def test_invalid(change):
    c = client.get("/api/templates/generic").json()
    c.update(target=None)
    c.update(change)
    assert client.post("/api/validate", json=c).status_code == 422


def test_scale():
    c = client.get("/api/templates/credit_risk").json()
    df = generate(dict(c, rows=100000))
    assert df.shape == (100000, 20)
    assert df.Credit_Utilization.between(0, 1).all()
    assert (df.Employment_Tenure <= df.Age - 18).all()


def test_zero_and_nulls():
    c = dict(
        rows=10,
        variables=[
            dict(name="x", type="integer", minimum=0, maximum=0, missing=100),
            dict(name="y", type="derived", expression="1/x"),
        ],
    )
    response = client.post("/api/preview", json=c)
    assert response.status_code == 422 and "zero" in response.text
    c["variables"].pop()
    preview = client.post("/api/preview", json=c).json()
    assert preview["summary"][0]["missing_pct"] == 100
    assert preview["preview"][0]["x"] is None
