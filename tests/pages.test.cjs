const test = require("node:test");
const assert = require("node:assert/strict");
const request = require("../docs/engine.js");
const config = require("../docs/config.json");
const run = (body, path = "preview") => request({ body, path, config });
for (const template of Object.values(config.templates)) {
  test(template.name + " reproducibility and exports", async () => {
    const body = { ...template, rows: 500 };
    const result = run(body);
    assert.deepEqual(result, run(body));
    assert.notDeepEqual(result.preview, run({ ...body, seed: 123 }).preview);
    const keys = [...body.variables.map((v) => v.name), body.target.name];
    for (const field of result.summary) {
      if (field.bins)
        assert.equal(field.bins.reduce((a,b) => a+b), body.rows - field.missing);
    }
    assert.deepEqual(Object.keys(result.preview[0]), keys);
    const rows = JSON.parse(await run(body, "generate?format=json").text());
    assert.equal(rows.length, 500);
    assert.deepEqual(result.preview, rows.slice(0, 100));
    const csv = await run(body, "generate?format=csv").text();
    assert.equal(csv.split("\r\n")[0], keys.join(","));
    assert.equal(csv.split("\r\n").length, 502);
  });
}
test("Dependency order, quality settings and regression", () => {
  const body = {
    rows: 10,
    duplicates: 20,
    variables: [
      { name: "twice", type: "derived", expression: "x*2" },
      { name: "x", type: "integer", minimum: 4, maximum: 4, missing: 100 },
      { name: "id", type: "id" },
    ],
    target: { name: "y", type: "regression", intercept: 7, noise: 0 },
  };
  const result = run(body);
  assert.equal(new Set(result.preview.map((r) => r.id)).size, 8);
  assert.equal(result.summary[1].missing_pct, 100);
  assert.ok(
    result.preview.every((r) => r.twice === 8 && r.x === null && r.y === 7),
  );
});
test("Invalid inputs fail before sampling", () => {
  for (const expression of [
    "x+1",
    "unknown",
    "document.cookie",
    "eval(1)",
    "constructor(1)",
    "1/0",
    "exp()",
    "1;2",
  ]) {
    assert.throws(() =>
      run(
        { variables: [{ name: "x", type: "derived", expression }] },
        "validate",
      ),
    );
  }
  for (const invalid of [
    { rows: 0 },
    { seed: -1 },
    { duplicates: 100 },
    { variables: [] },
    { variables: [{ name: "x", type: "integer", sd: 0 }] },
    { variables: [{ type: "integer", name: "bad name" }] },
  ])
    assert.throws(() =>
      run({ ...config.templates.generic, ...invalid }, "validate"),
    );
});
