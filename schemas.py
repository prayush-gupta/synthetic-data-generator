import keyword
import math
from datetime import date
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

Name = Annotated[str, Field(pattern=r"^[A-Za-z_][A-Za-z0-9_]{0,62}$")]
Percent = Annotated[float, Field(ge=0, le=100)]
Level = Literal["none", "low", "medium", "high"]


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Variable(Model):
    name: Name
    type: Literal[
        "id",
        "integer",
        "decimal",
        "categorical",
        "boolean",
        "date",
        "identity",
        "derived",
    ]
    distribution: Literal[
        "uniform", "normal", "lognormal", "exponential", "binomial", "poisson"
    ] = "uniform"
    minimum: float | None = None
    maximum: float | None = None
    mean: float = 0
    sd: float = Field(1, gt=0)
    scale: float = Field(1, gt=0)
    trials: int = Field(10, ge=1, le=1000000)
    probability: float = Field(0.5, ge=0, le=1)
    rate: float = Field(3, gt=0)
    precision: int = Field(2, ge=0, le=10)
    categories: list[str] = Field(default=["A", "B"], min_length=1, max_length=500)
    weights: list[float] = [0.5, 0.5]
    start: date = date(2024, 1, 1)
    end: date = date(2025, 12, 31)
    prefix: str = Field("ID-", max_length=64)
    width: int = Field(6, ge=1, le=20)
    provider: Literal["name", "email", "city", "phone_number", "company"] = "name"
    expression: str = Field("", max_length=500)
    noise: float = Field(0, ge=0)
    missing: Percent = 0
    outliers: Percent = 0

    @model_validator(mode="after")
    def check(self):
        if keyword.iskeyword(self.name):
            raise ValueError(f"{self.name} is a reserved word")
        if self.type == "categorical":
            if (
                len(set(self.categories)) != len(self.categories)
                or any(not x.strip() or len(x) > 128 for x in self.categories)
                or len(self.weights) != len(self.categories)
                or min(self.weights) < 0
                or not math.isclose(sum(self.weights), 1, abs_tol=1e-10)
            ):
                raise ValueError(
                    f"{self.name}: use unique labels and nonnegative probabilities totaling 1"
                )
        if self.start > self.end:
            raise ValueError(f"{self.name}: start must precede end")
        if self.type not in ("integer", "decimal") and self.distribution != "uniform":
            raise ValueError(
                f"{self.name}: distribution is only configurable for integer and decimal variables"
            )
        if self.type in ("integer", "decimal", "derived"):
            lo, hi = self.minimum, self.maximum
            if self.type != "derived" and self.distribution == "uniform":
                lo = 0 if lo is None else lo
                hi = 100 if hi is None else hi
                self.minimum, self.maximum = lo, hi
            if lo is not None and hi is not None and lo > hi:
                raise ValueError(f"{self.name}: minimum exceeds maximum")
            for x in (lo, hi):
                if x is not None and (
                    abs(x) > 1e14
                    or round(x, 0 if self.type == "integer" else self.precision) != x
                ):
                    raise ValueError(
                        f"{self.name}: bounds must fit precision and ±1e14"
                    )
            if (
                self.type != "derived"
                and self.distribution in ("lognormal", "exponential")
                and hi is not None
                and hi <= 0
            ):
                raise ValueError(
                    f"{self.name}: maximum must be positive for this distribution"
                )
            if (
                self.type != "derived"
                and self.distribution in ("binomial", "poisson")
                and (
                    (
                        lo is not None
                        and (
                            lo % 1
                            or lo < 0
                            or (self.distribution == "binomial" and lo > self.trials)
                        )
                    )
                    or (hi is not None and (hi % 1 or hi < 0))
                )
            ):
                raise ValueError(f"{self.name}: incompatible count bounds")
        elif self.outliers:
            raise ValueError("Outliers require a numeric variable")
        return self


class Influence(Model):
    direction: Literal["positive", "negative", "none"] = "positive"
    strength: Level = "medium"


class Target(Model):
    name: Name
    type: Literal["binary", "regression"] = "binary"
    event_rate: float = Field(8, ge=1e-10, lt=100)
    strength: Literal["low", "medium", "high"] = "medium"
    predictors: dict[Name, Influence] = {}
    noise: float = Field(1, ge=0, le=1e14)
    intercept: float = Field(0, ge=-1e14, le=1e14)


class Config(Model):
    name: str = Field(
        "dataset", min_length=1, max_length=80, pattern=r"^[A-Za-z0-9_][A-Za-z0-9 _-]*$"
    )
    rows: int = Field(10000, ge=1, le=200000)
    seed: int = Field(42, ge=0, le=4294967295)
    variables: list[Variable] = Field(min_length=1, max_length=100)
    duplicates: Percent = Field(0, lt=100)
    target: Target | None = None

    @model_validator(mode="after")
    def check(self):
        types = {v.name: v.type for v in self.variables}
        if len(types) != len(self.variables):
            raise ValueError("Duplicate variable names")
        if self.rows * (len(types) + bool(self.target)) > 5000000:
            raise ValueError("Reduce dataset to 5 million cells or fewer")
        if self.target:
            if keyword.iskeyword(self.target.name):
                raise ValueError("Target name is a reserved word")
            if self.target.name in types:
                raise ValueError("Target name duplicates a variable")
            for name in self.target.predictors:
                if types.get(name) not in ("integer", "decimal", "boolean", "derived"):
                    raise ValueError(
                        f"{name}: choose an existing numeric or boolean predictor"
                    )
        return self
