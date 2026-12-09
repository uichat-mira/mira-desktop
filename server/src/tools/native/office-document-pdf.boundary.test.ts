import fs from "node:fs";
import path from "node:path";
import AdmZip from "adm-zip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInvocationInputHash } from "@/agent/approval-fingerprint";
import { createPrivateWenShuRuntimeToolBinding } from "@/skills/agent/tool-adapters";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";

let root: string;
let workspace: string;
beforeEach(() => {
  root = createTimestampedTestArtifactPath("skills", "docx-pdf-boundary");
  workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function binding(id: "office_document" | "office_pdf", args?: Record<string, unknown>) {
  const skillId = id === "office_document" ? "docx" : "pdf";
  return createPrivateWenShuRuntimeToolBinding({
    runtimeId: id,
    execution: {
      goal: "Verify a disposable domain operation",
      workspaceRoot: workspace,
      skillContext: { instruction: "", resources: [], disclosedResources: [],
        primary: { id: skillId, name: skillId, version: "1", body: "" } },
      approvedInvocations: args ? [{ toolId: id, inputHash: createInvocationInputHash(args), input: args }] : [],
    },
  });
}

async function createDoc() {
  const args = { operation: "create", outputPath: "source.docx", title: "Verification",
    paragraphs: [{ text: "Original contract clause", style: "body" }] };
  const approved = binding("office_document", args);
  expect((await binding("office_document").execute(args)).requirement?.kind).toBe("approval");
  expect(fs.existsSync(path.join(workspace, "source.docx"))).toBe(false);
  const result = await approved.execute(args);
  expect(result.artifacts?.length).toBe(1);
  return fs.readFileSync(path.join(workspace, "source.docx"));
}

describe("WenShu existing domain boundaries", () => {
  it("creates and reviews real DOCX bytes, preserves the source and records native revisions", async () => {
    const original = await createDoc();
    const args = { operation: "review", inputPath: "source.docx", outputPath: "reviewed.docx",
      targetText: "Original contract clause", commentText: "Check this clause", replacementText: "Revised contract clause" };
    const result = await binding("office_document", args).execute(args);
    expect(result.artifacts?.length).toBe(1);
    expect(fs.readFileSync(path.join(workspace, "source.docx"))).toEqual(original);
    const reviewed = new AdmZip(path.join(workspace, "reviewed.docx"));
    expect(reviewed.readAsText("word/comments.xml")).toContain("Check this clause");
    const document = reviewed.readAsText("word/document.xml");
    expect(document).toContain("<w:ins ");
    expect(document).toContain("<w:del ");
    expect(document).toContain("Revised contract clause");
  });
  it("rejects aliased source writes without altering the DOCX", async () => {
    const original = await createDoc();
    fs.linkSync(path.join(workspace, "source.docx"), path.join(workspace, "alias.docx"));
    const args = { operation: "review", inputPath: "source.docx", outputPath: "alias.docx",
      targetText: "Original contract clause", commentText: "No overwrite" };
    await expect(binding("office_document", args).execute(args)).rejects.toThrow("must not overwrite");
    expect(fs.readFileSync(path.join(workspace, "source.docx"))).toEqual(original);
  });
  it("rejects PDF merge output alias before calling Python", async () => {
    for (const file of ["a.pdf", "b.pdf"]) fs.writeFileSync(path.join(workspace, file), "fixture");
    fs.linkSync(path.join(workspace, "a.pdf"), path.join(workspace, "alias.pdf"));
    const args = { operation: "merge", inputPaths: ["a.pdf", "b.pdf"], outputPath: "alias.pdf" };
    await expect(binding("office_pdf", args).execute(args)).rejects.toThrow("must not overwrite");
    expect(fs.readFileSync(path.join(workspace, "a.pdf"), "utf8")).toBe("fixture");
  });
  it("rejects a populated PDF split destination", async () => {
    fs.writeFileSync(path.join(workspace, "a.pdf"), "fixture");
    fs.mkdirSync(path.join(workspace, "existing"));
    fs.writeFileSync(path.join(workspace, "existing", "keep.txt"), "keep");
    const args = { operation: "split", inputPath: "a.pdf", outputDir: "existing" };
    await expect(binding("office_pdf", args).execute(args)).rejects.toThrow("new or empty workspace directory");
    expect(fs.readFileSync(path.join(workspace, "existing", "keep.txt"), "utf8")).toBe("keep");
  });
  it("rejects hidden resource loads and incomplete PDF specs before execution", async () => {
    const args = { operation: "create", outputPath: "out.pdf", spec: {
      title: "Boundary", blocks: [{type:"paragraph",text:'<img src="/outside.png"/>'}]
    }};
    await expect(binding("office_pdf", args).execute(args)).rejects.toThrow("Inline PDF markup");
    expect(fs.existsSync(path.join(workspace,"out.pdf"))).toBe(false);
  });
  it.skipIf(process.platform === "win32")("rejects dangling symlink output", async () => {
    fs.symlinkSync(path.join(root,"outside.docx"), path.join(workspace,"alias.docx"));
    const args = {operation:"create",outputPath:"alias.docx",title:"No"};
    await expect(binding("office_document",args).execute(args)).rejects.toThrow("linked path");
    expect(fs.existsSync(path.join(root,"outside.docx"))).toBe(false);
  });
  it.skipIf(process.platform === "win32")("rejects linked external DOCX/PDF/image inputs", async () => {
    const original = await createDoc();
    for (const [name, bytes] of [["outside.docx", original], ["outside.pdf", Buffer.from("fixture")], ["outside.png", Buffer.from("fixture")]] as const) {
      fs.writeFileSync(path.join(root, name), bytes);
      fs.symlinkSync(path.join(root, name), path.join(workspace, name));
    }
    const doc = { operation: "review", inputPath: "outside.docx", outputPath: "out.docx", targetText: "Original contract clause", commentText: "No" };
    await expect(binding("office_document", doc).execute(doc)).rejects.toThrow("inside workspace root");
    await expect(binding("office_pdf").execute({ operation: "extract_text", inputPath: "outside.pdf" })).rejects.toThrow("inside workspace root");
    const pdf = { operation: "create", outputPath: "out.pdf", spec: {title: "Boundary", blocks: [{ type: "image", src: "outside.png" }] } };
    await expect(binding("office_pdf", pdf).execute(pdf)).rejects.toThrow("inside workspace root");
    expect(fs.existsSync(path.join(workspace, "out.pdf"))).toBe(false);
  });
});
