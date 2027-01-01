import { privateMemoryAudience } from "@/integrations/pi-channel/bindings.js";
import path from "node:path";
import CONFIG from "@/config/index.js";
import { createMemoryService } from "./memory-store.js";
import type { MemoryConsolidator } from "./types.js";

const memoryRoot = path.resolve(CONFIG.DATABASE_DIR, "memory");

let consolidatorPromise: Promise<MemoryConsolidator> | undefined;

const lazyConsolidator: MemoryConsolidator = {
  async propose(input) {
    consolidatorPromise ??= import("./llm-memory.consolidator.js").then(
      ({ LlmMemoryConsolidator }) => new LlmMemoryConsolidator(),
    );
    return (await consolidatorPromise).propose(input);
  },
};

export const memoryService = createMemoryService(memoryRoot, lazyConsolidator, (userId, threadId, channel) =>
  privateMemoryAudience(userId, threadId, channel));
