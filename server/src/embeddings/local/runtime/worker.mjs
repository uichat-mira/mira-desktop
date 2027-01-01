import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Tokenizer } from "@huggingface/tokenizers";
import * as ort from "onnxruntime-web/wasm";
import resources from "./resources.json" with { type: "json" };

const MAX_TOKENS = 512;
const DIMENSIONS = 512;

function checked(name, digest) {
  const data = readFileSync(new URL(name, import.meta.url));
  if (createHash("sha256").update(data).digest("hex") !== digest) {
    throw new Error("Invalid built-in embedding resource: " + name);
  }
  return data;
}

process.once("disconnect", () => process.exit(0));
const vocab = checked("tokenizer.json", resources.vocabularySha256);
const tokenizer = new Tokenizer(JSON.parse(vocab.toString("utf8")), {});
ort.env.wasm.numThreads = 1;
const session = await ort.InferenceSession.create(
  checked("model_quantized.onnx", resources.weightsSha256),
  { executionProviders: ["wasm"] }
);

async function encode(text) {
  const { ids } = tokenizer.encode(text);
  // Keep the final separator when truncating to BGE's position limit.
  if (ids.length > MAX_TOKENS) ids.splice(MAX_TOKENS - 1, ids.length - MAX_TOKENS);
  const tensor = (values) => new ort.Tensor("int64", BigInt64Array.from(values, BigInt), [1, ids.length]);
  const output = await session.run({
    input_ids: tensor(ids),
    attention_mask: tensor(ids.map(() => 1)),
    token_type_ids: tensor(ids.map(() => 0)),
  });
  const vector = output.last_hidden_state.data.slice(0, DIMENSIONS);
  const norm = Math.hypot(...vector);
  if (vector.length !== DIMENSIONS || !Number.isFinite(norm) || norm === 0) throw new Error("Invalid local embedding");
  return vector.map((x) => x / norm);
}

// The host dispatches one small batch at a time. No provider credentials or network.
process.on("message", async (input) => {
  const vectors = [];
  for (const text of input) vectors.push(await encode(text));
  process.send(vectors);
});
