import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { build } from "vite";

const root = fileURLToPath(new URL("../", import.meta.url));
const distDir = path.join(root, "dist");
const index = path.join(distDir, "index.html");

await build({
  root,
  build: {
    cssCodeSplit: false,
    modulePreload: false,
    // This delivery format intentionally inlines the application into one file.
    chunkSizeWarningLimit: 2500,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});

const html = await readFile(index, "utf8");
const scripts = [...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*><\/script>/gi)];
const stylesheets = [...html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["'][^>]*>/gi)];
if (scripts.length !== 1 || stylesheets.length !== 1) {
  throw new Error("Expected one JavaScript bundle and one stylesheet from Vite.");
}

const [[scriptTag, scriptSrc]] = scripts;
const [[styleTag, styleHref]] = stylesheets;
const [js, css] = await Promise.all([
  readFile(path.join(distDir, scriptSrc.replace(/^\//, "")), "utf8"),
  readFile(path.join(distDir, styleHref.replace(/^\//, "")), "utf8"),
]);
const inlined = html
  .replace(styleTag, () => `<style>${css.replace(/<\/style/gi, "<\\/style")}</style>`)
  .replace(scriptTag, () => `<script type="module">${js.replace(/<\/script/gi, "<\\/script")}</script>`);

await writeFile(index, inlined, "utf8");
console.log(`PCM Enterprise: single-file HTML built (${Buffer.byteLength(inlined)} bytes).`);
