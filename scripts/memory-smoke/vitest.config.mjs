import path from "node:path";
import { fileURLToPath } from "node:url";
const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(process.cwd(), "..");
const modules = path.resolve(process.cwd(), "node_modules");
export default {
  root,
  cacheDir: path.join(dir, "vitest-cache"),
  test: {
    environment: "node",
    include: [path.relative(root, path.join(dir, "host.test.ts")).split(path.sep).join("/")],
    setupFiles: [path.join(dir, "env.ts")],
    pool: "forks",
    poolOptions: { forks: { singleFork: true } },
    fileParallelism: false,
  },
  resolve: {
    alias: {
      "@": path.join(root, "server/src"),
      vitest: path.join(modules, "vitest/dist/index.js"),
      fastify: path.join(modules, "fastify/fastify.js"),
    },
  },
};
