// @vitest-environment jsdom
import { fireEvent,render,screen,waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {beforeEach,it,expect,vi} from "vitest";
import { MemoryReader } from "./MemoryPage";

const api=vi.hoisted(()=>({getMemoryOverview:vi.fn(),changeMemory:vi.fn(),getMemorySource:vi.fn(),previewMemoryChange:vi.fn()}));
vi.mock("@/shared/api/memory",()=>api);
vi.mock("react-i18next",()=>({useTranslation:()=>({i18n:{language:"zh-CN"}})}));
vi.mock("@/features/chat/core/runtime",()=>({useChatRuntime:vi.fn()}));
vi.mock("@/app/Layouts/WindowChromeRegion",()=>({WindowChromeRegion:()=>null}));
const note={id:"one",version:1,content:"早上喝咖啡",kind:"preference",origin:"manual",createdAt:"2026-01-01"};
const value=(records:object[])=>({enabled:false,autoRemember:false,records});
beforeEach(()=>{
  vi.resetAllMocks();
  api.getMemoryOverview.mockResolvedValue(value([note]));
});
it("starts empty, preserves a failed draft and reuses its command on retry",async()=>{
  api.getMemoryOverview.mockResolvedValue(value([]));
  api.changeMemory.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({});
  render(<MemoryReader onSource={vi.fn()}/>);
  await screen.findByText(/还没有记忆/);
  await userEvent.click(screen.getByText("记一件事"));
  await userEvent.type(screen.getByRole("textbox"),note.content);
  await userEvent.click(screen.getByText("保存"));
  expect(await screen.findByRole("alert")).toHaveTextContent("重试");
  expect(screen.getByRole("textbox")).toHaveValue(note.content);
  await userEvent.click(screen.getByText("保存"));
  expect(api.changeMemory.mock.calls[0]).toEqual(api.changeMemory.mock.calls[1]);
});
it("does not submit an outdated version or erase text after another thread edits it",async()=>{
  render(<MemoryReader onSource={vi.fn()}/>);
  await userEvent.click(await screen.findByText(note.content));
  expect(screen.getByText("由你记下")).toBeInTheDocument();
  await userEvent.click(screen.getByText("修改"));
  await userEvent.type(screen.getByRole("textbox"),"加冰");
  api.getMemoryOverview.mockResolvedValue(value([{...note,version:2,content:"改喝绿茶"}]));
  fireEvent.focus(window);
  await screen.findByText("改喝绿茶");
  expect(screen.getByRole("textbox")).toHaveValue(note.content+"加冰");
  expect(screen.getByText("保存")).toBeDisabled();
  expect(api.changeMemory).not.toHaveBeenCalled();
});
it("keeps a missing source on the page and cancels without a write",async()=>{
  api.getMemoryOverview.mockResolvedValue(value([{...note,origin:"conversation"}]));
  api.getMemorySource.mockRejectedValue(new Error("missing"));
  api.previewMemoryChange.mockResolvedValue({affected:[]});
  const jump=vi.fn();
  render(<MemoryReader onSource={jump}/>);
  await userEvent.click(await screen.findByText(note.content));
  await userEvent.click(screen.getByText("查看原话"));
  await screen.findByText("原话已不可用");
  expect(jump).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText("忘记"));
  await screen.findByText("确认忘记");
  await userEvent.click(screen.getByText("取消"));
  await waitFor(()=>expect(screen.queryByText("确认忘记")).toBeNull());
  expect(api.changeMemory).not.toHaveBeenCalled();
});
