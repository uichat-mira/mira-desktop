// @vitest-environment jsdom
import {fireEvent,render,screen,waitFor} from "@testing-library/react";
import {afterEach,expect,test,vi} from "vitest";
import "@/shared/i18n";
import {WorkspaceReferenceLink} from "./WorkspaceReferenceLink";
import {WorkbenchRuntime} from "@/app/workbench/runtime";
import {WorkbenchRuntimeProvider} from "@/app/workbench/react";
import {registerWorkspaceFiles,WORKSPACE_FILES_DEFINITION_ID,workspaceFileAddress} from "@/features/workspace-files/WorkspaceFilesSurface";

const mocks=vi.hoisted(()=>({get:vi.fn(),desktop:vi.fn(),perform:vi.fn(),error:vi.fn()}));
vi.mock("@/shared/lib/request",()=>({get:mocks.get}));
vi.mock("@/shared/platform/desktopWorkspaceFiles",()=>({isDesktopWorkspaceFilesAvailable:mocks.desktop,performWorkspaceFileAction:mocks.perform}));
vi.mock("@/shared/ui/Message",()=>({message:{error:mocks.error}}));
afterEach(()=>vi.resetAllMocks());
const source={id:"original-message",threadId:"original-thread"};
const href="#mira-workspace/report%20one.svg";
const target={source:{threadId:source.threadId,reference:{messageId:source.id,href}},scopeKey:"a".repeat(64),relativePath:"report one.svg"};
const node={relativePath:target.relativePath,kind:"file" as const,sizeBytes:42};
function fixture(){
  const runtime=new WorkbenchRuntime();
  runtime.activateSession("chat:thread:"+source.threadId);
  registerWorkspaceFiles(runtime,true);
  const ui=(value=href)=><WorkbenchRuntimeProvider runtime={runtime}><WorkspaceReferenceLink message={source} href={value}>Report</WorkspaceReferenceLink></WorkbenchRuntimeProvider>;
  return {runtime,ui};
}
test("click resolves against the original message and opens a registered Workbench resource",async()=>{
  mocks.desktop.mockReturnValue(true);
  mocks.get.mockResolvedValue({target,node});
  const {runtime,ui}=fixture();
  render(ui());
  fireEvent.click(screen.getByRole("button",{name:"Report"}));
  await waitFor(()=>expect(runtime.active()).toMatchObject({kind:WORKSPACE_FILES_DEFINITION_ID,resourceAddress:workspaceFileAddress(target)}));
  expect(mocks.get).toHaveBeenCalledWith("/threads/original-thread/workspace-files",{params:{messageId:source.id,href}});
  expect(runtime.store.getState().auxiliaryVisible).toBe(true);
  expect(mocks.perform).not.toHaveBeenCalled();
});
test("modifier-click saves a file directly, without opening a tab",async()=>{
  mocks.desktop.mockReturnValue(true);mocks.get.mockResolvedValue({target,node});mocks.perform.mockResolvedValue("done");
  const {runtime,ui}=fixture();
  render(ui());
  fireEvent.click(screen.getByRole("button",{name:"Report"}),{metaKey:true});
  await waitFor(()=>expect(mocks.perform).toHaveBeenCalledWith(target,"saveAs"));
  expect(runtime.active()).toBeUndefined();
});
test("a late result cannot open a file or save it in a different thread",async()=>{
  mocks.desktop.mockReturnValue(true);
  let resolve!:(value:unknown)=>void;
  mocks.get.mockImplementation(()=>new Promise(r=>resolve=r));
  const {runtime,ui}=fixture();
  render(ui());
  fireEvent.click(screen.getByRole("button",{name:"Report"}),{ctrlKey:true});
  runtime.activateSession("chat:thread:another");
  resolve({target,node});
  await waitFor(()=>expect(screen.getByRole("button",{name:"Report"})).not.toBeDisabled());
  expect(runtime.active()).toBeUndefined();
  expect(mocks.perform).not.toHaveBeenCalled();
});
test("unavailable hosts and invalid destinations do not dispatch actions",()=>{
  mocks.desktop.mockReturnValue(false);
  const {ui}=fixture();
  const {rerender}=render(ui());
  expect(screen.queryByRole("button",{name:"Report"})).toBeNull();
  mocks.desktop.mockReturnValue(true);
  rerender(ui("#mira-workspace/%2e%2e/secret"));
  expect(screen.queryByRole("button",{name:"Report"})).toBeNull();
  expect(mocks.get).not.toHaveBeenCalled();
});
