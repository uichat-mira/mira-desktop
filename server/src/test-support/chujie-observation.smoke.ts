// Executed only by the isolated Electron smoke runner.
import assert from "node:assert/strict";
import { initializeAuthDatabase, createLocalLoginAccessToken, verifyLocalBrowserProfileToken } from "@/db/auth.db.js";
import { initializeRoleDatabase } from "@/db/role.db.js";
import { initializeModelConfigDatabase } from "@/db/model-config.db.js";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db.js";
import { initializeThreadDatabase } from "@/db/thread.db.js";
import { userRepository } from "@/db/repositories/user.repository.js";
import { threadRepository } from "@/db/repositories/thread.repository.js";
import { withLocalChujieAuthority, resolveChujieReadiness } from "@/services/chujie-observation.service.js";
import { chujieLookTool } from "@/mcp/tools/chujie-look.tool.js";
import { registerTool } from "@/harness/registry.js";
import { executeHarnessInvocation, getHarnessInvocationModelContent } from "@/harness/invocations.js";
import { resolveHarnessToolExposure } from "@/harness/exposure.js";

async function run() {
  assert.ok(process.send && process.env.MIRA_BROWSER_SMOKE_USER_DATA && process.env.DATABASE_URL);
  initializeAuthDatabase();
  initializeRoleDatabase();
  initializeModelConfigDatabase();
  initializeKnowledgeBaseDatabase();
  initializeThreadDatabase();
  const user = userRepository.create({ username: "observation-fixture", passwordHash: "unused", role: "user", isActive: true });
  const token = createLocalLoginAccessToken({ id: user.id, username: user.username, role: "user" });
  const profileId = verifyLocalBrowserProfileToken(token);
  assert.ok(profileId);
  const thread = threadRepository.create({ userId: user.id, title: "Observe smoke", status: "active" });
  registerTool(chujieLookTool, { resolveReadiness: resolveChujieReadiness });
  assert.ok(!resolveHarnessToolExposure({source:"agent_intent"}).exposedToolIds.includes("chujie_look"));
  const go = new Promise<void>(resolve => process.once("message", () => resolve()));
  process.send({type:"smoke-ready",profileId,threadId:thread.id});
  await go;
  await withLocalChujieAuthority({token,userId:user.id,threadId:thread.id}, async () => {
    assert.ok(resolveHarnessToolExposure({source:"agent_intent"}).exposedToolIds.includes("chujie_look"));
    for (const mode of ["tabs","page","snapshot","screenshot"]) {
      const result = await executeHarnessInvocation({toolId:"chujie_look",args:{mode,...(mode === "tabs" ? {} : {tabId:"fixture-target"})},userId:user.id,threadId:thread.id});
      assert.equal(result.status,"completed", JSON.stringify(result));
      const blocks = getHarnessInvocationModelContent(result.id)?.blocks;
      const serialized = JSON.stringify(result);
      assert.ok(blocks?.length);
      assert.doesNotMatch(serialized,/mira-browser:/);
      if (mode === "tabs") assert.match(serialized,/fixture-target/);
      if (mode === "page") assert.match(serialized,/Profile fixture/);
      if (mode === "snapshot") assert.match(JSON.stringify(blocks),/Native observation fixture/);
      if (mode === "screenshot") {
        const image = blocks.find(block => block.type === "image");
        assert.ok(image && image.type === "image" && image.mimeType === "image/jpeg");
        const bytes = Buffer.from(image.data,"base64");
        assert.ok(bytes.length > 1000 && bytes[0] === 255 && bytes[1] === 216);
        assert.ok(!serialized.includes(image.data));
      }
      console.log("Native Harness observation passed:",mode);
    }
  });
  assert.equal(resolveChujieReadiness().state,"unavailable");
}
run().then(() => process.exit(0)).catch(error => {console.error(error); process.exit(1);});
