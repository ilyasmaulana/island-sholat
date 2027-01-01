// Menyusun web app HP ke folder dist-web/ (untuk GitHub Pages).
// Kode bersama (logika task, jadwal, sinkron) disalin dari src/js supaya laptop dan HP memakai logika yang sama.
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const out = path.join(root, "dist-web");
fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(path.join(root, "web"), out, { recursive: true });
fs.mkdirSync(path.join(out, "shared"), { recursive: true });
for (const f of ["tasks.js", "schedule.js", "syncmerge.js", "config.js", "askclaude.js"]) {
  fs.copyFileSync(path.join(root, "src/js", f), path.join(out, "shared", f));
}
fs.cpSync(path.join(root, "src/vendor"), path.join(out, "vendor"), { recursive: true });
fs.mkdirSync(path.join(out, "fonts"), { recursive: true });
for (const f of fs.readdirSync(path.join(root, "src/fonts"))) {
  if (f.endsWith(".woff2")) fs.copyFileSync(path.join(root, "src/fonts", f), path.join(out, "fonts", f));
}
// Versi cache service worker berganti setiap build, supaya HP mengambil versi baru.
const sw = path.join(out, "sw.js");
const version = process.env.GITHUB_SHA?.slice(0, 8) || Date.now().toString(36);
fs.writeFileSync(sw, fs.readFileSync(sw, "utf8").replace("__VERSION__", version));
fs.writeFileSync(path.join(out, ".nojekyll"), "");
console.log("dist-web siap, versi", version);
