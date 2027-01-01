// Executed only by the isolated Electron smoke runner.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import { initializeAuthDatabase, createLocalLoginAccessToken, verifyLocalBrowserProfileToken } from "@/db/auth.db.js";
import { initializeRoleDatabase } from "@/db/role.db.js";
import { initializeModelConfigDatabase } from "@/db/model-config.db.js";
import { initializeKnowledgeBaseDatabase } from "@/db/knowledge-base.db.js";
import { initializeThreadDatabase } from "@/db/thread.db.js";
import { userRepository } from "@/db/repositories/user.repository.js";
import { threadRepository } from "@/db/repositories/thread.repository.js";
import { withLocalChujieAuthority, resolveChujieReadiness } from "@/services/chujie-observation.service.js";
import { chujieActTool } from "@/tools/native/chujie-act.tool.js";
import { chujieLookTool } from "@/tools/native/chujie-look.tool.js";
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
  registerTool(chujieActTool, { resolveReadiness: resolveChujieReadiness });
  assert.ok(!resolveHarnessToolExposure({source:"agent_intent"}).exposedToolIds.includes("chujie_look"));
  const go = new Promise<void>(resolve => process.once("message", () => resolve()));
  process.send({type:"smoke-ready",profileId,threadId:thread.id});
  await go;
  await withLocalChujieAuthority({token,userId:user.id,threadId:thread.id}, async () => {
    assert.ok(resolveHarnessToolExposure({source:"agent_intent"}).exposedToolIds.includes("chujie_look"));
    if (process.env.MIRA_BROWSER_SMOKE_PHASE !== "interact") {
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
        const stored=(result.result as {screenshot:{path:string}}).screenshot.path;
        assert.deepEqual(await readFile(stored),bytes);
      }
      console.log("Native Harness observation passed:",mode);
      }
      return;
    }
    const invoke = async (toolId:string,args:Record<string,unknown>) => {
      const result = await executeHarnessInvocation({toolId,args,userId:user.id,threadId:thread.id});
      assert.equal(result.status,"completed",JSON.stringify(result));
      return result.result as Record<string,any>;
    };
    const snapshot = () => invoke("chujie_look",{mode:"snapshot",tabId:"fixture-target"});
    const act = (action:Record<string,unknown>) => invoke("chujie_act",{tabId:"fixture-target",action});
    const ref = (page:Record<string,any>,name:string) => {
      const matches=page.elements.filter((e:{name:string})=>e.name===name);
      const result=(matches.find((e:{role:string})=>["textbox","searchbox","combobox","spinbutton","button","link"].includes(e.role))??matches[0])?.ref;
      assert.ok(result,name); return result;
    };
    const tabs=await invoke("chujie_look",{mode:"tabs"});
    assert.deepEqual(tabs.tabs.map((tab:{id:string})=>tab.id),["fixture-target","fixture-other"]);
    const otherPage=await invoke("chujie_look",{mode:"snapshot",tabId:"fixture-other"});
    const first = await snapshot();
    const crossTab=await invoke("chujie_act",{tabId:"fixture-other",action:{kind:"click",ref:ref(first,"Continue")}});
    assert.equal(crossTab.reason,"stale_snapshot");
    const otherResult=await invoke("chujie_act",{tabId:"fixture-other",action:{kind:"fill",ref:ref(otherPage,"Query fixture"),value:"OTHER-TAB"}});
    assert.equal(otherResult.outcome,"dispatched",JSON.stringify(otherResult));
    assert.match((await invoke("chujie_look",{mode:"snapshot",tabId:"fixture-other"})).text,/Entered: OTHER-TAB/);
    assert.doesNotMatch((await snapshot()).text,/OTHER-TAB/);
    // An actual maxlength restriction must not become a successful fill.
    const limitedPage=await snapshot();
    const limited=await executeHarnessInvocation({toolId:"chujie_act",args:{tabId:"fixture-target",action:{kind:"fill",ref:ref(limitedPage,"Limited fixture"),value:"TOO-LONG"}},userId:user.id,threadId:thread.id});
    assert.equal(limited.status,"completed",JSON.stringify(limited));
    assert.equal(limited.toolIsError,true,JSON.stringify(limited));
    assert.equal((limited.result as Record<string,unknown>).valueConfirmed,false);
    const current=await snapshot();
    const inputRef = ref(current,"Query fixture");
    const oldButton = ref(current,"Continue");
    assert.equal((await act({kind:"fill",ref:inputRef,value:"P52-fixture"})).outcome,"dispatched");
    assert.equal((await act({kind:"click",ref:oldButton})).reason,"stale_snapshot");
    const filled = await snapshot();
    assert.match(filled.text,/Entered: P52-fixture/);
    assert.equal((await act({kind:"click",ref:ref(filled,"Continue")})).outcome,"dispatched");
    const applied = await snapshot();
    assert.match(applied.text,/Applied: P52-fixture/);
    const scroll = await act({kind:"scroll",x:Math.floor(applied.viewport.width/2),y:Math.floor(applied.viewport.height/2),deltaX:0,deltaY:500});
    assert.equal(scroll.outcome,"dispatched",JSON.stringify(scroll));
    let scrolled = await snapshot();
    for(let i=0;i<10 && scrolled.viewport.scrollY<450;i++){await new Promise(r=>setTimeout(r,50));scrolled=await snapshot();}
    assert.ok(scrolled.viewport.scrollY >= 450, JSON.stringify(scrolled.viewport));
    assert.equal((await act({kind:"click",ref:ref(scrolled,"Next fixture")})).outcome,"dispatched");
    assert.equal((await act({kind:"click",ref:ref(scrolled,"Next fixture")})).reason,"stale_snapshot");
    const destination = await snapshot();
    assert.match(destination.text,/Navigation complete/);
    assert.equal((await act({kind:"navigate",url:first.url})).outcome,"dispatched");
    assert.match((await snapshot()).text,/Native observation fixture/);
    assert.equal((await act({kind:"navigate",url:"file:///tmp/not-allowed"})).reason,"navigation_blocked");
    const beforePopup=await snapshot();
    const popup=await act({kind:"click",ref:ref(beforePopup,"Popup fixture")});
    assert.equal(popup.outcome,"dispatched",JSON.stringify(popup));
    assert.deepEqual(popup.popupRequests,[{reason:"background_popup_denied",url:new URL("/interact-next",first.url).href}]);
    assert.equal((await snapshot()).url,first.url);
    const post=await act({kind:"click",ref:ref(await snapshot(),"Post popup fixture")});
    assert.deepEqual(post.popupRequests,[{reason:"popup_post_unsupported"}]);
    assert.doesNotMatch(JSON.stringify(post),/popup-post-private/);
    assert.equal((await snapshot()).url,first.url);
    console.log("Native Harness Interact passed: fill / click / stale ref / scroll / link navigation / explicit navigation / blocked scheme / background GET and POST popup receipts");
  });
  assert.equal(resolveChujieReadiness().state,"unavailable");
}
run().then(() => process.exit(0)).catch(error => {console.error(error); process.exit(1);});
