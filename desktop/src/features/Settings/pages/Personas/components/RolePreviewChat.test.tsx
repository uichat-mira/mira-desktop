// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { listLanguageModelProviders } from "@/shared/api/languageModels";
import i18n from "@/shared/i18n";
import { closePreviewSession, getPreviewModel, openPreviewSession, sendPreview, stopPreviewSession, type TrialReply } from "@/shared/api/rolePreview";
import { ApiError } from "@/shared/lib/request";
import { getPersonaBudget, updatePersonaBudget } from "@/shared/api/personaBudget";
import "../i18n";
import RolePreviewDrawer from "./RolePreviewDrawer";

vi.mock("@/app/providers/AuthProvider", () => ({ useAuth: () => ({ session: { user: { id: 1 } } }) }));
vi.mock("@/shared/api/languageModels", () => ({ listLanguageModelProviders: vi.fn() }));
vi.mock("@/shared/api/personaBudget", () => ({ getPersonaBudget: vi.fn(), updatePersonaBudget: vi.fn() }));
vi.mock("@/shared/api/rolePreview", () => ({
  getPreviewModel: vi.fn(), sendPreview: vi.fn(), openPreviewSession: vi.fn(), closePreviewSession: vi.fn(), stopPreviewSession: vi.fn(),
}));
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
  vi.mocked(closePreviewSession).mockResolvedValue({ closed: true });
  vi.mocked(sendPreview).mockResolvedValue(reply);
});
afterEach(cleanup);

it("opts into the saved profile independently and restores defaults on clear", async () => {
  render(<RolePreviewDrawer {...props} />);
  await screen.findByText(/sample-main/);
  click("使用角色生成参数");
  type("今天去哪？");
  click("发送");
  await screen.findByText(reply.text);
  expect(vi.mocked(sendPreview).mock.calls[0][0]).toEqual({ name: "草稿", prompt, question: "今天去哪？", profileRoleId: "one" });
  click("清空");
  expect(screen.getByRole("button", { name: "使用角色生成参数" }).getAttribute("aria-pressed")).toBe("false");
});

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

const start = { id: "isolated", revision: 0, turns: 0 };
const answered = (text: string, revision: number, turns = revision): TrialReply => ({
  ...reply, text, session: { ...start, revision, turns },
});
const apiError = (code: string) =>
  new ApiError({ success: false, message: "provider-private", code, timestamp: "" });

it("only advances the server cursor on success and replaces just the last answer on regeneration", async () => {
  vi.mocked(openPreviewSession).mockResolvedValue(start);
  vi.mocked(sendPreview)
    .mockResolvedValueOnce(answered("第一答", 1))
    .mockResolvedValueOnce(answered("第二答", 2))
    .mockRejectedValueOnce(apiError("ROLE_PREVIEW_TIMEOUT"))
    .mockResolvedValueOnce(answered("替换答", 3, 2))
    .mockResolvedValueOnce(answered("后续答", 4, 3));
  render(<RolePreviewDrawer {...props} revisionId="v1" />);
  await screen.findByText(/sample-main/);
  click("连续试聊");
  type("第一问");
  expect(openPreviewSession).not.toHaveBeenCalled();
  click("发送");
  await screen.findByText("第一答");
  expect(openPreviewSession).toHaveBeenCalledWith({ name: "草稿", prompt, revisionId: "v1" });
  expect(screen.getByText(/无前文/)).toBeTruthy();
  type("第二问");
  click("发送");
  await screen.findByText("第二答");
  expect(screen.getByText(/带入前 1 轮/)).toBeTruthy();
  click("重新回答");
  await screen.findByText(/试聊超时/);
  expect(screen.getByText("第二答")).toBeTruthy();
  expect(screen.queryByText("provider-private")).toBeNull();
  click("重新回答");
  await screen.findByText("替换答");
  expect(screen.queryByText("第二答")).toBeNull();
  expect(screen.getByText("第一答")).toBeTruthy();
  type("追问");
  click("发送");
  await screen.findByText("后续答");
  expect(screen.getByText(/带入前 2 轮/)).toBeTruthy();
  const outgoing = vi.mocked(sendPreview).mock.calls.map(([input]) => input);
  expect(outgoing.map(m => m.session)).toEqual([
    { id: start.id, revision: 0 }, { id: start.id, revision: 1 },
    { id: start.id, revision: 2, retry: true }, { id: start.id, revision: 2, retry: true },
    { id: start.id, revision: 3 },
  ]);
  expect(outgoing.map(m => m.question)).toEqual(["第一问", "第二问", "第二问", "第二问", "追问"]);
  for (const input of outgoing) expect(Object.keys(input).sort()).toEqual(["name", "prompt", "question", "revisionId", "session"]);
  expect(openPreviewSession).toHaveBeenCalledTimes(1);
  click("清空");
  expect(closePreviewSession).toHaveBeenCalledWith(start.id);
  expect(screen.queryByText("第一问")).toBeNull();
  expect(screen.queryByText("后续答")).toBeNull();
});

it("closes a late-opened handle after switching modes without ever sending that question", async () => {
  const opened = Promise.withResolvers<typeof start>();
  vi.mocked(openPreviewSession).mockReturnValueOnce(opened.promise);
  render(<RolePreviewDrawer {...props} />);
  await screen.findByText(/sample-main/);
  click("连续试聊");
  type("迟到的问题");
  click("发送");
  click("单题");
  expect(screen.queryByText("迟到的问题")).toBeNull();
  opened.resolve(start);
  await waitFor(() => expect(closePreviewSession).toHaveBeenCalledWith(start.id));
  expect(sendPreview).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox")).toHaveValue("");
  click("填入上次问题");
  click("同题重试");
  await screen.findByText(reply.text);
  expect(vi.mocked(sendPreview).mock.calls[0][0]).toEqual({ name: props.roleName, prompt, question: "迟到的问题" });
});

it("waits for Stop to advance the cursor, discards stale answers, and releases consent after changes", async () => {
  const delayed = Promise.withResolvers<TrialReply>();
  const stopping = Promise.withResolvers<typeof start>();
  vi.mocked(stopPreviewSession).mockReturnValueOnce(stopping.promise);
  vi.mocked(openPreviewSession).mockResolvedValue(start);
  vi.mocked(sendPreview)
    .mockResolvedValueOnce(answered("上文", 1))
    .mockReturnValueOnce(delayed.promise)
    .mockResolvedValueOnce(answered("有效回复", 3, 2));
  render(<RolePreviewDrawer {...props} />);
  await screen.findByText(/sample-main/);
  click("连续试聊");
  fireEvent.click(screen.getByRole("checkbox"));
  type("摘要");
  click("发送");
  await screen.findByText("上文");
  expect(openPreviewSession).toHaveBeenCalledWith({ name: props.roleName, prompt, preferencesRoleId: "one" });
  type("下一问");
  click("发送");
  click("停止");
  expect(vi.mocked(sendPreview).mock.calls[1][1].aborted).toBe(false);
  expect(screen.getByRole("button", { name: "正在停止…" })).toBeDisabled();
  expect(vi.mocked(stopPreviewSession).mock.calls[0][0]).toEqual({ ...start, revision: 1, turns: 1 });
  stopping.resolve({ ...start, revision: 2, turns: 1 });
  await screen.findByText("已停止试聊");
  expect(screen.getByText("上文")).toBeTruthy();
  expect(closePreviewSession).not.toHaveBeenCalled();
  click("同题重试");
  await screen.findByText("有效回复");
  expect(vi.mocked(sendPreview).mock.calls[2][0]).toEqual({
    ...vi.mocked(sendPreview).mock.calls[1][0], session: { id: start.id, revision: 2 },
  });
  delayed.resolve(answered("过期答复", 2));
  await delayed.promise;
  expect(screen.queryByText("过期答复")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  expect(closePreviewSession).toHaveBeenCalledWith(start.id);
  expect(screen.queryByText("有效回复")).toBeNull();
  expect(openPreviewSession).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("textbox")).toHaveValue("");
});

it("does not resume after stop failure or a late answer racing with Stop", async () => {
  vi.mocked(openPreviewSession).mockResolvedValue(start);
  const pending = Promise.withResolvers<TrialReply>();
  const stopping = Promise.withResolvers<typeof start>();
  vi.mocked(sendPreview).mockReturnValueOnce(pending.promise);
  vi.mocked(stopPreviewSession).mockReturnValueOnce(stopping.promise);
  render(<RolePreviewDrawer {...props} />);
  await screen.findByText(/sample-main/);
  click("连续试聊");
  type("中断");
  click("发送");
  await waitFor(() => expect(sendPreview).toHaveBeenCalledTimes(1));
  click("停止");
  pending.resolve(answered("迟到", 1));
  await pending.promise;
  stopping.reject(apiError("ROLE_PREVIEW_CONFLICT"));
  await screen.findByText(/试聊进度已变化/);
  expect(screen.queryByText("迟到")).toBeNull();
  expect(screen.getByRole("textbox")).toBeDisabled();
  expect(closePreviewSession).toHaveBeenCalledWith(start.id);
  expect(sendPreview).toHaveBeenCalledTimes(1);
});

it("separates identical drafts across revisions and releases each continuous preview when closed", async () => {
  vi.mocked(openPreviewSession).mockResolvedValueOnce(start).mockResolvedValueOnce({ ...start, id: "another" });
  vi.mocked(sendPreview).mockResolvedValueOnce(answered("旧版本回答", 1)).mockResolvedValueOnce({
    ...reply, session: { id: "another", revision: 1, turns: 1 },
  });
  const view = render(<RolePreviewDrawer {...props} revisionId="v1" />);
  await screen.findByText(/sample-main/);
  click("连续试聊");
  type("前文");
  click("发送");
  await screen.findByText("旧版本回答");
  view.rerender(<RolePreviewDrawer {...props} revisionId="v2" />);
  await screen.findByText(/sample-main/);
  expect(closePreviewSession).toHaveBeenCalledWith(start.id);
  expect(screen.queryByText("旧版本回答")).toBeNull();
  expect(screen.getByRole("textbox")).toHaveValue("");
  click("连续试聊");
  click("填入上次问题");
  click("发送");
  await screen.findByText(reply.text);
  expect(openPreviewSession).toHaveBeenLastCalledWith({ name: props.roleName, prompt, revisionId: "v2" });
  view.rerender(<RolePreviewDrawer {...props} revisionId="v2" open={false} />);
  expect(closePreviewSession).toHaveBeenLastCalledWith("another");
  expect(closePreviewSession).toHaveBeenCalledTimes(2);
});

it.each([
  ["ROLE_PREVIEW_EXPIRED", /试聊已失效/],
  ["ROLE_PREVIEW_CONFLICT", /试聊进度已变化/],
  ["ROLE_PREVIEW_LIMIT", /已达到试聊上限/],
] as const)("blocks silent context loss after %s until reset", async (code, text) => {
  vi.mocked(openPreviewSession).mockResolvedValue(start);
  vi.mocked(sendPreview).mockResolvedValueOnce(answered("第一答", 1)).mockRejectedValueOnce(apiError(code));
  render(<RolePreviewDrawer {...props} />);
  await screen.findByText(/sample-main/);
  click("连续试聊");
  type("起始");
  click("发送");
  await screen.findByText("第一答");
  type("继续");
  click("发送");
  await screen.findByText(text);
  expect(screen.getByText("第一答")).toBeTruthy();
  expect(screen.getByRole("textbox")).toBeDisabled();
  expect(sendPreview).toHaveBeenCalledTimes(2);
  expect(openPreviewSession).toHaveBeenCalledTimes(1);
  click("清空");
  expect(screen.getByRole("textbox")).toBeEnabled();
  expect(sendPreview).toHaveBeenCalledTimes(2);
});

it("keeps the accepted branch and explains an output budget rejection without exposing the body", async () => {
  vi.mocked(openPreviewSession).mockResolvedValue(start);
  vi.mocked(sendPreview).mockResolvedValueOnce(answered("第一答", 1))
    .mockRejectedValueOnce(apiError("ROLE_PREVIEW_OUTPUT_BUDGET"))
    .mockResolvedValueOnce(answered("第二答", 2));
  render(<RolePreviewDrawer {...props} />);
  await screen.findByText(/sample-main/);
  click("连续试聊");
  expect(screen.getByText(/账号主模型.*最大输出/)).toBeVisible();
  type("起始");
  click("发送");
  await screen.findByText("第一答");
  type("继续");
  click("发送");
  await screen.findByText(/可用回答空间不足/);
  expect(screen.queryByText(/provider-private/)).toBeNull();
  expect(screen.queryByRole("button", { name: "人格预算" })).toBeNull();
  expect(screen.getByText("第一答")).toBeVisible();
  expect(screen.getByRole("textbox")).toHaveValue("继续");
  expect(sendPreview).toHaveBeenCalledTimes(2);
  click("同题重试");
  await screen.findByText("第二答");
  expect(openPreviewSession).toHaveBeenCalledTimes(1);
  expect(vi.mocked(sendPreview).mock.calls[2][0]).toEqual(vi.mocked(sendPreview).mock.calls[1][0]);
});

it("distinguishes the main model output budget from persona settings in English", async () => {
  await i18n.changeLanguage("en-US");
  vi.mocked(sendPreview).mockRejectedValueOnce(apiError("ROLE_PREVIEW_OUTPUT_BUDGET"));
  render(<RolePreviewDrawer {...props} />);
  await screen.findByText(/sample-main/);
  expect(screen.getByText(/main model settings.*Max Output/)).toBeVisible();
  type("Continue");
  click("Send");
  await screen.findByText(/too little room for a reply/);
  expect(screen.queryByText(/provider-private/)).toBeNull();
  expect(screen.getByRole("button", { name: "Retry question" })).toBeEnabled();
});

it("lets the user adjust the budget and explicitly retry without losing accepted turns", async () => {
  vi.mocked(getPersonaBudget).mockResolvedValueOnce({ maxTokens: 100 });
  vi.mocked(updatePersonaBudget).mockResolvedValueOnce({ maxTokens: null });
  vi.mocked(openPreviewSession).mockResolvedValue(start);
  const next = answered("第二答", 2);
  vi.mocked(sendPreview).mockResolvedValueOnce(answered("第一答", 1))
    .mockRejectedValueOnce(apiError("PERSONA_BUDGET_EXCEEDED"))
    .mockResolvedValueOnce({ ...next, coverage: { ...next.coverage, budgetTokens: 3517 } });
  render(<RolePreviewDrawer {...props} />);
  await screen.findByText(/sample-main/);
  click("连续试聊");
  type("起始");
  click("发送");
  await screen.findByText("第一答");
  type("继续");
  click("发送");
  await screen.findByText(/人格预算不足/);
  click("人格预算");
  const budget = await screen.findByRole("dialog", { name: "人格预算" });
  fireEvent.click(await screen.findByRole("radio", { name: "自动" }));
  click("保存");
  await waitFor(() => expect(budget).not.toBeInTheDocument());
  expect(updatePersonaBudget).toHaveBeenCalledWith(null, expect.any(AbortSignal));
  expect(sendPreview).toHaveBeenCalledTimes(2);
  expect(screen.getByText("第一答")).toBeVisible();
  click("同题重试");
  await screen.findByText("第二答");
  expect(openPreviewSession).toHaveBeenCalledTimes(1);
  expect(vi.mocked(sendPreview).mock.calls[2][0]).toEqual({
    name: props.roleName, prompt, question: "继续", session: { id: start.id, revision: 1 },
  });
  fireEvent.click(screen.getByText(/带入前 1 轮/));
  expect(screen.getByText(/310 \/ 3517 tokens/)).toBeVisible();
});

it("reports actual budget decisions in English independently of the full local editor", async () => {
  await i18n.changeLanguage("en-US");
  vi.mocked(sendPreview).mockResolvedValueOnce({
    ...reply,
    coverage: { ...reply.coverage, fields: {
      ...reply.coverage.fields, persona: { status: "shortened", reason: "budget" },
      worldview: { status: "omitted", reason: "budget" },
      exampleDialogues: { status: "full" }, preferences: { status: "full" },
    } },
  });
  render(<RolePreviewDrawer {...props} prompt={{ ...prompt, worldview: "Draft world", exampleDialogues: "Draft dialogue" }} />);
  await screen.findByText(/sample-main/);
  fireEvent.click(screen.getByRole("checkbox"));
  type("Example");
  click("Send");
  await screen.findByText("Model reply");
  expect(screen.getByText(/Shortened to fit · Persona/)).toBeTruthy();
  expect(screen.getByText(/Omitted to fit · Worldview/)).toBeTruthy();
  fireEvent.click(screen.getByText(/Sent this turn/));
  expect(screen.getByText(/Sent in full · Name · Example Dialogues/)).toBeVisible();
  expect(screen.getByText(/310 \/ 1200 tokens/)).toBeVisible();
  expect(screen.getByText("Persona preferences included")).toBeVisible();
  click("View settings");
  expect(screen.getByText("Draft world")).toBeVisible();
  expect(sendPreview).toHaveBeenCalledTimes(1);
});

it("leaves the studio preview idle until opened and discards private state when closed", async () => {
  const panel = (open: boolean) => <RolePreviewDrawer {...props} open={open} inline />;
  const view = render(panel(false));
  expect(getPreviewModel).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "开始试聊" })).toBeNull();
  view.rerender(panel(true));
  await screen.findByText(/sample-main/);
  type("临时问题");
  fireEvent.click(screen.getByRole("checkbox"));
  click("关闭试聊");
  expect(props.onClose).toHaveBeenCalledOnce();
  view.rerender(panel(false));
  view.rerender(panel(true));
  await screen.findByText(/sample-main/);
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  expect(screen.getByRole("textbox")).toHaveValue("");
  expect(sendPreview).not.toHaveBeenCalled();
  expect(openPreviewSession).not.toHaveBeenCalled();
});

it("keeps the old revision usable until switching drafts, then releases it and resets consent", async () => {
  vi.mocked(openPreviewSession).mockResolvedValue(start);
  vi.mocked(sendPreview).mockResolvedValueOnce(answered("原稿回复", 1))
    .mockResolvedValueOnce(answered("原稿追问", 2));
  const onSwitch = vi.fn();
  const studio = (changed: boolean) => <RolePreviewDrawer key="one:1" {...props}
    revisionLabel="v3" revisionId="rev3" inline changed={changed} onSwitch={onSwitch} />;
  const view = render(studio(false));
  await screen.findByText(/sample-main/);
  click("连续试聊");
  click("使用角色生成参数");
  fireEvent.click(screen.getByRole("checkbox"));
  type("第一问");
  click("发送");
  await screen.findByText("原稿回复");
  view.rerender(studio(true));
  expect(screen.getByText("原稿回复")).toBeVisible();
  expect(screen.getByText(/sample-main · 角色参数/)).toHaveTextContent("v3");
  expect(getPreviewModel).toHaveBeenCalledOnce();
  expect(closePreviewSession).not.toHaveBeenCalled();
  type("第二问");
  click("发送");
  await screen.findByText("原稿追问");
  expect(vi.mocked(sendPreview).mock.calls[1][0]).toMatchObject({ prompt, revisionId: "rev3",
    profileRoleId: "one", preferencesRoleId: "one", session: { id: start.id, revision: 1 } });
  click("用新稿试聊");
  expect(onSwitch).toHaveBeenCalledOnce();
  const fresh = { ...prompt, persona: "新稿" };
  view.rerender(<RolePreviewDrawer key="one:2" {...props} prompt={fresh} inline />);
  await screen.findByText(/sample-main/);
  expect(closePreviewSession).toHaveBeenCalledWith(start.id);
  expect(screen.queryByText("原稿回复")).toBeNull();
  expect(screen.getByRole("checkbox")).not.toBeChecked();
  expect(sendPreview).toHaveBeenCalledTimes(2);
  type("新问题");
  click("发送");
  await screen.findByText(reply.text);
  expect(vi.mocked(sendPreview).mock.calls[2][0]).toEqual({ name: props.roleName, prompt: fresh, question: "新问题" });
});

it("releases an invalidated private session and rejects a stale answer cursor", async () => {
  vi.mocked(openPreviewSession).mockResolvedValue(start);
  vi.mocked(sendPreview).mockResolvedValueOnce(answered("仅授权可见", 1))
    .mockRejectedValueOnce(apiError("ROLE_PREVIEW_EXPIRED"))
    .mockResolvedValueOnce(answered("错误游标", 9, 1));
  render(<RolePreviewDrawer {...props} />);
  await screen.findByText(/sample-main/);
  click("连续试聊");
  fireEvent.click(screen.getByRole("checkbox"));
  type("私有问题");
  click("发送");
  await screen.findByText("仅授权可见");
  type("继续");
  click("发送");
  await screen.findByText(/试聊已失效/);
  expect(screen.queryByText("仅授权可见")).toBeNull();
  expect(closePreviewSession).toHaveBeenCalledWith(start.id);
  click("清空");
  type("重新开始");
  click("发送");
  await screen.findByText(/试聊进度已变化/);
  expect(screen.queryByText("错误游标")).toBeNull();
  expect(closePreviewSession).toHaveBeenCalledTimes(2);
});

it("requires two explicit picks and keeps the successful answer when only A stops", async () => {
  vi.mocked(listLanguageModelProviders).mockResolvedValue(["alpha", "beta"].map(id => ({
    id, name: id, protocol: "openai-completions", endpoint: "http://localhost", hasApiKey: true,
    models: [{ id: id + "-model", name: id }],
  })));
  render(<RolePreviewDrawer {...props} inline revisionLabel="v3" revisionId="test-v3" />);
  await screen.findByText(/sample-main/);
  click("同题对照");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "同题" } });
  for (const [side, name] of [["A", "alpha"], ["B", "beta"]]) {
    fireEvent.click(await screen.findByRole("button", { name: side + "选择模型" }));
    fireEvent.click(await screen.findByRole("option", { name: name + "-model" }));
    await screen.findByText("v3 · " + name + " · " + name + "-model");
  }
  expect(sendPreview).not.toHaveBeenCalled();
  const late = Promise.withResolvers<TrialReply>();
  vi.mocked(sendPreview).mockReturnValueOnce(late.promise);
  click("发送 2 次");
  await screen.findByText(reply.text);
  expect(sendPreview).toHaveBeenCalledTimes(2);
  for (const [index, providerId] of ["alpha", "beta"].entries()) {
    expect(vi.mocked(sendPreview).mock.calls[index][0]).toEqual({
      binding: { providerId, modelId: providerId + "-model" }, name: props.roleName, prompt,
      question: "同题", revisionId: "test-v3",
    });
  }
  click("停止");
  expect(vi.mocked(sendPreview).mock.calls.map(call => call[1].aborted)).toEqual([true, false]);
  late.resolve({ ...reply, text: "late answer" });
  await screen.findByText("已停止试聊");
  expect(screen.queryByText("late answer")).toBeNull();
  expect(screen.getByText("输入 8 · 输出 4")).toBeTruthy();
  expect(openPreviewSession).not.toHaveBeenCalled();
});

it("opens the model picker on demand and preserves a turn when the same selection is confirmed", async () => {
  vi.mocked(listLanguageModelProviders).mockResolvedValue([{
    id: "alpha", name: "Alpha", protocol: "openai-completions", endpoint: "http://localhost", hasApiKey: true,
    models: [{ id: "alpha-model", name: "Alpha" }],
  }]);
  render(<RolePreviewDrawer {...props} inline revisionLabel="v3" />);
  await screen.findByText(/sample-main/);
  expect(listLanguageModelProviders).not.toHaveBeenCalled();
  type("要带入的问题");
  click("选择模型");
  fireEvent.click(await screen.findByRole("option", { name: "alpha-model" }));
  await waitFor(() => expect(getPreviewModel).toHaveBeenLastCalledWith(expect.any(AbortSignal),
    { providerId: "alpha", modelId: "alpha-model" }));
  expect(screen.getByRole("textbox", { name: "试聊问题" })).toHaveValue("要带入的问题");
  expect(sendPreview).not.toHaveBeenCalled();
  click("发送");
  await screen.findByText(reply.text);
  expect(screen.getByText(/计费/)).toBeVisible();
  click("选择模型");
  fireEvent.click(await screen.findByRole("option", { name: "alpha-model" }));
  expect(screen.getByText(reply.text)).toBeVisible();
  expect(sendPreview).toHaveBeenCalledTimes(1);
  expect(vi.mocked(sendPreview).mock.calls[0][0].binding).toEqual({ providerId: "alpha", modelId: "alpha-model" });
});
