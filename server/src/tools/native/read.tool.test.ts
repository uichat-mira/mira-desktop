import { estimateTextTokens } from "pi-ai-durable/utils/estimate";
import type { ToolInvocationContext } from "../core/definitions.js";
import { toolPageBudget } from "../core/model-page.js";
import fs from "node:fs";
import path from "node:path";
import iconv from "iconv-lite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarnessEnvironmentSnapshot } from "../../harness/environment.js";
import { clearHarnessRegistry, registerTool } from "../../harness/registry.js";
import { clearWorkspaceSelection } from "../workspace.js";
import { readTool } from "./read.tool.js";
import { getHarnessLlmContentText } from "../../harness/llm-content.js";
import { executeHarnessInvocation } from "../../harness/invocations.js";
import { createInvocationInputHash } from "@/agent/approval-fingerprint.js";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts.js";

const tempRoot = createTimestampedTestArtifactPath("workspace", "universal-read-tool");

const context = (args: Record<string, unknown>): ToolInvocationContext => ({
  invocationId: "read-test",
  args,
  signal: new AbortController().signal,
  environment: createHarnessEnvironmentSnapshot(),
  pushEvent() {},
  trace: { startSpan: () => ({ spanId: "read", end() {} }) },
  addArtifact(artifact) {
    return { id: "artifact-1", ...artifact };
  },
});

describe("read tool", () => {
  beforeEach(() => {
    fs.mkdirSync(tempRoot, { recursive: true });
    process.env.UI_CHAT_WORKSPACE_ROOT = tempRoot;
    clearHarnessRegistry();
    clearWorkspaceSelection();
  });

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    delete process.env.UI_CHAT_WORKSPACE_ROOT;
    clearHarnessRegistry();
    clearWorkspaceSelection();
  });

  it("uses a small model-facing contract", () => {
    expect(readTool.definition.id).toBe("read");
    expect(readTool.definition.description).toContain("known file");
    expect(Object.keys(readTool.definition.inputSchema.properties ?? {})).toEqual([
      "path",
      "offset",
      "cursor",
      "limit",
    ]);
  });

  it.each(["wide.txt", "compact.json"])("returns whole, resumable Harness projections from %s", async file => {
    registerTool(readTool);
    const item = ("😀" + '"\\\t').repeat(7500) + "EOF";
    const line = file.endsWith(".json") ? JSON.stringify({ item }) : item;
    fs.writeFileSync(path.join(tempRoot, file), line);
    const environment = createHarnessEnvironmentSnapshot({ workspace: { rootPath: tempRoot, source: "configured" } });
    const chunks: string[] = [];
    let cursor: string | undefined;
    for (let count = 0; count < 30; count++) {
      const receipt = await executeHarnessInvocation({
        toolId: "read", args: { path: file, ...(cursor && { cursor }) }, environment,
      });
      expect(receipt.status).toBe("completed");
      expect(receipt.llmContent?.truncated).toBe(false);
      const page = JSON.parse(getHarnessLlmContentText(receipt.llmContent));
      expect(page).toEqual(receipt.result);
      expect(page.source.text.length).toBeGreaterThan(0);
      expect(page.source.text).not.toMatch(/[\ud800-\udbff]$|^[\udc00-\udfff]/);
      chunks.push(page.source.text);
      if (!page.hasMore) break;
      expect(page.nextCursor).toBeTruthy();
      expect(page.nextCursor).not.toBe(cursor);
      expect(page.nextOffset).toBeUndefined();
      cursor = page.nextCursor;
    }
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join("")).toBe(line);
    fs.writeFileSync(path.join(tempRoot, file), "changed");
    await expect(readTool.execute(context({ path: file, cursor }))).rejects.toThrow(/version/i);
  });

  it("charges the final JSON and cursor, refuses an impossible page and rejects ambiguous offsets", async () => {
    registerTool(readTool);
    const file = "budget.txt";
    fs.writeFileSync(path.join(tempRoot, file), "字".repeat(23_000));
    const environment = createHarnessEnvironmentSnapshot({ workspace: { rootPath: tempRoot, source: "configured" } });
    const read = () => executeHarnessInvocation({ toolId: "read", args: { path:file }, environment });
    const wide = await read();
    expect(Buffer.byteLength(getHarnessLlmContentText(wide.llmContent))).toBeLessThanOrEqual(50 * 1024);
    const receipt = await toolPageBudget.run({ tokens: 250 }, read);
    expect(receipt.status).toBe("completed");
    const text = getHarnessLlmContentText(receipt.llmContent);
    expect(estimateTextTokens(text)).toBeLessThanOrEqual(250);
    const page = JSON.parse(text);
    expect(page.source.text.length).toBeGreaterThan(0);
    expect(page.nextCursor).toBeTruthy();
    await expect(readTool.execute(context({ path: file, cursor: page.nextCursor, offset: 0 }))).rejects.toThrow(/instead of offset/);
    await expect(toolPageBudget.run({ tokens: 0 }, () => readTool.execute(context({ path: file })))).rejects.toThrow(/No room/);
  });

  it("reads a known file and reports continuation metadata", async () => {
    fs.writeFileSync(
      path.join(tempRoot, "large.txt"),
      Array.from({ length: 450 }, (_, index) => `line-${index + 1}`).join("\n"),
    );

    const result = await readTool.execute(context({ path: "large.txt" }));
    expect(result.structuredContent).toMatchObject({
      type: "read",
      path: "large.txt",
      offset: 0,
      limit: 400,
      returnedCount: 400,
      startLine: 1,
      endLine: 400,
      hasMore: true,
      truncated: true,
      nextOffset: 400,
    });
    expect(result.structuredContent).not.toHaveProperty("totalLines");
    const text = (result.structuredContent as { source: { text: string } }).source.text;
    expect(text).toContain("line-400");
    expect(text).not.toContain("line-401");
  });

  it("continues from offset without imposing a permanent result ceiling", async () => {
    fs.writeFileSync(
      path.join(tempRoot, "large.txt"),
      Array.from({ length: 450 }, (_, index) => `line-${index + 1}`).join("\n"),
    );

    const result = await readTool.execute(
      context({ path: "large.txt", offset: 400, limit: 100 }),
    );
    expect(result.structuredContent).toMatchObject({
      offset: 400,
      returnedCount: 50,
      totalLines: 450,
      startLine: 401,
      endLine: 450,
      hasMore: false,
      truncated: false,
    });
    const text = (result.structuredContent as { source: { text: string } }).source.text;
    expect(text).toContain("line-401");
    expect(text).toContain("line-450");
  });

  it("returns image content through canonical read without putting base64 in structuredContent", async () => {
    const pngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=";
    fs.writeFileSync(
      path.join(tempRoot, "pixel.png"),
      Buffer.from(pngBase64, "base64"),
    );

    const result = await readTool.execute(context({ path: "pixel.png" }));

    expect(result.structuredContent).toEqual({
      type: "read",
      path: "pixel.png",
      mediaType: "image",
      mimeType: "image/png",
      sizeBytes: Buffer.from(pngBase64, "base64").byteLength,
    });
    expect(JSON.stringify(result.structuredContent)).not.toContain(pngBase64);
    expect(result.content).toEqual([
      { type: "text", text: "Read image file: pixel.png" },
      {
        type: "image",
        data: pngBase64,
        mimeType: "image/png",
        filename: "pixel.png",
      },
    ]);
  });

  it("honors exact outside-path approval without changing workspace access",async()=>{
    const outside=tempRoot+"-attachment.txt";
    fs.writeFileSync(outside,"current attachment");
    try{
      await expect(readTool.execute(context({path:outside}))).rejects.toThrow(/workspace root/);
      registerTool(readTool);
      const args={path:outside};
      const environment=createHarnessEnvironmentSnapshot({workspace:{rootPath:tempRoot,source:"configured"}});
      const request={toolId:"read",args,environment};
      expect((await executeHarnessInvocation(request)).status).toBe("awaiting_approval");
      expect((await executeHarnessInvocation({...request,approvedInvocations:[
        {toolId:"read",inputHash:createInvocationInputHash({path:outside+"-other"})},
      ]})).status).toBe("awaiting_approval");
      const result=await executeHarnessInvocation({...request,approvedInvocations:[
        {toolId:"read",inputHash:createInvocationInputHash(args)},
      ]});
      expect(result.status).toBe("completed");
      expect(JSON.stringify(result)).toContain("current attachment");
    }finally{fs.rmSync(outside,{force:true});}
  });

  it("rejects image transport above Gemini's 20 MB baseline without reading it into model content", async () => {
    const target = path.join(tempRoot, "oversized.png");
    const fd = fs.openSync(target, "w");
    fs.ftruncateSync(fd, 20 * 1024 * 1024 + 1);
    fs.closeSync(fd);

    const result = await readTool.execute(context({ path: "oversized.png" }));
    expect(result.structuredContent).toMatchObject({
      type: "unsupported",
      path: "oversized.png",
      reason: "file_too_large",
      mimeType: "image/png",
      sizeBytes: 20 * 1024 * 1024 + 1,
      maxBytes: 20 * 1024 * 1024,
    });
    expect(result.content).toBeUndefined();
  });

  it("keeps SVG on the text read path like Gemini CLI", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>Mira</text></svg>';
    fs.writeFileSync(path.join(tempRoot, "diagram.svg"), svg, "utf8");

    const result = await readTool.execute(context({ path: "diagram.svg" }));
    expect(result.structuredContent).toMatchObject({
      type: "read",
      path: "diagram.svg",
      source: {
        kind: "text",
        text: svg,
      },
    });
    expect(result.content).toBeUndefined();
  });

  it("routes Office-native files out of generic read without parsing them", async () => {
    fs.writeFileSync(path.join(tempRoot, "sample.docx"), Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const result = await readTool.execute(context({ path: "sample.docx" }));
    expect(result.structuredContent).toMatchObject({
      type: "unsupported",
      path: "sample.docx",
      reason: "office_owned",
      fileType: "docx",
      suggestedConnector: "builtin~wenshu",
    });
  });

  it("decodes UTF-8 BOM and UTF-16LE text", async () => {
    fs.writeFileSync(
      path.join(tempRoot, "utf8-bom.txt"),
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("hello bom", "utf8")]),
    );
    fs.writeFileSync(
      path.join(tempRoot, "utf16.txt"),
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("你好 Mira", "utf16le")]),
    );

    const utf8 = await readTool.execute(context({ path: "utf8-bom.txt" }));
    expect(utf8.structuredContent).toMatchObject({
      source: { text: "hello bom", metadata: { encoding: "utf-8-bom" } },
    });

    const utf16 = await readTool.execute(context({ path: "utf16.txt" }));
    expect(utf16.structuredContent).toMatchObject({
      source: { text: "你好 Mira", metadata: { encoding: "utf-16le" } },
    });
  });

  it("keeps UTF-8 classification when the 64 KiB probe ends mid-character", async () => {
    const prefix = Buffer.alloc(64 * 1024 - 1, 0x61);
    fs.writeFileSync(
      path.join(tempRoot, "utf8-probe-boundary.txt"),
      Buffer.concat([prefix, Buffer.from("中\n尾", "utf8")]),
    );

    const result = await readTool.execute(
      context({ path: "utf8-probe-boundary.txt" }),
    );
    expect(result.structuredContent).toMatchObject({
      type: "read",
      source: {
        metadata: { encoding: "utf-8" },
      },
    });
    type Page = { source: { text: string }; nextCursor?: string };
    let page = result.structuredContent as Page;
    let reconstructed = page.source.text;
    for (let n = 0; page.nextCursor && n < 10; n++) {
      const next = await readTool.execute(context({ path: "utf8-probe-boundary.txt", cursor: page.nextCursor }));
      page = next.structuredContent as Page;
      reconstructed += page.source.text;
    }
    expect(reconstructed).toBe(prefix.toString() + "中\n尾");
  });

  it("does not accept a genuinely truncated UTF-8 file as valid UTF-8", async () => {
    fs.writeFileSync(
      path.join(tempRoot, "invalid-utf8.txt"),
      Buffer.from([0x61, 0xe4]),
    );

    const result = await readTool.execute(context({ path: "invalid-utf8.txt" }));
    expect(result.structuredContent).toMatchObject({
      type: "unsupported",
      path: "invalid-utf8.txt",
      reason: "unknown_encoding",
    });
  });

  it("decodes GB18030 text without mojibake", async () => {
    const expected = "这是 GBK/GB18030 编码内容，Mira 应该正确读取。";
    fs.writeFileSync(
      path.join(tempRoot, "gbk.txt"),
      iconv.encode(expected, "gb18030"),
    );

    const result = await readTool.execute(context({ path: "gbk.txt" }));
    expect(result.structuredContent).toMatchObject({
      type: "read",
      source: {
        text: expected,
        metadata: { encoding: "gb18030" },
      },
    });
  });

  it("returns a structured unsupported outcome for generic binary files", async () => {
    fs.writeFileSync(path.join(tempRoot, "blob.bin"), Buffer.from([0x00, 0x01, 0x02, 0x03]));
    const result = await readTool.execute(context({ path: "blob.bin" }));
    expect(result.structuredContent).toMatchObject({
      type: "unsupported",
      path: "blob.bin",
      reason: "binary",
    });
  });

  it("rejects invalid offset without nested selection protocol", async () => {
    fs.writeFileSync(path.join(tempRoot, "notes.txt"), "hello");
    await expect(readTool.execute(context({ path: "notes.txt", offset: -1 }))).rejects.toThrow(
      "offset must be a non-negative integer",
    );
  });
});
