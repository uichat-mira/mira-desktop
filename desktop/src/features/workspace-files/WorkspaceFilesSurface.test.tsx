// @vitest-environment jsdom
import {act,fireEvent,render,screen,waitFor} from "@testing-library/react";
import {afterEach,beforeAll,expect,test,vi} from "vitest";
import "@/shared/i18n";
import i18n from "@/shared/i18n";
import {createLocalWorkbenchRecovery} from "@/app/workbench/recovery";
import {WorkbenchRuntime} from "@/app/workbench/runtime";
import {WorkbenchRuntimeProvider} from "@/app/workbench/react";
import {WorkbenchSurfaceHost} from "@/app/workbench/WorkbenchSurfaceHost";
import {registerWorkspaceFiles,openWorkspaceFileSurface,workspaceFileAddress,parseWorkspaceFileAddress,WORKSPACE_FILES_DEFINITION_ID} from "./WorkspaceFilesSurface";
import type {WorkspaceFileTarget,WorkspaceFileNode} from "@ui-chat-mira/core";

const mocks=vi.hoisted(()=>({read:vi.fn(),perform:vi.fn(),draft:vi.fn()}));
vi.mock("@/shared/api/workspaceFiles",()=>({readWorkspaceFiles:mocks.read,reviewSkillDraft:mocks.draft}));
vi.mock("@/shared/platform/desktopWorkspaceFiles",()=>({isDesktopWorkspaceFilesAvailable:()=>true,performWorkspaceFileAction:mocks.perform}));
beforeAll(async()=>{await i18n.changeLanguage("en-US");});
afterEach(()=>vi.resetAllMocks());
const source={threadId:"t",reference:{messageId:"m",href:"#mira-workspace/output/note.txt"}};
const scopeKey="b".repeat(64);
const target:WorkspaceFileTarget={source,scopeKey,relativePath:"output/note.txt"};
const directory=(relativePath:string):WorkspaceFileNode=>({relativePath,kind:"directory"});
const file=(relativePath:string):WorkspaceFileNode=>({relativePath,kind:"file"});
function fixture(){
  const runtime=new WorkbenchRuntime();
  runtime.activateSession("chat:thread:t");
  registerWorkspaceFiles(runtime,true);
  mocks.read.mockImplementation(async (source,options={})=>{
    const relativePath=options.relativePath??".";
    const isDir=[".","output","output/child"].includes(relativePath);
    const target={source,scopeKey,relativePath};
    const node=isDir?directory(relativePath):file(relativePath);
    if(options.view==="children")return {target,node,entries:relativePath==="."?[directory("output")]:relativePath==="output"?[directory("output/child"),file("output/note.txt"),file("output/other.bin")]:[file("output/child/inside.txt")]};
    return {target,node,...(!isDir?{preview:relativePath.endsWith(".bin")?{kind:"unsupported"}:{kind:"text",text:"verified file text"}}:{})};
  });
  return runtime;
}
test("provider registers a launcher and restores only its validated resource identity",()=>{
  const runtime=fixture();
  expect(runtime.getLauncherDefinitions().map(d=>d.id)).toContain(WORKSPACE_FILES_DEFINITION_ID);
  expect(parseWorkspaceFileAddress(workspaceFileAddress(target))).toEqual(target);
  expect(parseWorkspaceFileAddress(workspaceFileAddress({...target,relativePath:"../outside"}))).toBeNull();
  expect(openWorkspaceFileSurface(runtime,target)).toBe(true);
  const instance=runtime.store.getState().instances[runtime.active()!.id];
  const definition=runtime.getSurfaceDefinition(WORKSPACE_FILES_DEFINITION_ID)!;
  const checkpoint=definition.recovery!.capture(instance);
  expect(definition.recovery!.restore(checkpoint)).toEqual({resourceAddress:workspaceFileAddress(target)});
  expect(definition.recovery!.manual).toBe(true);
  runtime.activateSession("chat:thread:other");
  expect(openWorkspaceFileSurface(runtime,target)).toBe(false);
});
test("linked files expand ancestors, preview through scoped API, browse lazily, and retain native actions for unsupported files",async()=>{
  const runtime=fixture();
  openWorkspaceFileSurface(runtime,target);
  render(<WorkbenchRuntimeProvider runtime={runtime}><WorkbenchSurfaceHost primary={<div>Chat</div>}/></WorkbenchRuntimeProvider>);
  expect(await screen.findByText("verified file text")).toBeTruthy();
  await screen.findByRole("button",{name:"other.bin"});
  const preview=document.querySelector("[data-workspace-file-preview]")!;
  const tree=document.querySelector("[data-workspace-file-tree]")!;
  expect(preview.nextElementSibling).toBe(tree);
  const toggle=screen.getByRole("button",{name:"Toggle file tree"});
  fireEvent.click(toggle);
  expect(document.querySelector("[data-workspace-file-tree]")).toBeNull();
  expect(screen.getByText("verified file text")).toBeTruthy();
  fireEvent.click(toggle);
  await screen.findByRole("button",{name:"other.bin"});
  expect(mocks.read.mock.calls.some(([,o])=>o.relativePath==="output/child")).toBe(false);
  fireEvent.click(screen.getByRole("button",{name:"child"}));
  expect(await screen.findByRole("button",{name:"inside.txt"})).toBeTruthy();
  fireEvent.click(await screen.findByRole("button",{name:"other.bin"}));
  expect(await screen.findByText(/Cannot preview this file/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button",{name:"Open with default app"}));
  await waitFor(()=>expect(mocks.perform).toHaveBeenCalledWith({...target,relativePath:"output/other.bin"},"open"));
  expect(runtime.active()?.resourceAddress).toBe(workspaceFileAddress({...target,relativePath:"output/other.bin"}));
});

test("opening a directory expands its children without preventing later manual collapse",async()=>{
  const runtime=fixture();
  openWorkspaceFileSurface(runtime,{...target,relativePath:"output/child"});
  render(<WorkbenchRuntimeProvider runtime={runtime}><WorkbenchSurfaceHost primary={<div>Chat</div>}/></WorkbenchRuntimeProvider>);
  const child=await screen.findByRole("button",{name:"child"});
  expect(await screen.findByRole("button",{name:"inside.txt"})).toBeTruthy();
  fireEvent.click(child);
  await waitFor(()=>expect(screen.queryByRole("button",{name:"inside.txt"})).toBeNull());
});

test("skill draft review shows changes, cancellation never saves and confirmation sends the reviewed revision",async()=>{
  const runtime=fixture();
  const draft={...target,relativePath:"skill-drafts/budget-review/SKILL.md"};
  openWorkspaceFileSurface(runtime,draft);
  mocks.draft.mockResolvedValue({id:"budget-review",updating:true,revision:"revision-a",changes:[
    {file:"references/checklist.md",diff:"-Check only totals\n+Verify the original",text:"Verify the original"},
  ]});
  render(<WorkbenchRuntimeProvider runtime={runtime}><WorkbenchSurfaceHost primary={<div>Chat</div>}/></WorkbenchRuntimeProvider>);
  const review=await screen.findByRole("button",{name:"Review skill"});
  fireEvent.click(review);
  await screen.findByText("+Verify the original");
  fireEvent.click(screen.getByRole("button",{name:"Cancel"}));
  expect(mocks.draft).toHaveBeenCalledTimes(1);
  expect(mocks.draft).toHaveBeenCalledWith(draft,undefined);
  fireEvent.click(review);
  const update=await screen.findByRole("button",{name:"Update skill"});
  mocks.draft.mockResolvedValueOnce({saved:true,id:"budget-review"});
  fireEvent.click(update);
  await waitFor(()=>expect(mocks.draft).toHaveBeenLastCalledWith(draft,"revision-a"));
});

test("restores only the selected visible file through its original scoped read",async()=>{
  const recovery=createLocalWorkbenchRecovery(localStorage,"files-audit",id=>id==="chat:thread:t");
  const seed=new WorkbenchRuntime(recovery);
  registerWorkspaceFiles(seed,true);
  seed.activateSession("chat:thread:t");
  openWorkspaceFileSurface(seed,{...target,relativePath:"output/other.bin"});
  const other=seed.active()!.id;
  openWorkspaceFileSurface(seed,target);
  seed.dispose();
  const runtime=new WorkbenchRuntime(recovery);
  registerWorkspaceFiles(runtime,true);
  runtime.activateSession("chat:thread:t");
  mocks.read.mockResolvedValue({target,node:file(target.relativePath),preview:{kind:"text",text:"restored text"}});
  const hidden=vi.spyOn(document,"hidden","get").mockReturnValue(true);
  try {
    render(<WorkbenchRuntimeProvider runtime={runtime}><WorkbenchSurfaceHost primary={<div>Chat</div>}/></WorkbenchRuntimeProvider>);
    expect(mocks.read).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    act(()=>{document.dispatchEvent(new Event("visibilitychange"));});
    expect(await screen.findByText("restored text")).toBeVisible();
    expect(mocks.read).toHaveBeenCalledWith(source,{scopeKey,relativePath:target.relativePath,view:"preview"});
    expect(mocks.read.mock.calls.filter(([,o])=>o.view==="preview")).toHaveLength(1);
    expect(runtime.store.getState().instances[other].dormant).toBe(true);
    expect(mocks.perform).not.toHaveBeenCalled();
  } finally {
    hidden.mockRestore();
    recovery.remove("chat:thread:t");
  }
});
