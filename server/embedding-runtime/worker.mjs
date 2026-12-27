import { parentPort } from "node:worker_threads";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Tokenizer } from "@huggingface/tokenizers";
import * as ort from "onnxruntime-web/wasm";

function checked(name, digest) {
  const data = readFileSync(new URL(name, import.meta.url));
  if (createHash("sha256").update(data).digest("hex") !== digest) {
    throw new Error("Invalid built-in embedding resource: " + name);
  }
  return data;
}

const vocab = checked("tokenizer.json", "48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26");
const tokenizer = new Tokenizer(JSON.parse(vocab.toString("utf8")), {});
ort.env.wasm.numThreads = 1;
const session = await ort.InferenceSession.create(
  checked("model_quantized.onnx", "15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc"),
  { executionProviders: ["wasm"] }
);

async function encode(text) {
  const { ids } = tokenizer.encode(text);
  // Keep the final separator when truncating to BGE's position limit.
  if (ids.length > 512) ids.splice(511, ids.length - 512);
  const tensor = (values) => new ort.Tensor("int64", BigInt64Array.from(values, BigInt), [1, ids.length]);
  const output = await session.run({
    input_ids: tensor(ids),
    attention_mask: tensor(ids.map(() => 1)),
    token_type_ids: tensor(ids.map(() => 0)),
  });
  const vector = output.last_hidden_state.data.slice(0, 512);
  const norm = Math.hypot(...vector);
  if (vector.length !== 512 || !Number.isFinite(norm) || norm === 0) throw new Error("Invalid local embedding");
  return vector.map((x) => x / norm);
}

// The host dispatches one small batch at a time. No provider credentials or network.
parentPort.on("message", async (input) => {
  const vectors = [];
  for (const text of input) vectors.push(await encode(text));
  parentPort.postMessage(vectors, vectors.map((v) => v.buffer));
});

