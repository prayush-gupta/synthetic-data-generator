"use strict";
function check(ok, message) {
  if (!ok) throw Error(message);
}
// Interpret the subset of Pydantic's JSON schema used by schemas.py.
function validate(x, s, root, path = "dataset") {
  const fail = "Invalid " + path;
  if (s.$ref)
    return validate(x, root.$defs[s.$ref.split("/").pop()], root, path);
  if (s.anyOf) return x === null ? null : validate(x, s.anyOf[0], root, path);
  if (s.enum) check(s.enum.includes(x), fail);
  if (s.type === "object") {
    check(x && typeof x === "object" && !Array.isArray(x), fail);
    const out = Object.create(null);
    const pattern = Object.entries(s.patternProperties ?? {})[0];
    for (const [key, value] of Object.entries(x)) {
      const field =
        pattern && new RegExp(pattern[0]).test(key)
          ? pattern[1]
          : Object.hasOwn(s.properties ?? {}, key)
            ? s.properties[key]
            : null;
      check(field, fail + " field " + key);
      out[key] = validate(value, field, root, path + "." + key);
    }
    for (const key of s.required ?? [])
      check(Object.hasOwn(out, key), "Missing " + path + "." + key);
    for (const [key, field] of Object.entries(s.properties ?? {}))
      if (!Object.hasOwn(out, key) && Object.hasOwn(field, "default"))
        out[key] = field.default;
    return out;
  }
  if (s.type === "array") {
    check(
      Array.isArray(x) &&
        x.length >= (s.minItems ?? 0) &&
        x.length <= (s.maxItems ?? Infinity),
      fail,
    );
    return x.map((v, i) =>
      validate(v, s.items, root, path + "[" + (i + 1) + "]"),
    );
  }
  if (s.type === "string") {
    check(
      typeof x === "string" &&
        x.length >= (s.minLength ?? 0) &&
        x.length <= (s.maxLength ?? Infinity) &&
        (!s.pattern || new RegExp(s.pattern).test(x)),
      fail,
    );
    if (s.format === "date")
      check(
        /^\d{4}-\d\d-\d\d$/.test(x) &&
          Number.isFinite(Date.parse(x)) &&
          new Date(x).toISOString().startsWith(x),
        fail,
      );
  } else
    check(
      Number.isFinite(x) &&
        (s.type !== "integer" || Number.isInteger(x)) &&
        x >= (s.minimum ?? -Infinity) &&
        x <= (s.maximum ?? Infinity) &&
        x < (s.exclusiveMaximum ?? Infinity) &&
        x > (s.exclusiveMinimum ?? -Infinity),
      fail,
    );
  return x;
}
const numericTypes = ["decimal", "integer", "derived"];
const predictorTypes = [...numericTypes, "boolean"];
const sum = (a) => a.reduce((s, x) => s + Number(x), 0);
const mean = (a) => sum(a) / a.length;
function deviation(a, m = mean(a)) {
  return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / a.length);
}
function evenRound(x) {
  const n = Math.floor(x);
  return x - n === 0.5 && n % 2 === 0 ? n : Math.round(x);
}
const operations = {
  "+": (a, b) => a + b,
  "-": (a, b) => a - b,
  "*": (a, b) => a * b,
  "/": (a, b) => a / b,
  "<": (a, b) => +(a < b),
  ">": (a, b) => +(a > b),
  "<=": (a, b) => +(a <= b),
  ">=": (a, b) => +(a >= b),
  "==": (a, b) => +(a === b),
  "!=": (a, b) => +(a !== b),
  where: (a, b, c) => (a ? b : c),
  min: (a, b) => Math.min(a, b),
  max: (a, b) => Math.max(a, b),
  abs: Math.abs,
  log: Math.log,
  exp: Math.exp,
  round: evenRound,
};
// Recursive descent. Each node is a column operation, never executable input.
function formula(v, types, deps) {
  const bad = "Invalid formula for " + v.name;
  const tokens =
    v.expression.match(
      /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_]\w*|'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|==|!=|<=|>=|\S/g,
    ) ?? [];
  check(tokens.length <= 120, bad);
  let pos = 0;
  const take = (t) => tokens[pos] === t && ++pos;
  function apply(op, ...args) {
    const fn = operations[op];
    check(args.length === fn.length, bad);
    return (data) => {
      const columns = args.map((arg) => arg(data));
      return columns[0].map((x, i) => {
        const value = fn(x, columns[1]?.[i], columns[2]?.[i]);
        check(
          Number.isFinite(value),
          v.name + ": check division by zero or function domain",
        );
        return value;
      });
    };
  }
  function atom() {
    if (take("(")) {
      const arg = expr();
      check(take(")"), bad);
      return arg;
    }
    if (take("-")) return apply("-", (d) => new Float64Array(d.rows), atom());
    if (take("+")) return atom();
    const t = tokens[pos++];
    check(t, bad);
    if (/^[.0-9]/.test(t)) {
      check(Number(t) <= 1e100, bad);
      return (d) => new Float64Array(d.rows).fill(Number(t));
    }
    if (take("(")) {
      check(/^[a-z]+$/.test(t) && Object.hasOwn(operations, t), bad);
      const args = [expr()];
      while (take(",")) args.push(expr());
      check(take(")"), bad);
      return apply(t, ...args);
    }
    check(types.has(t), bad + ": unknown variable " + t);
    deps.add(t);
    if (types.get(t) === "categorical") {
      const op = tokens[pos++],
        label = tokens[pos++];
      check(["==", "!="].includes(op) && label && /^['"]/.test(label), bad);
      const value = label.slice(1, -1).replace(/\\(['"\\])/g, "$1");
      return (d) =>
        Float64Array.from(d.columns.get(t), (x) => operations[op](x, value));
    }
    check(predictorTypes.includes(types.get(t)), bad);
    return (d) => Float64Array.from(d.columns.get(t));
  }
  function binary(next, ops, single = false) {
    let left = next();
    while (ops.includes(tokens[pos])) {
      const op = tokens[pos++];
      if (op === "/" && Number(tokens[pos]) === 0)
        throw Error("Division by zero");
      left = apply(op, left, next());
      if (single) break;
    }
    return left;
  }
  const product = () => binary(atom, ["*", "/"]);
  const add = () => binary(product, ["+", "-"]);
  const expr = () => binary(add, ["==", "!=", "<", ">", "<=", ">="], true);
  const compute = expr();
  check(pos === tokens.length, bad);
  return compute;
}
function prepare(body, { schema, keywords }) {
  const c = validate(body, schema, schema);
  const vars = new Map(c.variables.map((v) => [v.name, v]));
  const types = new Map(c.variables.map((v) => [v.name, v.type]));
  check(vars.size === c.variables.length, "Duplicate variable names");
  check(
    c.rows * (vars.size + Number(!!c.target)) <= 5000000,
    "Reduce to 5 million cells",
  );
  const order = new Set(),
    pending = new Set();
  function visit(v) {
    if (order.has(v)) return;
    check(!pending.has(v), "Circular dependency at " + v.name);
    pending.add(v);
    const bad = "Invalid parameters for " + v.name;
    check(!keywords.includes(v.name) && v.start <= v.end, bad);
    if (v.type === "categorical")
      check(
        new Set(v.categories).size === v.categories.length &&
          v.categories.every((x) => x.trim() && x.length <= 128) &&
          v.weights.length === v.categories.length &&
          v.weights.every((x) => x >= 0) &&
          Math.abs(sum(v.weights) - 1) < 1e-9,
        bad + ": check labels and weights",
      );
    if (!["integer", "decimal"].includes(v.type))
      check(v.distribution === "uniform", bad);
    if (!numericTypes.includes(v.type)) check(!v.outliers, bad);
    else {
      if (v.type === "derived") {
        const deps = new Set();
        v.compute = formula(v, types, deps);
        for (const name of deps) visit(vars.get(name));
      } else if (v.distribution === "uniform") {
        v.minimum ??= 0;
        v.maximum ??= 100;
      }
      if (v.type === "integer") v.precision = 0;
      check(
        v.minimum == null || v.maximum == null || v.minimum <= v.maximum,
        bad,
      );
      for (const x of [v.minimum, v.maximum])
        if (x != null) {
          check(
            Math.abs(x) <= 1e14 && Number(x.toFixed(v.precision)) === x,
            bad,
          );
          if (["poisson", "binomial"].includes(v.distribution))
            check(Number.isInteger(x) && x >= 0, bad);
        }
      if (["lognormal", "exponential"].includes(v.distribution))
        check(v.maximum == null || v.maximum > 0, bad);
      if (v.distribution === "binomial")
        check((v.minimum ?? 0) <= v.trials, bad);
    }
    pending.delete(v);
    order.add(v);
  }
  c.variables.forEach(visit);
  const work = sum(
    c.variables.map((v) =>
      v.distribution === "poisson"
        ? v.rate
        : v.distribution === "binomial"
          ? v.trials * Math.min(v.probability, 1 - v.probability)
          : 0,
    ),
  );
  check(
    work * c.rows <= 50000000,
    "Reduce rows, Poisson rate or binomial trials for browser generation",
  );
  if (c.target) {
    check(
      !vars.has(c.target.name) && !keywords.includes(c.target.name),
      "Invalid target name",
    );
    for (const key of Object.keys(c.target.predictors))
      check(
        predictorTypes.includes(types.get(key)),
        "Invalid predictor " + key,
      );
  }
  return { ...c, order };
}
// Separate Mulberry32 stream per generation.
function randomStream(seed) {
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return (((x ^ (x >>> 14)) >>> 0) + 0.5) / 4294967296;
  };
  const normal = () =>
    Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random());
  const pick = (a) => a[Math.floor(random() * a.length)];
  function identity(provider) {
    const first = pick([
      "Sam",
      "Alex",
      "Riley",
      "Asha",
      "Maya",
      "Lee",
      "Noah",
      "Ari",
      "Emi",
      "Luca",
      "Zara",
      "Iris",
    ]);
    const last = pick([
      "Shah",
      "Chen",
      "Miller",
      "Santos",
      "Rivera",
      "Khan",
      "Tan",
      "Diaz",
      "Singh",
      "Kim",
      "Brown",
      "Reed",
    ]);
    const id = Math.floor(random() * 100000);
    switch (provider) {
      case "name":
        return first + " " + last;
      case "email":
        return (first + "." + last + id + "@example.com").toLowerCase();
      case "city":
        return pick([
          "Seattle",
          "Denver",
          "Miami",
          "Portland",
          "Boston",
          "Phoenix",
          "Dallas",
          "Atlanta",
          "Austin",
          "Chicago",
        ]);
      case "phone_number":
        return (
          "+1 " +
          pick([206, 303, 305, 503, 617, 602, 214, 404]) +
          "-555-01" +
          String(id % 100).padStart(2, "0")
        );
      case "company":
        return (
          last +
          " " +
          pick(["Industries", "Group", "Labs", "Partners", "Works", "Trading"])
        );
    }
  }
  function draw(v) {
    switch (v.distribution) {
      case "normal":
        return v.mean + v.sd * normal();
      case "lognormal":
        return Math.exp(v.mean + v.sd * normal());
      case "exponential":
        return -v.scale * Math.log(random());
      case "uniform":
        return (
          v.minimum +
          (v.type === "integer"
            ? Math.floor(random() * (v.maximum - v.minimum + 1))
            : random() * (v.maximum - v.minimum))
        );
      case "poisson": {
        // Exponential arrival times, with a work limit checked before generation.
        let k = 0;
        for (
          let time = -Math.log(random());
          time < v.rate;
          time -= Math.log(random())
        )
          k++;
        return k;
      }
      case "binomial": {
        const p = Math.min(v.probability, 1 - v.probability);
        let count = 0;
        if (p > 0) {
          const logFailure = Math.log1p(-p);
          for (
            let trial = 0;
            (trial += 1 + Math.floor(Math.log(random()) / logFailure)) <=
            v.trials;

          )
            count++;
        }
        return v.probability > 0.5 ? v.trials - count : count;
      }
    }
  }
  return { random, normal, identity, draw };
}
function bound(v, x) {
  check(Number.isFinite(x), "Non-finite result for " + v.name);
  x = Math.max(v.minimum ?? -Infinity, Math.min(v.maximum ?? Infinity, x));
  check(Math.abs(x) <= 1e15, "Reduce magnitude of " + v.name);
  const scale = 10 ** v.precision;
  return evenRound(x * scale) / scale;
}
function sample(v, data, rng) {
  const array = (fn) => Array.from({ length: data.rows }, (_, i) => fn(i));
  switch (v.type) {
    case "id":
      return array((i) => v.prefix + String(i + 1).padStart(v.width, "0"));
    case "date": {
      const start = Date.parse(v.start),
        days = (Date.parse(v.end) - start) / 86400000 + 1;
      return array(() =>
        new Date(start + Math.floor(rng.random() * days) * 86400000)
          .toISOString()
          .slice(0, 10),
      );
    }
    case "identity":
      return array(() => rng.identity(v.provider));
    case "boolean":
      return array(() => rng.random() < v.probability);
    case "categorical":
      return array(() => {
        let u = rng.random();
        for (const [i, w] of v.weights.entries())
          if ((u -= w) < 0) return v.categories[i];
        return v.categories.at(-1);
      });
    case "derived":
      return Array.from(v.compute(data), (x) =>
        bound(v, x + (v.noise ? v.noise * rng.normal() : 0)),
      );
    default:
      return array(() => bound(v, rng.draw(v)));
  }
}
function outcome(t, data, rng) {
  let score = new Float64Array(data.rows);
  for (const [key, p] of Object.entries(t.predictors)) {
    const col = data.columns.get(key),
      m = mean(col),
      sd = deviation(col, m);
    if (!sd || p.direction === "none") continue;
    const weight =
      { none: 0, low: 0.25, medium: 0.55, high: 1 }[p.strength] *
      (p.direction === "positive" ? 1 : -1);
    score = score.map((x, i) => x + (weight * (col[i] - m)) / sd);
  }
  score = score.map((x) => x * { low: 0.5, medium: 1, high: 1.6 }[t.strength]);
  if (t.type === "regression")
    return Array.from(score, (x) => t.intercept + x + t.noise * rng.normal());
  const logistic = (x) => 1 / (1 + Math.exp(-x));
  let lo = -15000,
    hi = 15000;
  for (let i = 0; i < 55; i++) {
    const mid = (lo + hi) / 2;
    if (
      score.reduce((s, x) => s + logistic(x + mid), 0) / data.rows <
      t.event_rate / 100
    )
      lo = mid;
    else hi = mid;
  }
  return Array.from(score, (x) => Number(rng.random() < logistic(x + lo)));
}
function generate(c) {
  const rng = randomStream(c.seed),
    columns = new Map(),
    data = { columns, rows: c.rows };
  for (const v of c.order) columns.set(v.name, sample(v, data, rng));
  if (c.target) columns.set(c.target.name, outcome(c.target, data, rng));
  for (const v of c.variables) {
    let col = columns.get(v.name);
    if (v.outliers) {
      const offset = 6 * (deviation(col) || 1);
      col = col.map((x) =>
        rng.random() < v.outliers / 100
          ? bound(v, x + (rng.random() < 0.5 ? -offset : offset))
          : x,
      );
    }
    if (v.missing)
      col = col.map((x) => (rng.random() < v.missing / 100 ? null : x));
    columns.set(v.name, col);
  }
  const k = Math.min(c.rows - 1, evenRound((c.rows * c.duplicates) / 100));
  if (k) {
    const index = Array.from({ length: c.rows }, (_, i) => i);
    for (let i = c.rows - 1; i > 0; i--) {
      const j = Math.floor(rng.random() * (i + 1));
      [index[i], index[j]] = [index[j], index[i]];
    }
    for (let i = 0; i < k; i++)
      index[i] = index[k + Math.floor(rng.random() * (c.rows - k))];
    for (const [key, col] of columns)
      columns.set(
        key,
        index.map((i) => col[i]),
      );
  }
  return columns;
}
function summarize({ name, type }, col) {
  const values = col.filter((x) => x !== null),
    n = values.length,
    missing = col.length - n;
  const stats = {
    name,
    type,
    missing,
    missing_pct: (100 * missing) / col.length,
  };
  if (["id", "identity"].includes(type)) stats.distinct = new Set(values).size;
  if (type === "date") {
    for (let i = 0; i < n; i++) values[i] = Date.parse(values[i]) / 86400000;
  }
  if (n && [...numericTypes, "binary", "regression", "date"].includes(type)) {
    values.sort((a, b) => a - b);
    const span = values[n - 1] - values[0];
    stats.bins = Array(span ? 49 : 1).fill(0);
    for (const x of values)
      stats.bins[span ? Math.round(48 * ((x - values[0]) / span)) : 0]++;
    stats.points = [...new Set([0, .05, .2, .5, .8, .95, 1].map(
      (q) => values[Math.floor(q * (n - 1))]
    ))];
    const quantile = (q) => {
      const pos = q * (n - 1),
        base = Math.floor(pos);
      return (
        values[base] + (pos - base) * (values[Math.ceil(pos)] - values[base])
      );
    };
    Object.assign(stats, {
      mean: mean(values),
      std: n > 1 ? deviation(values) * Math.sqrt(n / (n - 1)) : null,
      min: values[0],
      "25%": quantile(0.25),
      "50%": quantile(0.5),
      "75%": quantile(0.75),
      max: values.at(-1),
    });
  }
  if (["boolean", "categorical", "binary"].includes(type)) {
    stats.frequencies = Object.create(null);
    for (const x of values)
      stats.frequencies[x] = (stats.frequencies[x] ?? 0) + 1;
  }
  return stats;
}
function csvCell(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}
function request({ path, body, config }) {
  const c = prepare(body, config);
  if (path === "validate") return { valid: true };
  const cols = generate(c);
  const fields = c.target ? [...c.variables, c.target] : c.variables;
  const keys = fields.map((v) => v.name);
  const record = (i) =>
    Object.fromEntries(keys.map((k) => [k, cols.get(k)[i]]));
  if (path === "preview") {
    const result = {
      rows: c.rows,
      columns: keys.length,
      preview: Array.from({ length: Math.min(c.rows, 100) }, (_, i) =>
        record(i),
      ),
      summary: fields.map((v) => summarize(v, cols.get(v.name))),
    };
    if (c.target?.type === "binary")
      Object.assign(result, {
        requested_rate: c.target.event_rate,
        actual_rate: 100 * mean(cols.get(c.target.name)),
      });
    return result;
  }
  const csv = path === "generate?format=csv";
  const parts = [csv ? keys.join(",") + "\r\n" : "["];
  for (let start = 0; start < c.rows; start += 1000) {
    const lines = [];
    for (let i = start; i < Math.min(c.rows, start + 1000); i++)
      lines.push(
        csv
          ? keys.map((k) => csvCell(cols.get(k)[i])).join(",") + "\r\n"
          : (i ? "," : "") + JSON.stringify(record(i)),
      );
    parts.push(lines.join(""));
  }
  if (!csv) parts.push("]");
  return new Blob(parts, { type: csv ? "text/csv" : "application/json" });
}
if (typeof self !== "undefined")
  self.onmessage = ({ data }) => {
    try {
      self.postMessage({ value: request(data) });
    } catch (e) {
      self.postMessage({ error: e.message });
    }
  };
if (typeof module !== "undefined") module.exports = request;
