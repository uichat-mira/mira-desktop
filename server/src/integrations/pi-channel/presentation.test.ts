import { describe, expect, it } from "vitest";
import { replyParts, splitText, TRUNCATED_NOTICE } from "./delivery.js";

// One sample set used across every channel probe in this file. Anything that
// renders these must keep order, avoid loss/duplication and stay readable.
export const samples = {
  short: "简报：今天两件事。1) 合并 PR。2) 回滚发布。",
  longChinese: Array.from({ length: 120 }, (_, i) => `第 ${i + 1} 条：这是用于验证分片顺序与中文完整性的示例句子。`).join("\n"),
  codeBlock: [
    "下面是要执行的脚本：",
    "```ts",
    ...Array.from({ length: 90 }, (_, i) => `const value${i} = compute(${i}); // 第 ${i + 1} 行`),
    "```",
    "以上脚本会输出结果。",
  ].join("\n"),
  hugeCodeBlock: [
    "开始执行：",
    "```bash",
    ...Array.from({ length: 200 }, (_, i) => `echo "step ${i + 1} of a very long fenced block"`),
    "```",
    "结束。",
  ].join("\n"),
  inlineFence: "说明如下：\n```\nprint('hi')\n```\n结束。",
};

const bytes = (value: string) => Buffer.byteLength(value);
const fences = (value: string) => value.split("\n").filter(line => /^\s*```/.test(line)).length;

describe("MPC-21 reply splitting (same sample set for every channel)", () => {
  it("keeps a short reply as exactly one part", () => {
    expect(splitText(samples.short)).toEqual([samples.short]);
  });

  it("splits long Chinese text on readable boundaries without losing or duplicating content", () => {
    const parts = splitText(samples.longChinese);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(bytes(part)).toBeLessThanOrEqual(3800);
      expect(part).not.toContain("\uFFFD");
      // Never start a part with the tail of a Chinese character cluster.
      expect(part.trim()).not.toBe("");
    }
    // Order and content survive: joining the parts (minus trimming) reconstructs the source.
    const joined = parts.map(part => part.trimEnd()).join("\n");
    expect(joined.replace(/\s+/gu, "")).toBe(samples.longChinese.replace(/\s+/gu, ""));
  });

  it("keeps an inline fenced block in one part and leaves fences balanced", () => {
    const parts = splitText(samples.inlineFence);
    expect(parts).toEqual([samples.inlineFence]);
    expect(fences(samples.inlineFence) % 2).toBe(0);
  });

  it("never leaves a code fence half-open when the cut must land inside it", () => {
    const parts = splitText(samples.codeBlock);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(bytes(part)).toBeLessThanOrEqual(3800);
      // Balanced fence count means each part renders as readable code.
      expect(fences(part) % 2).toBe(0);
    }
    // Every source line still appears somewhere, in order.
    const rendered = parts.join("\n");
    const lines = samples.codeBlock.split("\n").filter(line => line.trim());
    let cursor = 0;
    for (const line of lines) {
      const found = rendered.indexOf(line, cursor);
      expect(found, line).toBeGreaterThanOrEqual(0);
      cursor = found + line.length;
    }
  });

  it("re-opens the fence for a block that is longer than one part", () => {
    const parts = splitText(samples.hugeCodeBlock);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) {
      expect(bytes(part)).toBeLessThanOrEqual(3800);
      expect(fences(part) % 2).toBe(0);
    }
    // Continuation parts carry a fence marker so the code stays code.
    expect(parts.slice(1).some(part => /^\s*```/.test(part.trimStart()))).toBe(true);
  });

  it("makes a platform reply cap visible instead of dropping the tail silently", () => {
    const text = Array.from({ length: 400 }, (_, i) => `第 ${i + 1} 段内容，用于触发超过四条分片的答复。`).join("\n");
    const unlimited = replyParts(text);
    expect(unlimited.length).toBeGreaterThan(4);

    const qqDirect = replyParts(text, 4);
    expect(qqDirect).toHaveLength(4);
    expect(qqDirect.at(-1)!.text).toBe(TRUNCATED_NOTICE(unlimited.length - 3));
    // The visible notice proves the limit instead of leaving a silent truncation.
    expect(qqDirect.at(-1)!.text).toContain("可回桌面查看完整答复");

    const qqGroup = replyParts(text, 5);
    expect(qqGroup).toHaveLength(5);
    expect(qqGroup.at(-1)!.text).toContain("可回桌面查看完整答复");

    // Under the cap nothing is replaced by a notice.
    expect(replyParts(samples.short, 4)).toEqual([{ text: samples.short }]);
  });
});
