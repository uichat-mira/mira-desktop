// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { createChatRuntimeStore } from "@/shared/uchat/core/store";
import type { ChatMessage, ChatThread } from "@/shared/uchat/core";
import { observeFirstTurnTitles } from "./thread-title-observation";

afterEach(() => vi.useRealTimers());
const first: ChatMessage = { id: "first", threadId: "A", role: "user", parts: [{type:"text",text:"Question"}], createdAt: "", parentId:null, status:"complete" };
const reply: ChatMessage = { ...first, id:"answer", role:"assistant", parentId:first.id, parts:[{type:"text",text:"Partial answer"}], status:"streaming" };

function fixture(load: Parameters<typeof observeFirstTurnTitles>[1], temporary = false) {
  vi.useFakeTimers();
  const store = createChatRuntimeStore();
  const thread: ChatThread = { id: "A", title: "新对话", metadata: { temporary }, createdAt:"", updatedAt:"", messages:[] };
  store.getState().upsertThread(thread);
  const runtime = { store, getThread:(id:string)=>store.getState().threads.find(t=>t.id===id), hasLocalRun:vi.fn(()=>true) };
  const close = observeFirstTurnTitles(runtime, load);
  store.getState().appendMessage("A",first);
  store.getState().appendMessage("A",reply);
  return { runtime,store,close };
}

test("temporary chat does not start a title lookup in recent conversations", async () => {
  const load = vi.fn(async () => []);
  const { close } = fixture(load, true);
  try {
    await vi.advanceTimersByTimeAsync(30000);
    expect(load).not.toHaveBeenCalled();
  } finally { close(); }
});

test("title arrives during streaming without replacing any message; polling stops once named",async()=>{
  const load = vi.fn(async()=>[{id:"A",title:"Generated title"}]);
  const {runtime,store,close}=fixture(load);
  try {
    const messages=runtime.getThread("A")!.messages;
    await vi.advanceTimersByTimeAsync(1000);
    expect(runtime.getThread("A")?.title).toBe("Generated title");
    expect(runtime.getThread("A")?.messages).toBe(messages);
    expect(store.getState().threads[0].messages.at(-1)?.status).toBe("streaming");
    await vi.advanceTimersByTimeAsync(30000);
    expect(load).toHaveBeenCalledTimes(1);
  } finally {close();}
});

test("title can arrive after main answer; in-flight result never replaces manual name or deleted thread",async()=>{
  let release!: (value:{id:string;title:string}[])=>void;
  const load=vi.fn(()=>new Promise<{id:string;title:string}[]>(r=>{release=r;}));
  const {runtime,store,close}=fixture(load);
  try {
    runtime.hasLocalRun.mockReturnValue(false);
    store.getState().patchMessage("A","answer",{status:"complete"});
    await vi.advanceTimersByTimeAsync(1000);
    release([{id:"A",title:"Late title"}]);await vi.advanceTimersByTimeAsync(0);
    expect(runtime.getThread("A")?.title).toBe("Late title");
    expect(runtime.getThread("A")?.messages.at(-1)?.status).toBe("complete");
  } finally {close();}
  for (const remove of [false,true]) {
    const f=fixture(load);
    try {
      await vi.advanceTimersByTimeAsync(1000);
      if(remove)f.store.getState().setThreads([]);
      else f.store.getState().upsertThread({...f.runtime.getThread("A")!,title:"Manual title"});
      release([{id:"A",title:"Stale title"}]);await vi.advanceTimersByTimeAsync(0);
      expect(f.runtime.getThread("A")?.title).toBe(remove?undefined:"Manual title");
    } finally {f.close();}
  }
});

test("metadata observation has a deadline and aborts on disposal",async()=>{
  const load=vi.fn(async()=>[{id:"A",title:"新对话"}]);
  const f=fixture(load);
  await vi.advanceTimersByTimeAsync(31000);
  const calls=load.mock.calls.length;
  expect(calls).toBeLessThanOrEqual(30);
  expect(calls).toBeGreaterThan(0);
  await vi.advanceTimersByTimeAsync(10000);
  expect(load).toHaveBeenCalledTimes(calls);
  f.close();
  const blocked=vi.fn((_signal:AbortSignal)=>new Promise<{id:string;title:string}[]>(()=>{}));
  const g=fixture(blocked);
  await vi.advanceTimersByTimeAsync(1000);
  const signal=blocked.mock.calls[0][0];
  g.close();expect(signal.aborted).toBe(true);
});


test("a summary received after the observation deadline is ignored", async () => {
  let release!: (value: {id:string;title:string}[]) => void;
  const load = vi.fn(() => new Promise<{id:string;title:string}[]>(resolve => { release = resolve; }));
  const {runtime, close} = fixture(load);
  try {
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(30000);
    release([{id:"A",title:"Expired title"}]);
    await vi.advanceTimersByTimeAsync(0);
    expect(runtime.getThread("A")?.title).toBe("新对话");
    expect(load).toHaveBeenCalledTimes(1);
  } finally { close(); }
});

test("streaming part updates do not reopen title admission for an expired first turn", async () => {
  const load = vi.fn(async () => [{id:"A",title:"新对话"}]);
  const {runtime,store,close} = fixture(load);
  try {
    await vi.advanceTimersByTimeAsync(31000);
    runtime.hasLocalRun.mockClear();
    const count = load.mock.calls.length;
    for (let i=0; i<10; i++) store.getState().appendMessagePart("A","answer",{type:"text",text:"delta"});
    await vi.advanceTimersByTimeAsync(2000);
    expect(runtime.hasLocalRun).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(count);
  } finally { close(); }
});
