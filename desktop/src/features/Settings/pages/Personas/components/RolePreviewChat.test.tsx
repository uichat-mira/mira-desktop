// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import i18n from "@/shared/i18n";
import { getPreviewModel, sendPreview, type TrialReply } from "@/shared/api/rolePreview";
import { ApiError } from "@/shared/lib/request";
import "../i18n";
import RolePreviewDrawer from "./RolePreviewDrawer";

vi.mock("@/shared/api/rolePreview", () => ({ getPreviewModel: vi.fn(), sendPreview: vi.fn() }));
vi.mock("@/app/providers/ThemeProvider", () => ({
  useThemePreferences: () => ({ colorTheme: "warm-neutral" }),
}));

const model = { modelId: "sample-main", effort: "high" };
const empty = { status: "omitted", reason: "empty" } as const;
const reply: TrialReply = {
  ...model, text: "受控端点的回复", usage: { input: 8, output: 4, totalTokens: 12 },
  coverage: {
    budgetTokens: 1200, estimatedTokens: 310,
    fields: {
      name: { status: "full" }, persona: { status: "full" }, instructions: empty, preferences: empty,
      description: empty, style: empty, constraints: empty, worldview: empty, scenario: empty, exampleDialogues: empty,
    },
  },
};
const prompt = { persona: "待发布正文", description: "", style: "", exampleDialogues: "", constraints: "", worldview: "", scenario: "" };
const props = { open: true, roleId: "one", roleName: "草稿", prompt, onClose: vi.fn() };
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const type = (value: string) => fireEvent.change(screen.getByRole("textbox"), { target: { value } });

beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage("zh-CN");
  vi.mocked(getPreviewModel).mockResolvedValue(model);
  vi.mocked(sendPreview).mockResolvedValue(reply);
});
afterEach(cleanup);

it("shows local settings without sending, only adds preferences by consent and reuses questions explicitly", async () => {
  const view = render(<RolePreviewDrawer {...props} />);
  await screen.findByText(/sample-main/);
  expect(screen.getByText(/计费/)).toBeTruthy();
  type("本周怎样安排？");
  click("查看设定");
  expect(screen.getByText("待发布正文")).toBeTruthy();
  click("试聊");
  expect(sendPreview).not.toHaveBeenCalled();
  click("发送");
  await screen.findByText(reply.text);
  expect(vi.mocked(sendPreview).mock.calls[0][0]).toEqual({ name: "草稿", prompt, question: "本周怎样安排？" });
  fireEvent.click(screen.getByRole("checkbox"));
  expect(sendPreview).toHaveBeenCalledTimes(1);
  click("同题重试");
  await screen.findByText(reply.text);
  expect(vi.mocked(sendPreview).mock.calls[1][0].preferencesRoleId).toBe("one");
  view.rerender(<RolePreviewDrawer {...props} roleId={undefined} prompt={{ ...prompt, persona: "另一个版本" }} />);
  await screen.findByText(/sample-main/);
  expect(screen.queryByText(reply.text)).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  click("填入上次问题");
  expect(sendPreview).toHaveBeenCalledTimes(2);
  click("同题重试");
  await screen.findByText(reply.text);
  expect(vi.mocked(sendPreview).mock.calls[2][0]).toEqual({
    name: "草稿", prompt: { ...prompt, persona: "另一个版本" }, question: "本周怎样安排？",
  });
  click("清空");
  expect(screen.queryByText(reply.text)).toBeNull();
  expect(screen.queryByText("填入上次问题")).toBeNull();
});

it("cancels on stop and close, ignoring a late response", async () => {
  const delayed = Promise.withResolvers<TrialReply>();
  vi.mocked(sendPreview).mockReturnValue(delayed.promise);
  const view = render(<RolePreviewDrawer {...props} />);
  await screen.findByText(/sample-main/);
  type("你好");
  click("发送");
  click("停止");
  expect(vi.mocked(sendPreview).mock.calls[0][1].aborted).toBe(true);
  expect(screen.getByText("已停止试聊")).toBeTruthy();
  click("同题重试");
  view.rerender(<RolePreviewDrawer {...props} open={false} />);
  expect(vi.mocked(sendPreview).mock.calls[1][1].aborted).toBe(true);
  delayed.resolve(reply);
  view.rerender(<RolePreviewDrawer {...props} />);
  await screen.findByText(/sample-main/);
  expect(screen.queryByText(reply.text)).toBeNull();
});

it("distinguishes unavailable configuration, timeout and failure without automatic retries", async () => {
  vi.mocked(getPreviewModel).mockRejectedValueOnce(new Error());
  vi.mocked(sendPreview)
    .mockRejectedValueOnce(new ApiError({ success: false, message: "Timeout", code: "ROLE_PREVIEW_TIMEOUT", timestamp: "" }))
    .mockRejectedValueOnce(new Error("private provider body"));
  render(<RolePreviewDrawer {...props} />);
  await screen.findByText(/主模型不可用/);
  click("重新读取");
  await screen.findByText(/sample-main/);
  type("你好");
  click("发送");
  await screen.findByText(/试聊超时/);
  click("同题重试");
  await waitFor(() => expect(screen.getByText(/模型未能/)).toBeTruthy());
  expect(screen.queryByText(/private provider body/)).toBeNull();
  expect(sendPreview).toHaveBeenCalledTimes(2);
});
