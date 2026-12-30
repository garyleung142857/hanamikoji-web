import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcDir = path.join(rootDir, "node_modules", "onnxruntime-web", "dist");
const outDir = path.join(rootDir, "public", "ort");

// Single-threaded WASM runs using ort-wasm-simd-threaded.* with numThreads=1
// (no COOP/COEP headers required on static hosts like GitHub Pages).
const files = ["ort-wasm-simd-threaded.wasm", "ort-wasm-simd-threaded.mjs"];

mkdirSync(outDir, { recursive: true });

for (const name of files) {
  const src = path.join(srcDir, name);
  const dst = path.join(outDir, name);
  if (!existsSync(src)) {
    throw new Error(`Missing ONNX Runtime artifact: ${src}`);
  }
  copyFileSync(src, dst);
  const sizeMB = (statSync(dst).size / (1024 * 1024)).toFixed(2);
  console.log(`Copied ${name} -> public/ort/${name} (${sizeMB} MB)`);
}
