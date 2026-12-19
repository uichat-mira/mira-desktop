import fs from "node:fs";
import path from "node:path";
import AdmZip from "adm-zip";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createInvocationInputHash } from "@/agent/approval-fingerprint";
import { executeHarnessInvocation } from "@/harness/invocations";
import { registerTool, clearHarnessRegistry } from "@/harness/registry";
import { createHarnessEnvironmentSnapshot } from "@/harness/environment";
import { officeDocumentTool } from "./office-document.tool";
import { officePdfTool } from "./office-pdf.tool";
import { createTimestampedTestArtifactPath } from "@/test-support/artifacts";

let root: string;
let workspace: string;
beforeEach(() => {
  root = createTimestampedTestArtifactPath("skills", "docx-pdf-boundary");
  workspace = path.join(root, "workspace");
  fs.mkdirSync(workspace, { recursive: true });
  clearHarnessRegistry();registerTool(officeDocumentTool);registerTool(officePdfTool);
});
afterEach(() => {clearHarnessRegistry();fs.rmSync(root, { recursive: true, force: true });});

function call(toolId: "office_document" | "office_pdf",args:Record<string,unknown>,approved=true) {
  return executeHarnessInvocation({toolId,args,environment:createHarnessEnvironmentSnapshot({workspace:{rootPath:workspace,source:"selected"}}),
    approvedInvocations:approved?[{toolId,inputHash:createInvocationInputHash(args)}]:[]});
}
async function failed(toolId: "office_document" | "office_pdf",args:Record<string,unknown>,message:string) {
  const r=await call(toolId,args);
  expect(r.status).toBe("failed");expect(r.error?.message).toContain(message);
}

async function createDoc() {
  const args = { operation: "create", outputPath: "source.docx", title: "Verification",
    paragraphs: [{ text: "Original contract clause", style: "body" }] };
  expect((await call("office_document",args,false)).status).toBe("awaiting_approval");
  expect(fs.existsSync(path.join(workspace, "source.docx"))).toBe(false);
  const result = await call("office_document",args);
  expect(result.status).toBe("completed");
    expect(result.artifacts?.length).toBe(1);
  return fs.readFileSync(path.join(workspace, "source.docx"));
}

describe("WenShu existing domain boundaries", () => {
  it("creates and reviews real DOCX bytes, preserves the source and records native revisions", async () => {
    const original = await createDoc();
    const args = { operation: "review", inputPath: "source.docx", outputPath: "reviewed.docx",
      targetText: "Original contract clause", commentText: "Check this clause", replacementText: "Revised contract clause" };
    const result = await call("office_document",args);
    expect(result.status).toBe("completed");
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
    await failed("office_document",args,"must not overwrite");
    expect(fs.readFileSync(path.join(workspace, "source.docx"))).toEqual(original);
  });
  it("rejects PDF merge output alias before calling Python", async () => {
    for (const file of ["a.pdf", "b.pdf"]) fs.writeFileSync(path.join(workspace, file), "fixture");
    fs.linkSync(path.join(workspace, "a.pdf"), path.join(workspace, "alias.pdf"));
    const args = { operation: "merge", inputPaths: ["a.pdf", "b.pdf"], outputPath: "alias.pdf" };
    await failed("office_pdf",args,"must not overwrite");
    expect(fs.readFileSync(path.join(workspace, "a.pdf"), "utf8")).toBe("fixture");
  });
  it("rejects a populated PDF split destination", async () => {
    fs.writeFileSync(path.join(workspace, "a.pdf"), "fixture");
    fs.mkdirSync(path.join(workspace, "existing"));
    fs.writeFileSync(path.join(workspace, "existing", "keep.txt"), "keep");
    const args = { operation: "split", inputPath: "a.pdf", outputDir: "existing" };
    await failed("office_pdf",args,"new or empty workspace directory");
    expect(fs.readFileSync(path.join(workspace, "existing", "keep.txt"), "utf8")).toBe("keep");
  });
  it("rejects hidden resource loads and incomplete PDF specs before execution", async () => {
    const args = { operation: "create", outputPath: "out.pdf", spec: {
      title: "Boundary", blocks: [{type:"paragraph",text:'<img src="/outside.png"/>'}]
    }};
    await failed("office_pdf",args,"Inline PDF markup");
    expect(fs.existsSync(path.join(workspace,"out.pdf"))).toBe(false);
  });
  it.skipIf(process.platform === "win32")("rejects dangling symlink output", async () => {
    fs.symlinkSync(path.join(root,"outside.docx"), path.join(workspace,"alias.docx"));
    const args = {operation:"create",outputPath:"alias.docx",title:"No"};
    await failed("office_document",args,"linked path");
    expect(fs.existsSync(path.join(root,"outside.docx"))).toBe(false);
  });
  it.skipIf(process.platform === "win32")("rejects linked external DOCX/PDF/image inputs", async () => {
    const original = await createDoc();
    for (const [name, bytes] of [["outside.docx", original], ["outside.pdf", Buffer.from("fixture")], ["outside.png", Buffer.from("fixture")]] as const) {
      fs.writeFileSync(path.join(root, name), bytes);
      fs.symlinkSync(path.join(root, name), path.join(workspace, name));
    }
    const doc = { operation: "review", inputPath: "outside.docx", outputPath: "out.docx", targetText: "Original contract clause", commentText: "No" };
    await failed("office_document",doc,"inside workspace root");
    await failed("office_pdf",{ operation: "extract_text", inputPath: "outside.pdf" },"inside workspace root");
    const pdf = { operation: "create", outputPath: "out.pdf", spec: {title: "Boundary", blocks: [{ type: "image", src: "outside.png" }] } };
    await failed("office_pdf",pdf,"inside workspace root");
    expect(fs.existsSync(path.join(workspace, "out.pdf"))).toBe(false);
  });
});
