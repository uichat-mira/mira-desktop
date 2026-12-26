// @vitest-environment jsdom
import { VirtuosoMockContext } from "react-virtuoso";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { useSyncExternalStore } from "react";
import i18n from "@/shared/i18n";
import { WorkbenchRuntime } from "@/app/workbench/runtime";
import { WorkbenchRuntimeProvider } from "@/app/workbench/react";
import { WorkbenchSurfaceHost } from "@/app/workbench/WorkbenchSurfaceHost";
import { registerWorkbenchBuiltins } from "@/app/workbench/builtins";
import { UChatThreadView } from "@/shared/uchat/ui/UChatThreadView";
import type { ChatMessage, ChatMessagePart, ChatThread } from "@/shared/uchat/core";
import type { ActivityAnchor } from "@/shared/uchat/ui/durableActivityPresentation";
import type { TrajectoryBinding, TrajectoryPage, TrajectoryRow, TrajectorySignal } from "@ui-chat-mira/core/trajectory";
import { registerTrajectory, TRAJECTORY_ID } from "./TrajectorySurface";
import { TRAJECTORY_INSTANCE_ID, TrajectoryNavigationProvider, TrajectoryActivityAction, useTrajectoryNavigation } from "./navigation";
import { activityTarget, chatLocation, matchesTarget } from "./identity";

type State={activeThreadId:string;threads:Pick<ChatThread,"id"|"messages"|"history">[];runStatuses:Record<string,never>};
const state=vi.hoisted(()=>{
  let current:State={activeThreadId:"A",threads:[],runStatuses:{}};
  const listeners=new Set<()=>void>();
  return {getState:()=>current,subscribe:(listener:()=>void)=>{listeners.add(listener);return()=>listeners.delete(listener);},
    update:(next:State)=>{current=next;listeners.forEach(fn=>fn());}};
});
const api=vi.hoisted(()=>({listRuns:vi.fn(),readPage:vi.fn(),readDetail:vi.fn(),observe:vi.fn()}));
vi.mock("./api",()=>api);
const loadOlderMessages = vi.hoisted(() => vi.fn<(threadId: string) => Promise<boolean>>());
const warning = vi.hoisted(() => vi.fn());
vi.mock("@/shared/ui/Message", () => ({ message: { warning } }));
vi.mock("@/features/chat/core/runtime",()=>({
  useChatRuntime:()=>({store:state, loadOlderMessages}),
  useChatRuntimeSelector:(selector:(state:State)=>unknown)=>useSyncExternalStore(state.subscribe,()=>selector(state.getState())),
}));
vi.mock("@/app/providers/ThemeProvider",()=>({useThemePreferences:()=>({colorTheme:"warm-neutral",themeMode:"light"})}));
beforeAll(async()=>{await i18n.changeLanguage("en-US");});
afterEach(()=>{cleanup();vi.resetAllMocks();});

const tool=(taskId:number,conversationId=1):Extract<ActivityAnchor, { kind: "tool" }>=>({id:"tool:"+taskId,kind:"tool",taskId,conversationId,callId:"call-"+taskId,toolId:"read",status:"completed",
  ...(conversationId!==1?{parentConversationId:1,parentTaskId:7}:{})});
const child:ActivityAnchor={id:"child:9",kind:"child",conversationId:9,taskId:7,parentConversationId:1,parentTaskId:7,status:"completed"};
const data=(value:ActivityAnchor):ChatMessagePart=>({type:"data",name:"durable-activity",value});
const message=(threadId:string,id:string,runId:string,parts:ChatMessagePart[]):ChatMessage=>({
  threadId,id,role:"assistant",parts,createdAt:"2026-12-12T00:00:00Z",parentId:null,status:"complete",metadata:{agent:{runtime:"durable",runId,status:"completed"}}
});
const old=message("A","old-message","old-run",[data(tool(7)),data(child),data(tool(500,9)),{type:"text",id:"entry:600:0",text:"old reply"}]);
const recent=message("A","new-message","new-run",[data(tool(500)),{type:"text",id:"entry:600:0",text:"new reply"}]);
const other=message("B","other-message","other-run",[data(tool(500))]);
const row=(taskId:number,conversationId=1):TrajectoryRow=>({id:"tool:"+taskId,order:taskId,conversationId,taskId,callId:"call-"+taskId,kind:"tool",nativeTool:"read",status:"completed",
  ...(conversationId!==1?{parentConversationId:1,parentTaskId:7}:{})});
const binding=(m:ChatMessage):TrajectoryBinding=>({threadId:m.threadId,assistantMessageId:m.id,runId:(m.metadata!.agent as {runId:string}).runId});
const page=(owner:TrajectoryBinding,conversationId:number,rows:TrajectoryRow[]):TrajectoryPage=>({...owner,source:"history",conversationId,rows,reportedUsageTokens:null,usageCoverage:"reported_only"});

function Chat(){
  const current=useSyncExternalStore(state.subscribe,state.getState);
  const nav=useTrajectoryNavigation();
  return <UChatThreadView activeThreadId={current.activeThreadId} focus={nav?.focus} title="Thread"
    messages={current.threads.find(t=>t.id===current.activeThreadId)?.messages??[]}
    composer={{text:"",attachments:[]}} runStatus={{type:"idle"}} threadStatus="ready"
    capabilities={{composerActions:[],messagePresentation:{}}} placeholder="Type" isSendDisabled={false}
    onComposerTextChange={()=>{}} onComposerAttachmentsChange={()=>{}} onSend={()=>{}} onComposerAction={()=>{}}
    threadContextTags={[]} resolveAttachmentSource={s=>s} slots={{DurableActivityAction:TrajectoryActivityAction}}/>;
}
function fixture(withOutcome=false){
  const oldMessage:ChatMessage=withOutcome?{...old,parts:[...old.parts,{type:"data",name:"durable-activity",value:{id:"outcome:old-run",kind:"run_outcome",conversationId:1,status:"answered",answerEntryId:600,effectsUncertain:false}}]}:old;
  state.update({activeThreadId:"A",threads:[{id:"A",messages:[oldMessage,recent]},{id:"B",messages:[other]}],runStatuses:{}});
  const runtime=new WorkbenchRuntime();runtime.activateSession("chat:thread:A");
  registerWorkbenchBuiltins(runtime);registerTrajectory(runtime,true);
  api.listRuns.mockImplementation(async(threadId:string)=>({threadId,runs:[]}));
  api.readPage.mockImplementation(async(owner:TrajectoryBinding,conversationId:number,after?:number)=>
    page(owner,conversationId,[row((after??499)+1,conversationId)]));
  api.readDetail.mockImplementation(async(owner:TrajectoryBinding,conversationId:number,id:string)=>({...owner,
    row:row(Number(id.split(":")[1]),conversationId),arguments:{state:"available",preview:owner.runId+":"+id},
    result:{state:"available",preview:"recorded-"+owner.assistantMessageId}}));
  api.observe.mockImplementation(async(owner:TrajectoryBinding,signal:AbortSignal,onSignal:(event:TrajectorySignal)=>void)=>{
    onSignal({...owner,streamId:"s",kind:"ready"});
    await new Promise<void>(resolve=>signal.addEventListener("abort",()=>resolve(),{once:true}));
  });
  const view=render(<VirtuosoMockContext.Provider value={{viewportHeight:400,itemHeight:37}}><WorkbenchRuntimeProvider runtime={runtime}><TrajectoryNavigationProvider><WorkbenchSurfaceHost primary={<Chat/>}/></TrajectoryNavigationProvider></WorkbenchRuntimeProvider></VirtuosoMockContext.Provider>);
  const node=(messageId:string,id?:string)=>view.container.querySelector<HTMLElement>('[data-uchat-message-id="'+messageId+'"]'+(id?' [data-durable-activity-id="'+id+'"]':""))!;
  const inspect=(messageId:string,id:string)=>fireEvent.click(within(node(messageId,id)).getAllByRole("button",{name:"Inspect in trajectory"})[0]);
  const openChild=()=>fireEvent.click(within(node(old.id,child.id)).getByRole("button",{name:"Collaborator 1 · Completed"}));
  return {runtime,view,node,inspect,openChild};
}

test("native identity distinguishes same tool ID across turns and rejects foreign/stale identities",()=>{
  const target=activityTarget(old,tool(500,9))!;
  expect(target).toMatchObject({...binding(old),conversationId:9,rowId:"tool:500",order:500,taskId:500,callId:"call-500"});
  expect(activityTarget(old,tool(500))).toBeUndefined();
  expect(activityTarget(old,{...tool(500,9),callId:"wrong"})).toBeUndefined();
  expect(activityTarget(old,{...tool(500,9),parentTaskId:99})).toBeUndefined();
  expect(activityTarget(old,child)).toMatchObject({conversationId:1,rowId:"child:9",order:9});
  expect(matchesTarget(row(500,9),{...target,requestId:1})).toBe(true);
  expect(matchesTarget(row(500),{...target,requestId:1})).toBe(false);
  expect(chatLocation(recent,binding(old),row(500,9))).toBeUndefined();
  expect(chatLocation(old,binding(old),row(500,9))).toEqual({messageId:old.id,activityId:"tool:500"});
  expect(chatLocation(old,binding(old),{...row(500,9),kind:"receipt",id:"receipt:501",order:501,entryId:501})).toEqual({messageId:old.id,activityId:"tool:500"});
  expect(chatLocation(old,binding(old),{...row(500,9),callId:"different"})).toEqual({messageId:old.id});
  expect(chatLocation(old,binding(old),{id:"model:600",order:600,conversationId:1,kind:"model",status:"stop",chatTextIds:["entry:600:0"]})).toEqual({messageId:old.id,textId:"entry:600:0"});
});

test("old Child tool jumps to its exact native page and reverse focus unfolds its original activity",async()=>{
  const {runtime,node,inspect,openChild}=fixture();
  openChild();inspect(old.id,"tool:500");
  expect(await screen.findByText("old-run:tool:500")).toBeTruthy();
  expect(api.listRuns).not.toHaveBeenCalled();
  expect(api.readPage).toHaveBeenCalledWith({...binding(old),status:"completed"},9,499,expect.any(AbortSignal));
  expect(runtime.store.getState().auxiliaryGroup.instanceIds.filter(id=>id.startsWith(TRAJECTORY_ID))).toHaveLength(1);
  // Collapse the original group after the jump. Reverse navigation must unfold it.
  fireEvent.click(within(node(old.id)).getByRole("button",{name:"Activity · 3"}));
  expect(node(old.id,"tool:500")).not.toBeVisible();
  fireEvent.click(screen.getByRole("button",{name:"Locate in chat"}));
  await waitFor(()=>expect(document.activeElement).toBe(node(old.id,"tool:500")));
  expect(runtime.store.getState().auxiliaryVisible).toBe(false);
  expect(document.activeElement).not.toBe(node(recent.id,"tool:500"));
  expect(loadOlderMessages).not.toHaveBeenCalled();
  inspect(recent.id,"tool:500");
  expect(await screen.findByText("new-run:tool:500")).toBeTruthy();
  expect(api.readPage.mock.calls.at(-1)?.slice(0,3)).toEqual([{...binding(recent),status:"completed"},1,499]);
  expect(runtime.store.getState().auxiliaryGroup.instanceIds.filter(id=>id.startsWith(TRAJECTORY_ID))).toHaveLength(1);
});

test("late target read from A is aborted on B; absent target never selects a different same-name tool",async()=>{
  const {runtime,inspect,openChild}=fixture();
  let release!:(value:TrajectoryPage)=>void;
  api.readPage.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
  openChild();inspect(old.id,"tool:500");
  await waitFor(()=>expect(api.readPage).toHaveBeenCalled());
  const signal=api.readPage.mock.calls[0][3] as AbortSignal;
  act(()=>{state.update({...state.getState(),activeThreadId:"B"});runtime.activateSession("chat:thread:B");});
  inspect(other.id,"tool:500");
  expect(await screen.findByText("other-run:tool:500")).toBeTruthy();
  await act(async()=>release(page(binding(old),9,[row(500,9)])));
  expect(signal.aborted).toBe(true);
  expect(screen.queryByText("old-run:tool:500")).toBeNull();
  api.readPage.mockResolvedValue(page(binding(other),1,[row(501)]));
  inspect(other.id,"tool:500");
  expect(await screen.findByText("The original activity or response is no longer available.")).toBeTruthy();
  expect(screen.queryByText("other-run:tool:500")).toBeNull();
  expect(api.readDetail.mock.calls.every(call=>call[2]!=="tool:501")).toBe(true);
});

test("deleted message invalidates target and disables reverse navigation without guessing another turn",async()=>{
  const {runtime,inspect}=fixture();
  inspect(recent.id,"tool:500");
  expect(await screen.findByText("new-run:tool:500")).toBeTruthy();
  act(()=>state.update({...state.getState(),threads:[{id:"A",messages:[old]},{id:"B",messages:[other]}]}));
  expect(await screen.findByText("The original activity or response is no longer available.")).toBeTruthy();
  expect(screen.queryByText("new-run:tool:500")).toBeNull();
  expect(runtime.store.getState().auxiliaryVisible).toBe(true);
});

test("reverse trajectory focus reveals a completed turn's outer process and nested Child",async()=>{
  const {node,inspect,openChild}=fixture(true);
  const header=within(node(old.id)).getByRole("button",{name:"Task completed"});
  expect(header).toHaveAttribute("aria-expanded","false");
  fireEvent.click(header);
  openChild();
  inspect(old.id,"tool:500");
  expect(await screen.findByText("old-run:tool:500")).toBeTruthy();
  fireEvent.click(within(node(old.id)).getByRole("button",{name:"Activity · 3"}));
  fireEvent.click(header);
  expect(header).toHaveAttribute("aria-expanded","false");
  fireEvent.click(screen.getByRole("button",{name:"Locate in chat"}));
  await waitFor(()=>expect(document.activeElement).toBe(node(old.id,"tool:500")));
  expect(header).toHaveAttribute("aria-expanded","true");
  expect(node(old.id,"tool:500")).toBeVisible();
});

function historyWindow(messages: ChatMessage[], olderCount: number) {
  state.update({ ...state.getState(), threads: [
    { id: "A", messages, history: { olderCount } },
    { id: "B", messages: [other] },
  ] });
}

async function browseHistory(olderCount = 2, messages = [recent]) {
  const app = fixture();
  api.listRuns.mockResolvedValue({ threadId: "A", runs: [
    { ...binding(old), createdAt: old.createdAt, status: "completed" },
  ] });
  api.readPage.mockResolvedValue(page(binding(old), 1, [row(7), row(500)]));
  act(() => {
    historyWindow(messages, olderCount);
    app.runtime.openSurface(TRAJECTORY_ID, { instanceId: TRAJECTORY_INSTANCE_ID });
  });
  const select = (id: string) => fireEvent.click(app.view.container.querySelector('[data-trajectory-row="' + id + '"]')!);
  await waitFor(() => expect(app.view.container.querySelector('[data-trajectory-row="tool:7"]')).toBeTruthy());
  select("tool:7");
  const button = screen.getByRole("button", { name: "Locate in chat" });
  expect(loadOlderMessages).not.toHaveBeenCalled();
  return { ...app, button, select };
}

test("browsing a historical run only pages on explicit locate and stops at the exact message", async () => {
  const { button, node, runtime } = await browseHistory(3);
  const middle = message("A", "middle", "middle-run", [data(tool(7))]);
  loadOlderMessages.mockImplementationOnce(async () => {
    historyWindow([middle, recent], 2);
    return true;
  }).mockImplementationOnce(async () => {
    historyWindow([old, middle, recent], 1);
    return true;
  });
  fireEvent.click(button);
  await waitFor(() => expect(document.activeElement).toBe(node(old.id, "tool:7")));
  expect(loadOlderMessages.mock.calls).toEqual([["A"], ["A"]]);
  expect(runtime.store.getState().auxiliaryVisible).toBe(false);
  expect(warning).not.toHaveBeenCalled();
});

test("absent messages without older pages and conflicting run identities never trigger reads", async () => {
  const { button } = await browseHistory(0);
  expect(button).toBeDisabled();
  act(() => historyWindow([message("A", old.id, "different-run", [data(tool(7))]), recent], 1));
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(loadOlderMessages).not.toHaveBeenCalled();
});

test("a stale run on an older page stops immediately even if more pages exist", async () => {
  const { button, runtime } = await browseHistory();
  loadOlderMessages.mockImplementationOnce(async () => {
    historyWindow([message("A", old.id, "other-run", [data(tool(7))]), recent], 1);
    return true;
  });
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeDisabled());
  expect(loadOlderMessages).toHaveBeenCalledTimes(1);
  expect(runtime.store.getState().auxiliaryVisible).toBe(true);
});

test("a failed or exhausted locate leaves the trajectory open without guessing another turn", async () => {
  const { button, runtime } = await browseHistory(1);
  loadOlderMessages.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(false)
    .mockImplementationOnce(async () => {
      historyWindow([message("A", "other-id", "unrelated", [data(tool(7))]), recent], 0);
      return true;
    });
  for (const attempt of [1, 2, 3]) {
    fireEvent.click(button);
    await waitFor(() => expect(warning).toHaveBeenCalledTimes(attempt));
    expect(runtime.store.getState().auxiliaryVisible).toBe(true);
  }
  expect(button).toBeDisabled();
  expect(loadOlderMessages).toHaveBeenCalledTimes(3);
});

test.each(["thread", "workbench", "row", "new intent"])("late history cannot take over after a change of %s", async change => {
  const { button, runtime, select, inspect } = await browseHistory();
  let finish!: (loaded: boolean) => void;
  loadOlderMessages.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(button);
  expect(loadOlderMessages).toHaveBeenCalledTimes(1);
  if (change === "thread") {
    act(() => {
      state.update({ ...state.getState(), activeThreadId: "B" });
      state.update({ ...state.getState(), activeThreadId: "A" });
    });
  } else if (change === "workbench") {
    act(() => {
      runtime.setAuxiliaryVisible(false);
      runtime.setAuxiliaryVisible(true);
    });
  } else if (change === "row") {
    select("tool:500");
  } else {
    inspect(recent.id, "tool:500");
  }
  await act(async () => {
    historyWindow([old, recent], 1);
    finish(true);
  });
  expect(runtime.store.getState().auxiliaryVisible).toBe(true);
  expect(warning).not.toHaveBeenCalled();
  expect(loadOlderMessages).toHaveBeenCalledTimes(1);
});
