import fs from "node:fs";
import path from "node:path";

// The server bundle is CommonJS. Keep the ESM inference worker together with
// the one CPU WASM variant it needs; omit GPU, JSPI and browser distributions.
export function stageEmbeddings(output) {
  const base = path.resolve(import.meta.dirname, "..");
  const runtime = path.join(base, "src", "embeddings", "local", "runtime");
  fs.cpSync(runtime, path.join(output, "embedding-runtime"), { recursive: true });
  const modules = {
    "onnxruntime-web": ["dist/ort.wasm.bundle.min.mjs", "dist/ort-wasm-simd-threaded.mjs", "dist/ort-wasm-simd-threaded.wasm"],
    "@huggingface/tokenizers": ["dist/tokenizers.mjs", "LICENSE"],
  };
  for (const [name, files] of Object.entries(modules)) {
    for (const file of ["package.json", ...files]) {
      const relative = path.join("node_modules", name, file);
      const to = path.join(output, relative);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(base, relative), to);
    }
  }
}
