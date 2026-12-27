"""Seeded, in-memory generation. No server state or global random streams."""

import ast
from graphlib import CycleError, TopologicalSorter

import numpy as np
import pandas as pd
from faker import Faker
from scipy.optimize import brentq
from scipy.special import expit

from schemas import Config

OPS = {
    ast.Add: np.add,
    ast.Sub: np.subtract,
    ast.Mult: np.multiply,
    ast.Div: np.divide,
    ast.Lt: np.less,
    ast.Gt: np.greater,
    ast.LtE: np.less_equal,
    ast.GtE: np.greater_equal,
    ast.Eq: np.equal,
    ast.NotEq: np.not_equal,
}
FUNCS = {
    "where": (3, np.where),
    "min": (2, np.minimum),
    "max": (2, np.maximum),
    "abs": (1, np.abs),
    "log": (1, np.log),
    "exp": (1, np.exp),
    "round": (1, np.rint),
}


def formula(node, types, deps):
    if isinstance(node, ast.Name):
        if node.id not in types:
            raise ValueError(f"Unknown variable {node.id}")
        if types[node.id] not in ("integer", "decimal", "boolean", "derived"):
            raise ValueError(
                "Use categorical fields only in comparisons with quoted labels"
            )
        deps.add(node.id)
        return lambda data: data[node.id].astype(float, copy=False)
    if (
        isinstance(node, ast.Constant)
        and type(node.value) in (int, float)
        and abs(node.value) <= 1e100
    ):
        return lambda data: float(node.value)
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.USub, ast.UAdd)):
        arg = formula(node.operand, types, deps)
        return lambda data: -arg(data) if isinstance(node.op, ast.USub) else arg(data)
    if (
        isinstance(node, ast.Compare)
        and len(node.ops) == 1
        and type(node.ops[0]) in OPS
    ):
        op = OPS[type(node.ops[0])]
        right = node.comparators[0]
        if (
            isinstance(node.left, ast.Name)
            and types.get(node.left.id) == "categorical"
            and isinstance(right, ast.Constant)
            and isinstance(right.value, str)
            and op in (np.equal, np.not_equal)
        ):
            deps.add(node.left.id)
            return lambda data: op(data[node.left.id], right.value)
        args = [node.left, right]
    elif isinstance(node, ast.BinOp) and type(node.op) in OPS:
        op, args = OPS[type(node.op)], [node.left, node.right]
        if (
            op is np.divide
            and isinstance(node.right, ast.Constant)
            and node.right.value == 0
        ):
            raise ValueError("Division by zero")
    elif (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id in FUNCS
        and not node.keywords
    ):
        count, op = FUNCS[node.func.id]
        args = node.args
        if len(args) != count:
            raise ValueError(f"{node.func.id} needs {count} arguments")
    else:
        raise ValueError(
            "Unsupported expression. Use arithmetic, comparisons or allowed functions"
        )
    parts = [formula(x, types, deps) for x in args]

    def compute(data):
        values = [part(data) for part in parts]
        if op is np.divide and np.any(values[1] == 0):
            raise ValueError("Division by zero. Check the denominator")
        return op(*values)

    return compute


def prepare(config):
    if isinstance(config, Config):
        config = config.model_dump()
    c = Config.model_validate(config)
    types = {v.name: v.type for v in c.variables}
    graph, functions = {}, {}
    for v in c.variables:
        deps = set()
        if v.type == "derived":
            try:
                tree = ast.parse(v.expression.strip(), mode="eval")
                if len(list(ast.walk(tree))) > 120:
                    raise ValueError("Simplify expression")
                functions[v.name] = formula(tree.body, types, deps)
            except (SyntaxError, ValueError, RecursionError) as e:
                raise ValueError(f"{v.name}: {e}") from e
        graph[v.name] = sorted(deps)
    try:
        return c, list(TopologicalSorter(graph).static_order()), functions
    except CycleError as e:
        raise ValueError("Circular dependency: " + " → ".join(e.args[1])) from e


def numeric(v, x):
    if not np.isfinite(x).all():
        raise ValueError("Non-finite result. Check distribution or expression")
    if v.minimum is not None:
        x = np.maximum(x, v.minimum)
    if v.maximum is not None:
        x = np.minimum(x, v.maximum)
    if np.any(np.abs(x) > 1e15):
        raise ValueError("Reduce magnitude to 1e15 or less")
    if v.type == "integer":
        return np.rint(x).astype("int64")
    return np.round(x, v.precision)


def sample(v, n, rng, fake, data, functions):
    if v.type == "id":
        return np.array([f"{v.prefix}{i:0{v.width}d}" for i in range(1, n + 1)], object)
    if v.type == "date":
        days = rng.integers(0, (v.end - v.start).days + 1, n)
        return (np.datetime64(v.start) + days).astype(str).astype(object)
    if v.type == "identity":
        provider = getattr(fake, v.provider)
        return np.array([provider() for _ in range(n)], object)
    if v.type == "categorical":
        return rng.choice(np.array(v.categories, object), n, p=v.weights)
    if v.type == "boolean":
        return rng.random(n) < v.probability
    if v.type == "derived":
        x = np.broadcast_to(np.asarray(functions[v.name](data), float), (n,))
        if v.noise:
            x = x + rng.normal(0, v.noise, n)
    else:
        x = {
            "uniform": lambda: (
                rng.integers(int(v.minimum), int(v.maximum) + 1, n)
                if v.type == "integer"
                else rng.uniform(v.minimum, v.maximum, n)
            ),
            "normal": lambda: rng.normal(v.mean, v.sd, n),
            "lognormal": lambda: rng.lognormal(v.mean, v.sd, n),
            "exponential": lambda: rng.exponential(v.scale, n),
            "poisson": lambda: rng.poisson(v.rate, n),
            "binomial": lambda: rng.binomial(v.trials, v.probability, n),
        }[v.distribution]()
    return numeric(v, x)


def outcome(t, data, n, rng):
    score = np.zeros(n)
    for name, p in t.predictors.items():
        x = data[name].astype(float)
        sd = x.std()
        if sd and p.direction != "none":
            weight = {"none": 0, "low": 0.25, "medium": 0.55, "high": 1}[p.strength]
            score += (
                (1 if p.direction == "positive" else -1)
                * weight
                * ((x - x.mean()) / sd)
            )
    score *= {"low": 0.5, "medium": 1, "high": 1.6}[t.strength]
    if t.type == "regression":
        return t.intercept + score + rng.normal(0, t.noise, n)
    rate = t.event_rate / 100
    intercept = brentq(
        lambda b: expit(score + b).mean() - rate, -score.max() - 800, 800 - score.min()
    )
    return rng.binomial(1, expit(score + intercept))


def generate(config):
    c, order, functions = prepare(config)
    rng = np.random.default_rng(c.seed)
    fake = Faker("en_US")
    fake.seed_instance(c.seed)
    variables = {v.name: v for v in c.variables}
    data = {}
    with np.errstate(divide="raise", invalid="raise", over="raise"):
        for name in order:
            try:
                data[name] = sample(variables[name], c.rows, rng, fake, data, functions)
            except (FloatingPointError, ValueError, OverflowError, TypeError) as e:
                raise ValueError(f"{name}: {e}") from e
        df = pd.DataFrame({name: data[name] for name in variables})
        if c.target:
            df[c.target.name] = outcome(c.target, data, c.rows, rng)
    for v in c.variables:
        if v.outliers:
            x = data[v.name].astype(float)
            mask = rng.random(c.rows) < v.outliers / 100
            x[mask] += rng.choice([-1, 1], mask.sum()) * 6 * (x.std() or 1)
            df[v.name] = numeric(v, x)
        if v.missing:
            if v.type in ("integer", "boolean"):
                df[v.name] = df[v.name].astype(
                    "Int64" if v.type == "integer" else "boolean"
                )
            df.loc[rng.random(c.rows) < v.missing / 100, v.name] = pd.NA
    k = min(c.rows - 1, round(c.rows * c.duplicates / 100))
    if k:
        indices = rng.permutation(c.rows)
        indices[:k] = rng.choice(indices[k:], k)
        df = df.iloc[indices].reset_index(drop=True)
    return df
