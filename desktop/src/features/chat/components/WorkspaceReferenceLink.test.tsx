// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import "@/shared/i18n";
import { WorkspaceReferenceLink } from "./WorkspaceReferenceLink";

const mocks=vi.hoisted(()=>({get:vi.fn(),desktop:vi.fn(),info:vi.fn(),error:vi.fn()}));
vi.mock("@/shared/lib/request",()=>({get:mocks.get}));
vi.mock("@/shared/platform/desktopRuntime",()=>({isDesktopShell:mocks.desktop}));
vi.mock("@/shared/ui/Message",()=>({message:{info:mocks.info,error:mocks.error}}));
afterEach(()=>vi.resetAllMocks());

const source={id:"original-message",threadId:"original-thread"};
const href="#mira-workspace/report%20one.svg";
test("click resolves against the original message, not the active workspace or a navigation URL",async()=>{
  mocks.desktop.mockReturnValue(true);
  mocks.get.mockResolvedValue({messageId:source.id,threadId:source.threadId,href,relativePath:"report one.svg",kind:"file",sizeBytes:42});
  render(<WorkspaceReferenceLink message={source} href={href}>Report</WorkspaceReferenceLink>);
  fireEvent.click(screen.getByRole("button",{name:"Report"}));
  await waitFor(()=>expect(mocks.info).toHaveBeenCalledOnce());
  expect(mocks.get).toHaveBeenCalledWith("/threads/original-thread/messages/original-message/workspace-reference",{params:{href}});
});
test("unavailable hosts and invalid destinations do not dispatch actions",()=>{
  mocks.desktop.mockReturnValue(false);
  const {rerender}=render(<WorkspaceReferenceLink message={source} href={href}>Report</WorkspaceReferenceLink>);
  expect(screen.queryByRole("button",{name:"Report"})).toBeNull();
  mocks.desktop.mockReturnValue(true);
  rerender(<WorkspaceReferenceLink message={source} href="#mira-workspace/%2e%2e/secret">Report</WorkspaceReferenceLink>);
  expect(screen.queryByRole("button",{name:"Report"})).toBeNull();
  expect(mocks.get).not.toHaveBeenCalled();
});
