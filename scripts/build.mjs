import { createHash } from "node:crypto";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const dist = new URL("dist/", root);
const [html, script, styles] = await Promise.all(
  ["index.html", "app.js", "style.css"].map(file => readFile(new URL(file, root), "utf8")),
);
const version = createHash("sha256").update(html).update(script).update(styles).digest("hex").slice(0, 16);
const index = html
  .replace('name="pokesketch-version" content=""', 'name="pokesketch-version" content="' + version + '"')
  .replace('<span id="app-version">開発版</span>', '<span id="app-version">' + version + '</span>')
  .replace('href="style.css"', 'href="style.css?v=' + version + '"')
  .replace('src="app.js"', 'src="app.js?v=' + version + '"');

await mkdir(dist, { recursive: true });
await Promise.all([
  writeFile(new URL("index.html", dist), index),
  writeFile(new URL("app.js", dist), script),
  writeFile(new URL("style.css", dist), styles),
  writeFile(new URL("version.json", dist), JSON.stringify({ version }) + "\n"),
  ...["_headers", "LICENSE", "README.md", "docs"].map(file =>
    cp(new URL(file, root), new URL(file, dist), { recursive: true })),
]);
