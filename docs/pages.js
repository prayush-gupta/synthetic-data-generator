// Only loaded on static hosts. All generated data stays in this browser.
const bundle = fetch("./config.json").then((response) => {
  if (!response.ok) throw Error("Cannot load the bundled templates.");
  return response.json();
});
window.pagesApi = async (path, body) => {
  const config = await bundle;
  if (path === "templates")
    return Object.fromEntries(
      Object.entries(config.templates).map(([id, t]) => [id, t.name]),
    );
  if (path.startsWith("templates/")) return config.templates[path.slice(10)];
  return new Promise((resolve, reject) => {
    const worker = new Worker("./engine.js");
    worker.onmessage = ({ data }) => {
      worker.terminate();
      if (data.error) reject(Error(data.error));
      else resolve(data.value);
    };
    worker.onerror = () => {
      worker.terminate();
      reject(Error("Browser generation failed. Try fewer rows."));
    };
    worker.postMessage({ config, path, body: JSON.parse(JSON.stringify(body)) });
  });
};
