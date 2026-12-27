const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const types = {
  id: "Sequential ID",
  integer: "Integer",
  decimal: "Decimal",
  categorical: "Categorical",
  boolean: "Boolean",
  date: "Date",
  identity: "Identity",
  derived: "Derived",
};
const dists = ["uniform", "normal", "lognormal", "exponential", "poisson", "binomial"];
const levels = ["low", "medium", "high"];
const numeric = (v) => ["integer", "decimal", "derived"].includes(v.type);
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const options = (values, current) =>
  Object.entries(Array.isArray(values) ? Object.fromEntries(values.map((v) => [v, cap(v)])) : values)
    .map(
      ([k, label]) => `<option value="${esc(k)}" ${k === current ? "selected" : ""}>${esc(label)}</option>`,
    )
    .join("");
const select = (k, values, current) =>
  `<select aria-label="${k}" data-key="${k}">${options(values, current)}</select>`;
const input = (k, value, type = "number") =>
  `<input aria-label="${k}" data-key="${k}" type="${type}" value="${esc(value)}" step="any">`;
const label = (title, control, hint = "", wide = false) =>
  `<label class="${wide ? "wide" : ""}" title="${esc(hint)}">${title}${hint ? " ⓘ" : ""}${control}</label>`;
const svg = (id) => `<svg><use href="#${id}"/></svg>`;
let config,
  baseline,
  expanded = -1,
  snapshot,
  result,
  revision = 0;

function error(e) {
  $("error").textContent = e.message + "  ×";
  $("error").hidden = false;
  $("error").title = "Click to dismiss";
}
$("error").onclick = () => ($("error").hidden = true);
async function api(path, body, download = false) {
  if (window.pagesApi) return window.pagesApi(path, body);
  const response = await fetch(
    "/api/" + path,
    body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {},
  );
  if (!response.ok) {
    const detail = (await response.json()).detail;
    throw Error(
      Array.isArray(detail)
        ? detail
            .map(
              (x) =>
                x.loc
                  .slice(1)
                  .map((s, i) => (i === 1 && typeof s === "number" ? "row " + (s + 1) : s))
                  .join(" → ") +
                " " +
                x.msg,
            )
            .join(" · ")
        : detail,
    );
  }
  return download ? response.blob() : response.json();
}
function dirty() {
  revision++;
  snapshot = result = null;
  $("error").hidden = true;
  $("csv").disabled = $("json").disabled = true;
  $("results").innerHTML = "";
  $("status").textContent = "Generate a dataset to inspect the first 100 rows and summary statistics.";
}
function reset() {
  config = structuredClone(baseline);
  expanded = -1;
  for (const key of ["name", "rows", "seed", "duplicates"]) {
    $(key).value = config[key] ?? { name: "dataset", rows: 10000, seed: 42, duplicates: 0 }[key];
    $(key).oninput = () => {
      config[key] = read($(key));
      dirty();
    };
  }
  dirty();
  render();
}
async function loadTemplate() {
  try {
    baseline = $("template").value
      ? await api("templates/" + $("template").value)
      : { name: "My dataset", rows: 10000, seed: 42, variables: [] };
    reset();
  } catch (e) {
    error(e);
  }
}
$("template").onchange = loadTemplate;
$("restore").onclick = reset;
function read(el) {
  if (el.type === "number") return el.value === "" ? null : Number(el.value);
  if (el.dataset.key === "categories") {
    if (el.value.trim().startsWith('"')) {
      try {
        const a = JSON.parse("[" + el.value + "]");
        return a.every((x) => typeof x === "string") ? a : [];
      } catch {
        return [];
      }
    }
    return el.value.split(",").map((x) => x.trim());
  }
  if (el.dataset.key === "weights") return el.value.split(",").map((x) => (x.trim() ? Number(x) : null));
  return el.value;
}
function params(v) {
  let fields = [],
    summary = "";
  const number = (key, title, value, hint) => fields.push(label(title, input(key, v[key] ?? value), hint));
  const text = (key, title, value, type = "text", wide = false) =>
    fields.push(label(title, input(key, v[key] ?? value, type), "", wide));
  const d = v.distribution ?? "uniform";
  if (numeric(v)) {
    if (v.type === "derived") {
      summary = v.expression || "Enter a formula";
      text("expression", "Formula", "", "text", true);
      number("noise", "Noise SD", 0, "Standard deviation of added normal variation, in output units");
    } else if (d === "normal" || d === "lognormal") {
      summary = `μ ${v.mean ?? 0}   ·   σ ${v.sd ?? 1}`;
      number(
        "mean",
        d === "normal" ? "Mean" : "Log mean",
        0,
        "Center of the normal distribution before clipping",
      );
      number(
        "sd",
        d === "normal" ? "Std. deviation" : "Log SD",
        1,
        "Positive spread of the underlying normal distribution",
      );
    } else if (d === "exponential") {
      summary = "Scale " + (v.scale ?? 1);
      number("scale", "Scale", 1, "Expected value before bounding");
    } else if (d === "poisson") {
      summary = "λ " + (v.rate ?? 3);
      number("rate", "Rate", 3, "Average count before bounding");
    } else if (d === "binomial") {
      summary = (v.trials ?? 10) + " trials · p " + (v.probability ?? 0.5);
      number("trials", "Trials", 10);
      number("probability", "Probability", 0.5, "Success probability per trial from 0 to 1");
    } else summary = (v.minimum ?? 0) + " to " + (v.maximum ?? 100);
    const uniform = v.type !== "derived" && d === "uniform";
    number("minimum", "Minimum", uniform ? 0 : "", "Values below this bound are clipped");
    number("maximum", "Maximum", uniform ? 100 : "", "Values above this bound are clipped");
    if (v.type !== "integer") number("precision", "Decimal places", 2);
    number("outliers", "Outliers (%)", 0, "Shift selected values by six standard deviations within bounds");
  } else if (v.type === "id") {
    summary = (v.prefix ?? "ID-") + "1".padStart(Math.min(20, v.width ?? 6), "0");
    text("prefix", "Prefix", "ID-");
    number("width", "Minimum digits", 6);
  } else if (v.type === "date") {
    summary = (v.start ?? "2024-01-01") + " – " + (v.end ?? "2025-12-31");
    text("start", "From", "2024-01-01", "date");
    text("end", "Through", "2025-12-31", "date");
  } else if (v.type === "categorical") {
    summary = (v.categories ?? ["A", "B"]).join(", ");
    const values = v.categories ?? ["A", "B"];
    const encoded = values.some((x) => typeof x !== "string" || /[,"\\]/.test(x))
      ? values.map((x) => JSON.stringify(x)).join(", ")
      : values.join(", ");
    fields.push(label("Categories (comma separated)", input("categories", encoded, "text")));
    text("weights", "Probabilities (total 1)", "0.5,0.5");
  } else if (v.type === "boolean") {
    summary = "True " + Number(((v.probability ?? 0.5) * 100).toFixed(3)) + "%";
    number("probability", "Probability of true", 0.5, "Enter 0 to 1");
  } else {
    summary = v.provider ?? "name";
    fields.push(
      label("Identity field", select("provider", ["name", "email", "city", "phone_number", "company"], summary)),
    );
  }
  return { summary, fields: fields.join("") };
}
function render() {
  const vars = config.variables;
  $("count").textContent = "(" + vars.length + ")";
  $("body").innerHTML =
    vars
      .map((v, i) => {
        const { summary, fields } = params(v);
        const button = (action, title, content, disabled = false) =>
          `<button title="${title}" aria-label="${title}" data-action="${action}" ${disabled ? "disabled" : ""}>${content}</button>`;
        return `<tr data-i="${i}"><td>${i + 1}</td><td>${input("name", v.name, "text")}</td>
      <td><div class="type ${v.type}">${select("type", types, v.type)}</div></td>
      <td>${["integer", "decimal"].includes(v.type) ? select("distribution", dists, v.distribution ?? "uniform") : { categorical: "Weighted", date: "Uniform", derived: "Formula", boolean: "Bernoulli", identity: "Synthetic", id: "Sequential" }[v.type]}</td>
      <td><button class="param ${expanded === i ? "open" : ""}" data-action="edit" title="Edit parameters"><span>${esc(summary)}</span>${svg("edit")}</button></td>
      <td>${input("missing", v.missing ?? 0)}</td>
      <td><div class="actions">${button("up", "Move up", "↑", !i)}${button("down", "Move down", "↓", i === vars.length - 1)}${button("copy", "Duplicate", svg("copy"))}${button("delete", "Delete", svg("trash"))}</div></td></tr>
      ${
        expanded === i
          ? `<tr data-i="${i}" class="expanded"><td colspan="7"><div class="grid">${fields}</div>
      ${v.type === "derived" ? "<p>Use column names and + − * /, min, max, abs, round, exp, log or where(Age &gt; 30, Income * 2, Income). Set the coefficient’s sign and size to control influence.</p>" : ""}</td></tr>`
          : ""
      }`;
      })
      .join("") || '<tr><td colspan="7">Add a variable to start your dataset.</td></tr>';
  renderTarget();
}
function unique(base) {
  let name = base,
    i = 2;
  while (config.variables.some((v) => v.name === name) || config.target?.name === name)
    name = base.slice(0, 57) + "_" + i++;
  return name;
}
$("add").onclick = () => {
  expanded = config.variables.push({ name: unique("Variable"), type: "decimal" }) - 1;
  dirty();
  render();
  const el = $("body").querySelector(`tr[data-i="${expanded}"] input`);
  el.scrollIntoView({ block: "center" });
  el.select();
};
$("body").onclick = (e) => {
  const action = e.target.closest("button")?.dataset.action;
  if (!action) return;
  const i = +e.target.closest("tr").dataset.i;
  const a = config.variables;
  if (action === "edit") expanded = expanded === i ? -1 : i;
  else {
    dirty();
    expanded = -1;
    if (action === "delete") {
      if (config.target?.predictors) delete config.target.predictors[a[i].name];
      a.splice(i, 1);
    } else if (action === "copy") {
      a.splice(i + 1, 0, { ...structuredClone(a[i]), name: unique(a[i].name) });
    } else a.splice(i + (action === "up" ? -1 : 1), 0, a.splice(i, 1)[0]);
  }
  render();
};
$("body").oninput = (e) => {
  const el = e.target,
    k = el.dataset.key;
  if (!k) return;
  const i = +el.closest("tr").dataset.i;
  const v = config.variables[i],
    value = read(el);
  dirty();
  if (k === "type") {
    if (config.target?.predictors) delete config.target.predictors[v.name];
    config.variables[i] = { name: v.name, type: value, missing: v.missing ?? 0 };
    expanded = i;
    render();
  } else if (k === "distribution") {
    config.variables[i] = {
      name: v.name,
      type: v.type,
      missing: v.missing ?? 0,
      distribution: value,
      precision: v.precision,
      outliers: v.outliers,
    };
    expanded = i;
    render();
  } else if (k !== "name") {
    v[k] = value;
    $("body").querySelector(`tr[data-i="${i}"] .param span`).textContent = params(v).summary;
  }
};
$("body").onchange = (e) => {
  if (e.target.dataset.key !== "name") return;
  const v = config.variables[+e.target.closest("tr").dataset.i];
  const old = v.name,
    name = e.target.value;
  if (
    !/^[a-zA-Z_]\w{0,62}$/.test(name) ||
    config.variables.some((x) => x !== v && x.name === name) ||
    config.target?.name === name
  ) {
    e.target.value = old;
    return error(
      Error(
        "Choose a unique name starting with a letter or underscore. Use only letters, numbers and underscores (up to 63 characters).",
      ),
    );
  }
  const p = config.target?.predictors;
  if (p && Object.hasOwn(p, old)) {
    const influence = p[old];
    delete p[old];
    Object.defineProperty(p, name, {
      value: influence,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  v.name = name;
  for (const x of config.variables)
    if (x.expression)
      x.expression = x.expression.replace(/'[^']*'|"[^"]*"|\b[A-Za-z_]\w*\b(?!\s*\()/g, (s) =>
        s === old ? name : s,
      );
  renderTarget();
  config.variables.forEach((x, i) => {
    if (x.type === "derived") {
      $("body").querySelector(`tr[data-i="${i}"] .param span`).textContent = params(x).summary;
      if (i === expanded) $("body").querySelector("[data-key=expression]").value = x.expression ?? "";
    }
  });
};
function renderTarget() {
  const t = config.target;
  $("enable").checked = !!t;
  if (!t) {
    $("model").innerHTML = "";
    return;
  }
  const binary = (t.type ?? "binary") === "binary";
  $("model").innerHTML = `<div class="grid">
    ${label("Target name", input("name", t.name, "text"))}
    ${label("Model", select("type", { binary: "Binary classification", regression: "Continuous regression" }, t.type ?? "binary"))}
    ${label("Predictive strength", select("strength", levels, t.strength ?? "medium"), "Scales the combined predictor effects")}
    ${
      binary
        ? label(
            "Expected event rate (%)",
            input("event_rate", t.event_rate ?? 8),
            "Observed rate varies with random sampling",
          )
        : label("Intercept", input("intercept", t.intercept ?? 0)) +
          label("Noise SD", input("noise", t.noise ?? 1))
    }
    </div><div class="scroll"><table><thead><tr><th>Numeric predictor</th><th>Direction</th><th>Influence</th></tr></thead><tbody>
    ${config.variables
      .map((v, i) => {
        if (!numeric(v) && v.type !== "boolean") return "";
        const p = Object.hasOwn(t.predictors ?? {}, v.name) ? t.predictors[v.name] : null;
        return `<tr data-i="${i}"><td>${esc(v.name)}</td><td>${select("direction", ["none", "positive", "negative"], p ? (p.direction ?? "positive") : "none")}</td>
      <td>${select("strength", ["none", ...levels], p ? (p.strength ?? "medium") : "none")}</td></tr>`;
      })
      .join("")}</tbody></table></div>`;
}
$("enable").onchange = (e) => {
  config.target = e.target.checked ? { name: unique("Target"), type: "binary", predictors: {} } : null;
  dirty();
  renderTarget();
};
$("model").oninput = (e) => {
  dirty();
  const t = config.target,
    el = e.target,
    key = el.dataset.key,
    row = el.closest("tr");
  if (row) {
    const name = config.variables[+row.dataset.i].name;
    const direction = row.querySelector("[data-key=direction]"),
      strength = row.querySelector("[data-key=strength]");
    t.predictors ??= {};
    if (el.value === "none") {
      delete t.predictors[name];
      direction.value = strength.value = "none";
    } else {
      if (direction.value === "none") direction.value = "positive";
      if (strength.value === "none") strength.value = "medium";
      t.predictors = { ...t.predictors, [name]: { direction: direction.value, strength: strength.value } };
    }
  } else {
    t[key] = read(el);
    if (key === "type") {
      if (t.type === "binary") {
        delete t.noise;
        delete t.intercept;
      } else delete t.event_rate;
      renderTarget();
    }
  }
};
function show(summary = false) {
  const rows = summary ? result.summary : result.preview;
  const keys = summary
    ? [
        "name",
        "type",
        "missing",
        "missing_pct",
        "mean",
        "std",
        "min",
        "25%",
        "50%",
        "75%",
        "max",
        "frequencies",
      ]
    : result.summary.map((x) => x.name);
  const numeric = new Set(summary
    ? keys.filter((key) => !["name", "type", "frequencies"].includes(key))
    : result.summary.filter((column) =>
        ["integer", "decimal", "derived", "binary", "regression"].includes(column.type)
      ).map((column) => column.name));
  const attr = (key) => numeric.has(key) ? ' class="numeric"' : "";
  function cell(x) {
    if (x == null) return summary ? "—" : "∅";
    if (typeof x === "object")
      return Object.entries(x)
        .map(([k, v]) => esc(k) + " (" + v + ")")
        .join(" · ");
    return esc(summary && typeof x === "number" ? Number(x.toFixed(2)) : x);
  }
  $("results").innerHTML =
    `<div class="flex"><button id="sample" class="${summary ? "" : "accent"}">First ${result.preview.length} rows</button>
    <button id="stats" class="${summary ? "accent" : ""}">Summary statistics</button></div>
    <div class="scroll"><table><thead><tr>${keys.map((k) => "<th" + attr(k) + ">" + esc(summary && k === "missing_pct" ? "Missing %" : k) + "</th>").join("")}</tr></thead>
    <tbody>${rows.map((row) => "<tr>" + keys.map((k) => "<td" + attr(k) + ">" + cell(row[k]) + "</td>").join("") + "</tr>").join("")}</tbody></table></div>`;
  $("stats").onclick = () => show(true);
  $("sample").onclick = () => show();
}
$("run").onclick = async () => {
  dirty();
  const version = revision,
    body = structuredClone(config);
  $("run").disabled = true;
  $("run").lastChild.textContent = "Generating…";
  try {
    if (!body?.variables?.length) throw Error("Add at least one variable before generating.");
    const data = await api("preview", body);
    if (version !== revision) return;
    snapshot = body;
    result = data;
    $("status").textContent =
      data.rows.toLocaleString() +
      " rows  ·  " +
      data.columns +
      " columns" +
      (data.actual_rate == null
        ? ""
        : `  ·  Requested event rate ${data.requested_rate}%  ·  Actual ${data.actual_rate.toFixed(2)}%`);
    show();
    $("csv").disabled = $("json").disabled = false;
    $("preview").scrollIntoView();
  } catch (e) {
    if (version === revision) error(e);
  } finally {
    $("run").disabled = false;
    $("run").lastChild.textContent = "Generate Dataset";
  }
};
function save(blob, name) {
  const link = document.createElement("a");
  link.download = name;
  link.href = URL.createObjectURL(blob);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
for (const fmt of ["csv", "json"])
  $(fmt).onclick = async () => {
    const body = snapshot;
    try {
      $(fmt).disabled = true;
      const blob = await api("generate?format=" + fmt, body, true);
      save(blob, (body.name ?? "dataset") + "." + fmt);
    } catch (e) {
      error(e);
    } finally {
      $(fmt).disabled = !snapshot;
    }
  };
$("store").onclick = async () => {
  const body = structuredClone(config);
  try {
    await api("validate", body);
    save(
      new Blob([JSON.stringify(body, null, 2)], { type: "application/json" }),
      (body.name ?? "dataset") + ".config.json",
    );
  } catch (e) {
    error(e);
  }
};
$("load").onclick = () => $("file").click();
$("file").onchange = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const body = JSON.parse(await file.text());
    await api("validate", body);
    baseline = body;
    $("template").value = "imported";
    reset();
  } catch (e) {
    error(e);
  } finally {
    e.target.value = "";
  }
};
function active() {
  let current = "settings";
  for (const s of document.querySelectorAll("section"))
    if (s.getBoundingClientRect().top <= 155) current = s.id;
  if (innerHeight + scrollY >= document.documentElement.scrollHeight - 2) current = "preview";
  for (const a of document.querySelectorAll("nav a")) a.classList.toggle("active", a.hash === "#" + current);
}
window.addEventListener("scroll", active);
async function init() {
  const templates = await api("templates");
  $("template").innerHTML =
    options({ ...templates, "": "Blank dataset" }, "credit_risk") +
    '<option value="imported" disabled>Imported configuration</option>';
  await loadTemplate();
  active();
}
init().catch(error);
