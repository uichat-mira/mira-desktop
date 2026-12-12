/** Disposable Office runtime smoke through current Harness exact-input approval. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import AdmZip from "adm-zip";
import { createInvocationInputHash } from "../src/agent/approval-fingerprint";
import { executeHarnessInvocation } from "../src/harness/invocations";
import { createHarnessEnvironmentSnapshot } from "../src/harness/environment";
import { reconcileWenshuOfficeHarnessCapabilities } from "../src/harness/wenshu-office-capability";
import { createTimestampedTestArtifactPath } from "../src/test-support/artifacts";
import { getWenshuCapabilityPackStatus } from "../src/microapps/office-suite/capability-pack";

async function main() {
  const pack = await getWenshuCapabilityPackStatus();
  assert.ok(pack.installed, "Managed Python pack must already be installed");
  const workspace = createTimestampedTestArtifactPath("workspace", "wenshu-docx-pdf");
  fs.mkdirSync(workspace, { recursive: true });
  process.env.MIRA_SKILLS_ROOT=path.resolve("src/skills");
  reconcileWenshuOfficeHarnessCapabilities();
  const environment=createHarnessEnvironmentSnapshot({workspace:{rootPath:workspace,source:"managed"}});
  const hash = (name: string) => createHash("sha256").update(fs.readFileSync(path.join(workspace, name))).digest("hex");
  const evidence: Record<string, unknown> = {};
  const call = async (runtimeId: "office_document" | "office_pdf", args: Record<string, unknown>, approved = true) => {
    const result=await executeHarnessInvocation({toolId:runtimeId,args,environment,
      approvedInvocations:approved?[{toolId:runtimeId,inputHash:createInvocationInputHash(args)}]:[]});
    assert.equal(result.status,approved||args.operation==="extract_text"||args.operation==="meta_get"?"completed":"awaiting_approval",JSON.stringify(result.error??result.result));
    evidence[runtimeId + ":" + args.operation + ":" + (args.outputPath ?? args.inputPath ?? "")] = {
      status: result.status, artifactCount: result.artifacts?.length, result: result.result,
    };
    return result;
  };
  const doc = { operation: "create", outputPath: "source.docx", title: "Contract review",
    paragraphs: [{ text: "Original payment clause", style: "body" }] };
  assert.equal((await call("office_document", doc, false)).status, "awaiting_approval");
  assert.ok(!fs.existsSync(path.join(workspace, "source.docx")));
  await call("office_document", doc);
  const beforeDoc = hash("source.docx");
  await call("office_document", { operation: "review", inputPath: "source.docx", outputPath: "reviewed.docx",
    targetText: "Original payment clause", commentText: "Confirm payment date", replacementText: "Revised payment clause" });
  assert.equal(hash("source.docx"), beforeDoc);
  const review = new AdmZip(path.join(workspace, "reviewed.docx"));
  assert.match(review.readAsText("word/comments.xml"), /Confirm payment date/);
  assert.match(review.readAsText("word/document.xml"), /<w:ins /);
  assert.match(review.readAsText("word/document.xml"), /<w:del /);

  const spec = { title: "WenShu PDF validation", pageNumbers: true,
    blocks: [{ type: "heading1", text: "First section" }, { type: "paragraph", text: "Verification marker ALPHA-0912" },
      { type: "table", rows: [["Item", "Status"], ["Contract", "Ready"]] },
      { type: "pageBreak" }, { type: "heading1", text: "Second section" }, { type: "paragraph", text: "Verification marker BETA-0912" }] };
  const pdf = { operation: "create", outputPath: "report.pdf", spec };
  assert.equal((await call("office_pdf", pdf, false)).status, "awaiting_approval");
  assert.ok(!fs.existsSync(path.join(workspace, "report.pdf")));
  await call("office_pdf", pdf);
  const originalPdf = hash("report.pdf");
  const extracted = await call("office_pdf", { operation: "extract_text", inputPath: "report.pdf" }, false);
  assert.match(JSON.stringify(extracted.result), /ALPHA-0912/);
  assert.match(JSON.stringify(extracted.result), /BETA-0912/);
  await call("office_pdf", { operation: "split", inputPath: "report.pdf", outputDir: "split" });
  const split = fs.readdirSync(path.join(workspace, "split")).filter(n => n.endsWith(".pdf")).sort();
  assert.equal(split.length, 2);
  await call("office_pdf", { operation: "merge", inputPaths: split.map(n => "split/" + n), outputPath: "merged.pdf" });
  await call("office_pdf", { operation: "rotate", inputPath: "merged.pdf", outputPath: "rotated.pdf", degrees: 90, pages: "1" });
  await call("office_pdf", { operation: "meta_set", inputPath: "merged.pdf", outputPath: "metadata.pdf", data: { Title: "Verified metadata" } });
  const meta = await call("office_pdf", { operation: "meta_get", inputPath: "metadata.pdf" }, false);
  assert.match(JSON.stringify(meta.result), /Verified metadata/);
  assert.equal(hash("report.pdf"), originalPdf);
  fs.writeFileSync(path.join(workspace, "source.md"), "# Markdown verification\n\nMARKDOWN-0912\n");
  await call("office_pdf", { operation: "md2pdf", inputPath: "source.md", outputPath: "markdown.pdf" });
  const markdown = await call("office_pdf", { operation: "extract_text", inputPath: "markdown.pdf" }, false);
  assert.match(JSON.stringify(markdown.result), /MARKDOWN-0912/);
  const report = { pass: true, workspace, node: process.version, python: pack.python,
    pack: pack.version, sourceDocxHash: beforeDoc, sourcePdfHash: originalPdf, evidence };
  fs.writeFileSync(path.join(workspace, "evidence.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ pass: true, workspace, pack: pack.version, node: process.version, operationCount: Object.keys(evidence).length }));
}

main().catch(error => { console.error(error); process.exitCode = 1; });
