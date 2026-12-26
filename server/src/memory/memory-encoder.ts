import { request } from "node:http";
import { buildEmbeddingFingerprint, type EmbeddingProvider } from "@ui-chat-mira/atlas";

// Opt-in only. An Atlas cloud grant never authorizes personal history.
// A fixed numeric host, no proxy/redirect handling and no inherited credentials.
export function localMemoryEncoder(): EmbeddingProvider | undefined {
  const port = Number(process.env.MIRA_MEMORY_EMBED_PORT);
  const model = process.env.MIRA_MEMORY_EMBED_MODEL?.trim();
  const dimensions = Number(process.env.MIRA_MEMORY_EMBED_DIMENSIONS);
  if (
    !model ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    !Number.isInteger(dimensions) ||
    dimensions < 1 ||
    dimensions > 8192
  )
    return;
  const spec = { id: "memory-loopback", model, dimensions };
  const fingerprint = buildEmbeddingFingerprint({ ...spec, endpointIdentity: String(port) });
  const stats = { providerRequests: 0, textsSent: 0, cacheHits: 0 };
  return {
    descriptor: { ...spec, fingerprint },
    stats,
    async embed(input, signal) {
      stats.providerRequests++;
      stats.textsSent += input.length;
      const body = await new Promise<string>((resolve, reject) => {
        const req = request(
          {
            host: "127.0.0.1",
            port,
            method: "POST",
            path: "/v1/embeddings",
            agent: false,
            signal,
            headers: { "Content-Type": "application/json" },
          },
          (res) => {
            res.on("error", reject);
            if (res.statusCode !== 200) {
              res.destroy();
              return reject(Error("Local encoder unavailable"));
            }
            let data = "";
            res.setEncoding("utf8");
            res.on("data", (chunk) => {
              data += chunk;
              if (data.length > 8_000_000) res.destroy(Error("Oversize local embedding"));
            });
            res.on("end", () => resolve(data));
          },
        );
        req.on("error", reject);
        req.end(JSON.stringify({ model, input }));
      });
      const rows = JSON.parse(body).data;
      if (!Array.isArray(rows) || rows.length !== input.length) throw Error("Incomplete batch");
      return rows
        .sort((a, b) => a.index - b.index)
        .map(({ index, embedding }, i) => {
          if (
            index !== i ||
            !Array.isArray(embedding) ||
            embedding.length !== dimensions ||
            !embedding.every(Number.isFinite)
          )
            throw Error("Invalid embedding");
          const norm = Math.hypot(...embedding);
          if (!norm || !Number.isFinite(norm)) throw Error("Invalid vector length");
          return Float32Array.from(embedding, (n) => n / norm);
        });
    },
  };
}
