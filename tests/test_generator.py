import pandas as pd
import pytest

from generator import generate, prepare


def config(**kwargs):
    return dict(rows=20000, variables=[dict(name="x", type="decimal", **kwargs)])


@pytest.mark.parametrize(
    "dist,mean",
    [
        ("normal", 0),
        ("uniform", 50),
        ("poisson", 3),
        ("exponential", 1),
        ("binomial", 5),
        ("lognormal", 1.65),
    ],
)
def test_sampling(dist, mean):
    x = generate(config(distribution=dist)).x
    assert abs(x.mean() - mean) < max(0.06, mean * 0.015)
    assert x.equals(x.round(2))


def test_bounds():
    x = generate(config(distribution="normal", minimum=-0.5, maximum=0.7)).x
    assert (x.min(), x.max()) == (-0.5, 0.7)


def test_dependencies():
    c = config()
    c["variables"].insert(
        0, dict(name="y", type="derived", expression="where(x>50, x*2, 0)")
    )
    df = generate(c)
    assert list(df) == ["y", "x"]
    assert df.y.equals((df.x * 2).where(df.x > 50, 0))
    c["variables"][1].update(type="derived", expression="y")
    with pytest.raises(ValueError, match="Circular"):
        prepare(c)


@pytest.mark.parametrize(
    "expr",
    [
        "x/0",
        "x/(x-x)",
        "other",
        "x.__class__",
        'open("test")',
        '__import__("os")',
        "[x for x in x]",
        "x**999",
        "(lambda:1)()",
        "x[0]",
    ],
)
def test_invalid(expr):
    c = config()
    c["variables"].append(dict(type="derived", name="y", expression=expr))
    with pytest.raises(ValueError):
        generate(c)


def test_target():
    c = config()
    c["target"] = dict(
        name="y", predictors={"x": dict(direction="negative", strength="high")}
    )
    df = generate(c)
    assert abs(df.y.mean() - 0.08) < 0.008
    assert df.x.corr(df.y) < -0.16
    c["target"].update(type="regression", noise=0.1)
    assert generate(c).corr().iloc[0, 1] < -0.95


def test_quality():
    c = config(missing=10)
    c["variables"] += [
        dict(name="z", type="categorical", weights=[0.2, 0.8]),
        dict(name="i", type="id"),
        dict(name="city", type="identity", provider="city"),
    ]
    c["duplicates"] = 5
    df = generate(c)
    pd.testing.assert_frame_equal(df, generate(c))
    assert abs(df.x.isna().mean() - 0.1) < 0.01
    assert abs((df.z == "A").mean() - 0.2) < 0.015
    assert df.duplicated().sum() == 1000


def test_outliers_do_not_change_target_or_dependencies():
    c = config(distribution="normal")
    c["variables"].append(dict(name="copy", type="derived", expression="x"))
    c["target"] = dict(name="y", predictors={"x": {}})
    clean = generate(c)
    c["variables"][0]["outliers"] = 10
    altered = generate(c)
    assert clean.y.equals(altered.y) and clean["copy"].equals(altered["copy"])
    assert 0.09 < (clean.x != altered.x).mean() < 0.11


def test_influence():
    c = config()
    c["target"] = dict(name="y", event_rate=30, predictors={"x": dict(strength="low")})
    low = generate(c).corr().iloc[0, 1]
    c["target"]["predictors"]["x"]["strength"] = "high"
    high = generate(c).corr().iloc[0, 1]
    assert 0.05 < low < high < 0.8


def test_boolean_dates_id_and_noisy_rule():
    c = dict(
        rows=400,
        variables=[
            dict(type="boolean", name="flag", probability=1),
            dict(type="date", name="day", start="2024-02-29", end="2024-02-29"),
            dict(type="id", name="id", prefix="A", width=4),
            dict(type="categorical", name="segment", weights=[1, 0]),
            dict(
                type="derived",
                name="z",
                expression="where(segment == 'A', flag+10, 0)",
                noise=0.5,
            ),
        ],
    )
    df = generate(c)
    assert df.flag.all() and df.day.eq("2024-02-29").all()
    assert df.id.iloc[0] == "A0001"
    assert abs(df.z.mean() - 11) < 0.1 and 0.4 < df.z.std() < 0.6
