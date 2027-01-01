import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import path from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "pi-ai-durable";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "pi-ai-durable/providers/faux";
import { expect, test } from "vitest";
import { getTestArtifactDir } from "@/test-support/artifacts";
import { openDurableCandidate, readNativeEntries } from "./session";
import { createRegistry, defineExtension, defineTool, AssistantEntry, CompactionEntry } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";

function fixture() {
  const faux = fauxProvider();
  const models = createModels();
  models.setProvider(faux.provider);
  return { faux, models, model: { provider: "faux", modelId: "faux-1" } };
}

test("native SQLite Session reopens committed entries and isolates owners", async () => {
  const storageRoot = await mkdtemp(path.join(getTestArtifactDir("durable"), "session-"));
  const { faux, models, model } = fixture();
  const options = { storageRoot, models, model, owner: { userId: 1, runId: "run" } };
  let session: Awaited<ReturnType<typeof openDurableCandidate>> | undefined;
  try {
    faux.setResponses([fauxAssistantMessage("first answer")]);
    session = await openDurableCandidate(options);
    await expect(openDurableCandidate(options)).rejects.toThrow("already open");
    const first = await session.conversation.submit({ type: "input", content: "first input", requestId: "first" }, ctx);
    expect((await first.wait(ctx)).status).toBe("done");
    const entries = (await session.conversation.context(ctx)).entries;
    expect(JSON.stringify(entries)).toContain("first answer");
    const id = session.conversation.id;
    await session.close();
    session = undefined;

    faux.setResponses([(context) => {
      expect(JSON.stringify(context.messages)).toContain("first answer");
      return fauxAssistantMessage("second answer");
    }]);
    session = await openDurableCandidate(options);
    expect(session.conversation.id).toBe(id);
    expect((await session.conversation.context(ctx)).entries).toEqual(entries);
    const second = await session.conversation.submit({ type: "input", content: "second input", requestId: "second" }, ctx);
    expect((await second.wait(ctx)).status).toBe("done");
    expect(JSON.stringify((await session.conversation.context(ctx)).entries)).toContain("second answer");
    await session.close();
    session = undefined;

    await expect(openDurableCandidate({ ...options, model: { ...model, modelId: "changed" } }))
      .rejects.toThrow("model binding changed");
    for (const owner of [{ userId: 2, runId: "run" }, { userId: 1, runId: "other" }]) {
      session = await openDurableCandidate({ ...options, owner });
      expect((await session.conversation.context(ctx)).entries).toEqual([]);
      await session.close();
      session = undefined;
    }
    await expect(openDurableCandidate({ ...options, owner: { userId: 0, runId: "run" } })).rejects.toThrow("ownership");
  } finally {
    await session?.close();
    await rm(storageRoot, { recursive: true, force: true });
  }
}, 20_000);

test("native retry wakes after transient model failure without host polling", async () => {
  const storageRoot = await mkdtemp(path.join(getTestArtifactDir("durable"), "retry-"));
  const { faux, models, model } = fixture();
  faux.setResponses([
    fauxAssistantMessage("", { stopReason: "error", errorMessage: "fetch failed" }),
    fauxAssistantMessage("recovered"),
  ]);
  const session = await openDurableCandidate({
    storageRoot, models, model, owner: { userId: 1, runId: "retry" },
    settings: { retry: { enabled: true, maxRetries: 1, baseDelayMs: 10 }, stream: { maxRetries: 0 } },
  });
  try {
    const submission = await session.conversation.submit({ type: "input", content: "retry" }, ctx);
    expect((await submission.wait(ctx)).status).toBe("done");
    expect(faux.state.callCount).toBe(2);
    expect(JSON.stringify((await session.conversation.context(ctx)).entries)).toContain("recovered");
  } finally {
    await session.close();
    await rm(storageRoot, { recursive: true, force: true });
  }
}, 20_000);

test.each([true,false])("native compaction enabled=%s preserves history and tool execution, accounts for summaries, and reopens",async enabled=>{
  const storageRoot=await mkdtemp(path.join(getTestArtifactDir("durable"),"compaction-"));
  const markerFile=path.join(storageRoot,"marker.txt");
  await writeFile(markerFile,"NATIVE-READ-RECEIPT");
  const provider=fauxProvider({provider:"compaction-fixture",models:[{id:"test",contextWindow:3000,maxTokens:512}]});
  const models=createModels();models.setProvider(provider.provider);
  const registry=createRegistry();
  let toolCalls=0, generationCalls=0, summaries=0;
  const read=defineTool({
    name:"read_marker",description:"Read the fixture marker.",parameters:obj({}),
    async execute(){toolCalls++;return {output:[{type:"text",text:await readFile(markerFile,"utf8")}]};}
  });
  const extension=defineExtension({name:"mira.test.native-compaction",tools:[read]});
  registry.install(extension);
  const reply:Parameters<typeof provider.setResponses>[0][number]=(input)=>{
    const summary=input.messages.some(m=>m.role==="system"&&typeof m.content==="string"&&m.content.includes("context summarization assistant"));
    if(summary){summaries++;return fauxAssistantMessage("SUMMARY: preserve the task goal.");}
    generationCalls++;
    if(generationCalls===1)return fauxAssistantMessage(fauxToolCall("read_marker",{},{id:"native-read"}),{stopReason:"toolUse"});
    expect(JSON.stringify(input.messages)).toContain("NATIVE-READ-RECEIPT");
    return fauxAssistantMessage("Native answer.");
  };
  provider.setResponses(Array.from({length:12},()=>reply));
  const options={
    storageRoot,owner:{userId:1,runId:"native-compaction"},models,
    model:{provider:"compaction-fixture",modelId:"test"},registry,
    settings:{compaction:{enabled,reserveTokens:512,keepRecentTokens:200,backgroundTokens:0},retry:{enabled:false}}
  };
  let session=await openDurableCandidate(options);
  try{
    const c=session.conversation;
    await c.configure({extensions:[extension]},ctx);
    for(let i=0;i<4;i++){
      const text="OLD-MARKER "+("long context information for testing compaction. ".repeat(100))+i;
      await (await c.submit({type:"write",entry:{kind:"fixture.history",model:[{role:"user",content:[{type:"text",text}],timestamp:Date.now()}]}},ctx)).wait(ctx);
      await (await c.submit({type:"write",entry:{kind:"fixture.history",model:[fauxAssistantMessage("prior answer "+i)]}},ctx)).wait(ctx);
    }
    expect((await (await c.submit({type:"input",content:"Read the marker",requestId:"read"},ctx)).wait(ctx)).status).toBe("done");
    await c.waitForIdle(ctx);
    expect(generationCalls).toBe(2);
    expect(toolCalls).toBe(1);
    expect(summaries).toBe(enabled?1:0);
    if(!enabled){
      const id=await c.compact("Keep the marker",ctx);
      const t=await session.harness.waitForTask(id,ctx);
      if(t.state.status!=="terminal"||t.state.outcome.status!=="completed")throw Error("Manual compaction failed");
      const result=t.state.outcome.result as {submissionId?:number};
      expect(result.submissionId).toBeDefined();
      expect((await (await session.harness.submission(result.submissionId!,ctx))!.wait(ctx)).status).toBe("done");
    }
    expect(summaries).toBe(1);
    const raw=await c.commit(tx=>readNativeEntries(tx,c.id),ctx);
    expect(raw.filter(e=>e.kind==="fixture.history")).toHaveLength(8);
    expect(raw.filter(CompactionEntry.is)).toHaveLength(1);
    expect((await c.context(ctx)).entries.some(CompactionEntry.is)).toBe(true);
    const responseTokens=raw.filter(AssistantEntry.is).flatMap(e=>e.model??[]).reduce((n,m)=>n+(m.role==="assistant"?m.usage.totalTokens:0),0);
    const usage=await session.harness.usage(ctx);
    expect(usage.models["compaction-fixture/test"].totalTokens).toBeGreaterThan(responseTokens);
    expect(provider.state.callCount).toBe(3);
    await session.close();
    session=await openDurableCandidate(options);
    expect(await session.conversation.commit(tx=>readNativeEntries(tx,c.id),ctx)).toEqual(raw);
    expect(await session.harness.usage(ctx)).toEqual(usage);
    expect((await session.harness.inspect(ctx)).tasks).toEqual([]);
    expect(provider.state.callCount).toBe(3);
  }finally{await session.close();await rm(storageRoot,{recursive:true,force:true});}
},20000);
