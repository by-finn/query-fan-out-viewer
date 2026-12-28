/** Builds the extension into dist/, a folder Chrome can load. The code is bundled, never minified: anyone can read it. */
import fs from "node:fs";
import { build } from "esbuild";
import sharp from "sharp";

fs.rmSync("dist", { recursive: true, force: true });
fs.mkdirSync("dist/icons", { recursive: true });
for (const file of ["manifest.json", "panel.html", "panel.css", "lexend.woff2", "lexend-licence.txt", "_locales"]) fs.cpSync(`extension/${file}`, `dist/${file}`, { recursive: true });
await build({ entryPoints: ["src/panel.ts", "src/background.ts"], outdir: "dist", bundle: true, format: "esm", target: "chrome116", charset: "utf8", legalComments: "none", logLevel: "warning" });

const svg = fs.readFileSync("extension/icon.svg");
for (const size of [16, 32, 48, 128]) {
  // The store asks for 96 px of drawing in its 128 px icon, the rest empty; the small ones fill their square.
  const art = size === 128 ? 96 : size, edge = (size - art) / 2;
  await sharp(svg, { density: 300 }).resize(art, art).extend({ top: edge, bottom: edge, left: edge, right: edge, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toFile(`dist/icons/${size}.png`);
}
console.log("dist/ is ready: load it in chrome://extensions");
