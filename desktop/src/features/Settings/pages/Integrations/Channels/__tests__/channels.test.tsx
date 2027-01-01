// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ModalProvider } from "@/shared/ui/Modal";
import Channels from "../index";
import { FeishuOfficeDialog } from "../FeishuOfficeDialog";

const api = vi.hoisted(() => ({
  listWeixinInstances: vi.fn(), requestWeixinQr: vi.fn(), pollWeixinQr: vi.fn(),
  cancelWeixinQr: vi.fn(), bindWeixinThread: vi.fn(), startWeixin: vi.fn(),
  stopWeixin: vi.fn(), unlinkWeixin: vi.fn(), listChannelBindings: vi.fn(),
  getWecomOffice: vi.fn(),updateWecomOffice:vi.fn(),
  setChannelRemoteApproval: vi.fn(), unbindChannel: vi.fn(), bindBotDirect: vi.fn(), listPendingPeers: vi.fn(), createIntegrationInstance: vi.fn(), createBoundThread: vi.fn(), getChannelSettings: vi.fn(), saveChannelSettings: vi.fn(),
  getThreads: vi.fn(), listChatWorkspaces: vi.fn(), getIntegrationInstances: vi.fn(),
  getIntegrationCapabilityStatus: vi.fn(), createIntegrationCapability: vi.fn(),
  updateIntegrationCapability: vi.fn(), deleteIntegrationCapability: vi.fn(), startIntegrationCapability: vi.fn(),
  stopIntegrationCapability: vi.fn(), updateIntegrationInstance: vi.fn(), sendWecomRobotCapabilityTestMessage: vi.fn(),
  getFeishuOffice: vi.fn(), updateFeishuOffice: vi.fn(), startFeishuOfficeLogin: vi.fn(),
  pollFeishuOfficeLogin: vi.fn(), cancelFeishuOfficeLogin: vi.fn(), revokeFeishuOffice: vi.fn(),
}));
const desktop = vi.hoisted(() => ({ openExternalUrl: vi.fn() }));
vi.mock("@/shared/platform/desktopRuntime", () => desktop);
vi.mock("@/shared/api/weixin", () => api);
vi.mock("@/shared/api/integrations", () => api);
vi.mock("@/shared/api/pi-channel", () => api);
vi.mock("@/shared/api/thread", () => api);

const peer = { botId: "wx-a", peerId: "phone" };
const bot = { id: "cap", type: "wecom.smart_robot", instanceId: "org", enabled: true, name: "Mira",
  config: { botId: "wc-a", mentionName: "米拉" } };
const button = (name: string) => screen.getByRole("button", { name });
const drawer = () => within(document.querySelector("aside")!);
// Drawer and Modal are both dialogs now; modal assertions must skip the aside
// surface instead of taking whichever dialog happens to be first in the document.
const queryModalDialog = () =>
  screen.queryAllByRole("dialog").find((node) => !node.closest("aside")) ?? null;
const modalDialog = () => {
  const dialog = queryModalDialog();
  if (!dialog) throw new Error("modal dialog not found");
  return dialog;
};
const dlg = () => within(modalDialog());
function openDetail(name: string) {
  fireEvent.click(button(name));
  expect(document.querySelector("aside")).not.toBeNull();
}
async function mount(platform = "企业微信") {
  render(<StrictMode><MemoryRouter><ModalProvider><Channels /></ModalProvider></MemoryRouter></StrictMode>);
  await waitFor(() => expect(button("扫码接入")).toBeEnabled());
  fireEvent.click(button(platform));
}

beforeEach(() => {
  vi.resetAllMocks();
  api.listWeixinInstances.mockResolvedValue([]);
  api.listChannelBindings.mockResolvedValue([]);
  api.listPendingPeers.mockResolvedValue([]);
  api.getWecomOffice.mockResolvedValue({ enabled: false, state: "disabled", tools: [] });
  api.getFeishuOffice.mockResolvedValue({ enabled: false, state: "disabled", tools: [] });
  api.cancelFeishuOfficeLogin.mockResolvedValue({ cancelled: true });
  desktop.openExternalUrl.mockResolvedValue(undefined);
  api.getIntegrationInstances.mockResolvedValue({ instances: [
    { id: "org", enabled: true, capabilities: [bot, { type: "wecom.webhook_robot" }] },
  ] });
  api.getIntegrationCapabilityStatus.mockResolvedValue({ enabled: true, hasSecret: true, status: "idle" });
  api.requestWeixinQr.mockResolvedValue({ sessionId: "qr", qrContent: "local", expiresAt: Date.now() + 120000 });
  api.getThreads.mockResolvedValue([
    { id: "active", title: "方案讨论", workspaceId: "ws", status: "active" },
    { id: "old", title: "旧知识库", knowledgeBaseId: "kb", status: "active" },
  ]);
  api.listChatWorkspaces.mockResolvedValue([{ id: "ws", name: "编辑部" }]);
  api.createBoundThread.mockResolvedValue({ id: "new" });
});

it("waits for scan and PIN, then binds only the selected conversation without starting", async () => {
  api.pollWeixinQr.mockResolvedValueOnce({ status: "verify_code" }).mockResolvedValueOnce({ status: "confirmed", ...peer });
  await mount("微信");
  expect(api.requestWeixinQr).not.toHaveBeenCalled();
  fireEvent.click(button("扫码接入"));
  fireEvent.change(await screen.findByPlaceholderText("验证码"), { target: { value: "1234" } });
  fireEvent.click(button("确认"));
  fireEvent.click(await screen.findByText("方案讨论 · 编辑部"));
  expect(screen.queryByText(/旧知识库/)).toBeNull();
  fireEvent.click(button("绑定对话"));
  await waitFor(() => expect(queryModalDialog()).toBeNull());
  expect(api.requestWeixinQr).toHaveBeenCalledTimes(1);
  expect(api.pollWeixinQr).toHaveBeenLastCalledWith("qr", "1234", expect.anything());
  expect(api.bindWeixinThread).toHaveBeenCalledWith(expect.objectContaining(peer), "active");
  expect(api.startWeixin).not.toHaveBeenCalled();
  expect(api.cancelWeixinQr).not.toHaveBeenCalled();
});

it("cancels a pending scan before replacing it, and cancels again on close", async () => {
  api.pollWeixinQr.mockImplementation(() => new Promise(() => {}));
  api.cancelWeixinQr.mockResolvedValue({ cancelled: true });
  await mount("微信");
  fireEvent.click(button("扫码接入"));
  await screen.findByText(/本人的微信/);
  fireEvent.click(button("刷新二维码"));
  await waitFor(() => expect(api.pollWeixinQr).toHaveBeenCalledTimes(2));
  expect(api.cancelWeixinQr.mock.invocationCallOrder[0]).toBeLessThan(api.requestWeixinQr.mock.invocationCallOrder[1]);
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(api.cancelWeixinQr).toHaveBeenCalledTimes(2));
});

it("keeps two WeChat accounts independent and requires confirmation to unlink", async () => {
  api.listWeixinInstances.mockResolvedValue([
    { ...peer, status: "connected", threadId: "active" },
    { botId: "wx-b", peerId: "another", status: "expired" },
  ]);
  await mount("微信");
  openDetail("wx-a");
  fireEvent.click(drawer().getByRole("button", { name: "停止" }));
  await waitFor(() => expect(api.stopWeixin).toHaveBeenCalledWith("wx-a"));
  await waitFor(() => expect(button("刷新")).toBeEnabled());
  openDetail("wx-b");
  fireEvent.click(drawer().getByRole("button", { name: "解绑" }));
  expect(api.unlinkWeixin).not.toHaveBeenCalled();
  expect(await screen.findByText(/停止 wx-b/)).toBeInTheDocument();
  fireEvent.click(within(modalDialog()).getByRole("button", { name: "解绑" }));
  await waitFor(() => expect(api.unlinkWeixin).toHaveBeenCalledWith("wx-b"));
});

it("gives a WeCom visitor a new thread without querying private history", async () => {
  await mount();
  openDetail("Mira");
  fireEvent.click(drawer().getByRole("button", { name: "绑定私聊" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "alice" } });
  expect(api.getThreads).not.toHaveBeenCalled();
  fireEvent.click(button("新建并绑定"));
  await waitFor(() => expect(api.createBoundThread).toHaveBeenCalledWith("wecom", "wc-a", "alice", false, "企业微信私聊"));
  expect(api.startIntegrationCapability).not.toHaveBeenCalled();
});

it("resets owner confirmation and the selected thread if the WeCom user changes", async () => {
  await mount();
  openDetail("Mira");
  fireEvent.click(drawer().getByRole("button", { name: "绑定私聊" }));
  const field = screen.getByRole("textbox");
  fireEvent.change(field, { target: { value: "me" } });
  fireEvent.click(screen.getByRole("switch"));
  fireEvent.click(await screen.findByText("方案讨论 · 编辑部"));
  fireEvent.change(field, { target: { value: "other" } });
  expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  expect(screen.queryByText(/方案讨论/)).toBeNull();
  fireEvent.click(button("新建并绑定"));
  await waitFor(() => expect(api.createBoundThread).toHaveBeenCalledWith("wecom", "wc-a", "other", false, "企业微信私聊"));
});

it("keeps stored WeCom secrets server-side and uses the capability ID for edits", async () => {
  await mount();
  openDetail("Mira");
  fireEvent.click(drawer().getByRole("button", { name: "连接配置" }));
  expect(screen.getByPlaceholderText("已保存，留空不修改")).toHaveValue("");
  fireEvent.click(button("保存"));
  await waitFor(() => expect(api.updateIntegrationCapability).toHaveBeenCalledWith("cap", {
    name: "Mira", enabled: true, config: { botId: "wc-a", mentionName: "米拉" },
  }));
  expect(api.startIntegrationCapability).not.toHaveBeenCalled();
  await waitFor(() => expect(drawer().getByTestId("channel-state")).toHaveTextContent("未连接"));
});

it("targets an owner conversation separately and refuses to edit it while busy", async () => {
  api.listChannelBindings.mockResolvedValue([{id:"link", instanceId:"wc-a", channel:"wecom", kind:"direct",
    audience:"owner", chatId:"me", threadId:"active"}]);
  const value = {agent:"mira", model:null, workspaceId:null};
  const response = {value, agents:[{id:"mira",name:"Mira"}], models:[], workspaces:[], main:null, available:true};
  api.getChannelSettings.mockImplementation(async scope => ({...response, busy: !!scope.bindingId}));
  await mount();
  openDetail("Mira");
  fireEvent.click(drawer().getByRole("button", { name: "对话设置" }));
  await screen.findByText(/任务运行中/);
  expect(api.getChannelSettings).toHaveBeenCalledWith({channel:"wecom",instanceId:"wc-a",bindingId:"link"});
  expect(button("保存")).toBeDisabled();
  fireEvent.keyDown(window,{key:"Escape"});
  fireEvent.click(drawer().getByRole("button", { name: "新对话默认值" }));
  await waitFor(() => expect(button("保存")).toBeEnabled());
  fireEvent.click(button("恢复默认"));
  fireEvent.click(button("保存"));
  await waitFor(() => expect(api.saveChannelSettings).toHaveBeenCalledWith({channel:"wecom",instanceId:"wc-a"},value));
});

it("keeps disabled WeCom instances recoverable without starting a bot", async () => {
  api.getIntegrationInstances.mockResolvedValue({ instances: [{ id: "org", enabled: false, capabilities: [bot] }] });
  await mount();
  openDetail("Mira");
  expect(drawer().getByRole("button", { name: "群通知 Webhook" })).toBeDisabled();
  fireEvent.click(drawer().getByRole("button", { name: "启用企业实例" }));
  await waitFor(() => expect(api.updateIntegrationInstance).toHaveBeenCalledWith("org", { enabled: true }));
  expect(api.startIntegrationCapability).not.toHaveBeenCalled();
});

it("creates a webhook alongside an existing smart robot without changing the default", async () => {
  api.getIntegrationInstances.mockResolvedValue({ instances: [{ id: "org", enabled: true, capabilities: [bot] }] });
  await mount();
  openDetail("Mira");
  fireEvent.click(drawer().getByRole("button", { name: "群通知 Webhook" }));
  fireEvent.change(screen.getByLabelText("Webhook URL"), { target: { value: "https://example.org/hook" } });
  fireEvent.click(button("保存"));
  await waitFor(() => expect(api.createIntegrationCapability).toHaveBeenCalledWith({
    provider: "wecom", instanceId: "org", type: "wecom.webhook_robot",
    name: "群通知 Webhook", enabled: true, config: { webhookUrl: "https://example.org/hook" },
  }));
  expect(api.updateIntegrationCapability).not.toHaveBeenCalled();
  expect(api.sendWecomRobotCapabilityTestMessage).not.toHaveBeenCalled();
});

it("targets the saved webhook only on explicit send and preserves its secret on edit", async () => {
  const hook = { id: "notify", type: "wecom.webhook_robot", enabled: true,
    config: { webhookUrl: "https://example.org/hook", webhookSecret: "fixture" } };
  api.getIntegrationInstances.mockResolvedValue({ instances: [{ id: "org", enabled: true, capabilities: [bot, hook] }] });
  api.sendWecomRobotCapabilityTestMessage.mockResolvedValue({ success: true });
  await mount();
  openDetail("Mira");
  fireEvent.click(drawer().getByRole("button", { name: "群通知 Webhook" }));
  expect(screen.getByLabelText("Secret")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("测试内容"), { target: { value: "ping" } });
  expect(api.sendWecomRobotCapabilityTestMessage).not.toHaveBeenCalled();
  fireEvent.click(button("发送测试通知"));
  await screen.findByText("测试通知已发送");
  expect(api.sendWecomRobotCapabilityTestMessage).toHaveBeenCalledWith("notify", { content: "ping", format: "markdown", mentionAll: false });
  fireEvent.change(screen.getByLabelText("Webhook URL"), { target: { value: "https://example.org/new" } });
  expect(screen.queryByText("发送测试通知")).toBeNull();
  fireEvent.click(button("保存"));
  await waitFor(() => expect(api.updateIntegrationCapability).toHaveBeenCalledWith("notify", {
    enabled: true, config: { webhookUrl: "https://example.org/new", webhookSecret: "fixture" },
  }));
  expect(api.sendWecomRobotCapabilityTestMessage).toHaveBeenCalledTimes(1);
});

it("MPC-11 updates only the selected owner DM and hides approval from groups and guests", async () => {
  const wx = {id:"wx", instanceId:"wx-a", channel:"weixin", chatId:"phone", audience:"owner", kind:"direct", threadId:"active", remoteApproval:false};
  const wc = {...wx,id:"wc",instanceId:"wc-a",channel:"wecom",chatId:"alice",remoteApproval:true};
  const rows = [wx,wc,{...wc,id:"guest",chatId:"b",audience:"guest"},{...wc,id:"room",chatId:"g",audience:"group",kind:"group"}];
  api.listWeixinInstances.mockResolvedValue([{...peer,status:"connected",threadId:"active"}]);
  api.listChannelBindings.mockImplementation(async()=>rows.map(row=>({...row})));
  api.setChannelRemoteApproval.mockImplementation(async(id,enabled)=>{
    rows.find(r=>r.id===id)!.remoteApproval=enabled;
    return {enabled};
  });
  await mount();
  const toggle = (bot:string) => drawer().getByRole("switch",{name:new RegExp("远程审批 · "+bot)});
  openDetail("Mira");
  expect(drawer().queryAllByRole("switch")).toHaveLength(1);
  expect(toggle("wc-a")).toHaveAttribute("aria-checked","true");
  fireEvent.click(button("微信"));
  openDetail("wx-a");
  expect(drawer().queryAllByRole("switch")).toHaveLength(1);
  expect(toggle("wx-a")).toHaveAttribute("aria-checked","false");
  fireEvent.click(toggle("wx-a"));
  await waitFor(()=>expect(toggle("wx-a")).toHaveAttribute("aria-checked","true"));
  expect(api.setChannelRemoteApproval).toHaveBeenCalledWith("wx",true);
  fireEvent.click(button("企业微信"));
  openDetail("Mira");
  fireEvent.click(toggle("wc-a"));
  await waitFor(()=>expect(toggle("wc-a")).toHaveAttribute("aria-checked","false"));
  expect(api.setChannelRemoteApproval).toHaveBeenLastCalledWith("wc",false);
});

it("MPC-12 configures Office on the robot without a private chat or a second write permission",async()=>{
  api.getWecomOffice.mockResolvedValue({enabled:false,state:"disabled",tools:[]});
  api.updateWecomOffice.mockImplementation(async(_id,enabled,desktop)=>({
    enabled,desktop:desktop??true,state:enabled?"ready":"disabled",version:"1.2.1",
    tools:["wecom_schedule_free","wecom_schedule_list","wecom_schedule_get","wecom_schedule_create"],
  }));
  await mount();
  openDetail("Mira");
  expect(api.updateWecomOffice).not.toHaveBeenCalled();
  expect(drawer().getByText("未启用")).toBeInTheDocument();
  fireEvent.click(button("企微办公"));
  expect(await screen.findByText("办公能力未启用")).toBeInTheDocument();
  expect(api.getWecomOffice).toHaveBeenCalledWith(bot.id);
  fireEvent.click(button("启用并检查"));
  await screen.findByText("CLI 1.2.1");
  expect(api.updateWecomOffice).toHaveBeenCalledWith(bot.id,true,undefined);
  expect(screen.getByText("未获授权或接口不可用")).toBeInTheDocument();
  expect(screen.queryByText("允许创建日程")).toBeNull();
  expect(screen.getByText("提交时由企微确认")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("switch",{name:"设为桌面默认机器人"}));
  await waitFor(()=>expect(api.updateWecomOffice).toHaveBeenLastCalledWith(bot.id,true,false));
  await waitFor(()=>expect(screen.getByRole("switch",{name:"启用此机器人的办公能力"})).toBeEnabled());
  fireEvent.click(screen.getByRole("switch",{name:"启用此机器人的办公能力"}));
  await screen.findByText("办公能力未启用");
  expect(api.updateWecomOffice).toHaveBeenLastCalledWith(bot.id,false,undefined);
});

const appId = "cli_0123456789abcdef";
const feishuBot = { ...bot, id: "cap-fs", instanceId: "lark-org", name: "Mira Lab", type: "lark.bot", config: { appId } };
function setBots(feishu: typeof feishuBot[], wecom = [bot]) {
  api.getIntegrationInstances.mockImplementation(async ({ provider }) => ({
    instances: provider === "lark"
      ? feishu.length ? [{ id: "lark-org", enabled: true, capabilities: feishu }] : []
      : [{ id: "org", enabled: true, capabilities: wecom }],
  }));
}

it("sets up Feishu in its own pane, validates the ID, and connects the new capability only on request", async () => {
  setBots([]);
  api.createIntegrationInstance.mockResolvedValue({ instance: { id: "lark-org" } });
  api.createIntegrationCapability.mockResolvedValue({ capability: feishuBot });
  await mount("飞书");
  expect(screen.queryByText("企微办公")).toBeNull();
  expect(screen.queryByText("扫码接入")).toBeNull();
  fireEvent.click(button("添加飞书机器人"));
  fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "test" } });
  const secret = screen.getByLabelText("App Secret");
  expect(secret).toHaveAttribute("type", "password");
  fireEvent.change(secret, { target: { value: "test-key" } });
  expect(button("保存并连接")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("App ID"), { target: { value: appId } });
  fireEvent.click(button("保存并连接"));
  await waitFor(() => expect(api.startIntegrationCapability).toHaveBeenCalledWith("cap-fs"));
  expect(api.createIntegrationInstance).toHaveBeenCalledWith({ provider: "lark", name: "飞书" });
  expect(api.createIntegrationCapability).toHaveBeenCalledWith({
    provider: "lark", type: "lark.bot", instanceId: "lark-org", name: appId, enabled: true,
    config: { appId, domain: "feishu", appSecret: "test-key" },
  });
  expect(api.startIntegrationCapability).toHaveBeenCalledTimes(1);
});

it("does not reuse a stored secret across app IDs, create duplicates or start on save", async () => {
  const other = "cli_1111111111111111";
  setBots([feishuBot, { ...feishuBot, id: "other", name: "Other", config: { appId: other } }]);
  await mount("飞书");
  openDetail("Mira Lab");
  fireEvent.click(drawer().getByRole("button", { name: "连接配置" }));
  expect(screen.getByLabelText("App Secret")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("App ID"), { target: { value: other } });
  expect(screen.getByText("这个 App ID 已接入。")).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "cli_2222222222222222" } });
  expect(button("保存")).toBeDisabled();
  fireEvent.change(screen.getByLabelText("App ID"), { target: { value: appId } });
  fireEvent.click(button("保存"));
  await waitFor(() => expect(api.updateIntegrationCapability).toHaveBeenCalledWith("cap-fs", {
    name: "Mira Lab", enabled: true, config: { appId, domain: "feishu" },
  }));
  expect(api.startIntegrationCapability).not.toHaveBeenCalled();
});

it("uses the actual pending sender and scopes owner confirmation to the selected app", async () => {
  const other = "cli_1111111111111111";
  setBots([feishuBot, { ...feishuBot, id: "other", name: "Other", config: { appId: other } }]);
  api.listPendingPeers.mockResolvedValue([
    { channel: "feishu", instanceId: other, senderId: "ou_test", receivedAt: Date.now() },
    { channel: "wecom", instanceId: "wc-a", senderId: "actual-user", receivedAt: Date.now() },
  ]);
  await mount("企业微信");
  expect(screen.queryByText("ou_test")).toBeNull();
  openDetail("Mira");
  fireEvent.click(drawer().getByRole("button", { name: "核对并绑定" }));
  expect(screen.getByDisplayValue("actual-user")).toBeDisabled();
  expect(screen.getByRole("switch")).toHaveAttribute("aria-checked", "false");
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.click(button("飞书"));
  expect(screen.queryByText("ou_test")).toBeNull();
  openDetail("Other");
  fireEvent.click(drawer().getByRole("button", { name: "核对并绑定" }));
  expect(screen.getByDisplayValue("ou_test")).toBeDisabled();
  expect(api.getThreads).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("switch", { name: "我已核对，这是我的飞书账号" }));
  fireEvent.click(await screen.findByText("方案讨论 · 编辑部"));
  fireEvent.click(button("绑定对话"));
  await waitFor(() => expect(api.bindBotDirect).toHaveBeenCalledWith("feishu", other, "ou_test", "active", true));
  expect(api.setChannelRemoteApproval).not.toHaveBeenCalled();
});

it("surfaces credential errors on the Feishu bot and lets it retry independently", async () => {
  setBots([feishuBot]);
  api.getIntegrationCapabilityStatus.mockResolvedValue({ enabled: true, hasSecret: true, status: "error", lastError: "unauthorized" });
  await mount("飞书");
  expect(screen.getByText("请核对机器人凭据")).toBeInTheDocument();
  openDetail("Mira Lab");
  fireEvent.click(drawer().getByRole("button", { name: "重新连接" }));
  await waitFor(() => expect(api.startIntegrationCapability).toHaveBeenCalledWith("cap-fs"));
  expect(api.startIntegrationCapability).toHaveBeenCalledTimes(1);
});

it("keeps bot index rows compact and layers modals over the detail drawer", async () => {
  api.listChannelBindings.mockResolvedValue([
    { id: "b1", channel: "wecom", instanceId: "wc-a", kind: "direct", chatId: "me", senderId: "me", audience: "owner", threadId: "active", remoteApproval: false },
    { id: "b2", channel: "wecom", instanceId: "wc-a", kind: "group", chatId: "g", senderId: "", audience: "group", threadId: "other", remoteApproval: false },
  ]);
  api.listPendingPeers.mockResolvedValue([{ channel: "wecom", instanceId: "wc-a", senderId: "stranger", receivedAt: Date.now() }]);
  await mount();
  const row = button("Mira");
  expect(row).toHaveTextContent("方案讨论");
  expect(row).toHaveTextContent("+1");
  expect(screen.queryByRole("button", { name: "核对并绑定" })).toBeNull();
  expect(screen.queryByRole("button", { name: "企微办公" })).toBeNull();

  openDetail("Mira");
  expect(drawer().getByText("stranger")).toBeInTheDocument();
  expect(drawer().getByRole("button", { name: "企微办公" })).toBeInTheDocument();

  fireEvent.click(drawer().getByRole("button", { name: "核对并绑定" }));
  expect(modalDialog()).toBeInTheDocument();
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(queryModalDialog()).toBeNull());
  expect(document.querySelector("aside")).not.toBeNull();
});

const fsAllScopes = [
  "base:table:read", "base:field:read", "base:record:read",
  "base:record:update", "docx:document:readonly", "docx:document:write_only",
];
const fsAllTools = [
  "feishu_base_tables", "feishu_base_fields", "feishu_base_records_query", "feishu_base_record_get",
  "feishu_base_record_update", "feishu_doc_get", "feishu_doc_update",
];
const fsAllOperations = fsAllTools.map(id => ({ id, available: true, missingScopes: [] }));
const fsReady = (desktopFlag = true) => ({
  enabled: true, state: "ready", desktop: desktopFlag, version: "1.0.101",
  tools: fsAllTools, grantedScopes: fsAllScopes, missingScopes: [],
  requestedScopes: fsAllScopes, actualScopes: fsAllScopes, operations: fsAllOperations,
});
const fsDisabled = { enabled: false, state: "disabled", tools: [] };
const flowId1 = "11111111-2222-4333-8444-555555555555";
const flowId2 = "66666666-7777-4888-8999-000000000000";
const verificationUrl = "https://open.feishu.cn/open-apis/authen/v1/authorize?client_id=cli_0123456789abcdef";
const loginStart = (flowId = flowId1) => ({ flowId, verificationUrl, expiresAt: Date.now() + 300000 });
const flush = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };

afterEach(() => { vi.useRealTimers(); });

it("MPC-15 enables Feishu Office, toggles desktop default, shows scopes and revokes", async () => {
  setBots([feishuBot]);
  api.updateFeishuOffice.mockImplementation(async (_id, enabled: boolean, desktopFlag?: boolean) =>
    enabled ? fsReady(desktopFlag ?? true) : fsDisabled);
  api.revokeFeishuOffice.mockResolvedValue(fsDisabled);
  await mount("飞书");
  expect(screen.queryByText("企微办公")).toBeNull();
  openDetail("Mira Lab");
  expect(drawer().getByText("未启用")).toBeInTheDocument();
  fireEvent.click(button("飞书办公"));
  expect(await dlg().findByText("未启用")).toBeInTheDocument();
  expect(api.getFeishuOffice).toHaveBeenCalledWith(feishuBot.id);
  expect(dlg().getByText(/群聊和私聊可按飞书应用权限/)).toBeInTheDocument();
  expect(dlg().queryByText("启用个人飞书办公授权")).toBeNull();

  fireEvent.click(dlg().getByRole("button", { name: "启用并检查" }));
  await screen.findByText("CLI 1.0.101");
  expect(api.updateFeishuOffice).toHaveBeenCalledWith(feishuBot.id, true, undefined);
  expect(screen.getByText("base:record:update").parentElement).toHaveTextContent("已授权");
  expect(screen.getByText("更新既有记录字段（不新增）").parentElement).toHaveTextContent("明确指令 + 审批 · 写后回查");
  expect(dlg().getByRole("switch", { name: "启用个人飞书办公授权" })).toHaveAttribute("aria-checked", "true");
  const desktopSwitch = () => screen.getByRole("switch", { name: "设为桌面默认飞书办公应用" });
  expect(desktopSwitch()).toHaveAttribute("aria-checked", "true");
  fireEvent.click(desktopSwitch());
  await waitFor(() => expect(api.updateFeishuOffice).toHaveBeenLastCalledWith(feishuBot.id, true, false));
  await waitFor(() => expect(desktopSwitch()).toHaveAttribute("aria-checked", "false"));

  fireEvent.click(dlg().getByRole("switch", { name: "启用个人飞书办公授权" }));
  await waitFor(() => expect(api.updateFeishuOffice).toHaveBeenLastCalledWith(feishuBot.id, false, undefined));

  fireEvent.click(dlg().getByRole("button", { name: "启用并检查" }));
  await screen.findByText("CLI 1.0.101");
  fireEvent.click(dlg().getByRole("button", { name: "撤销授权" }));
  await waitFor(() => expect(api.revokeFeishuOffice).toHaveBeenCalledWith(feishuBot.id));
  await waitFor(() => expect(dlg().queryByRole("button", { name: "撤销授权" })).toBeNull());
});

it("MPC-15 runs OAuth login with polling, external URL and retry/cancel without exposing device codes", async () => {
  setBots([feishuBot]);
  api.updateFeishuOffice.mockResolvedValue(fsReady());
  api.startFeishuOfficeLogin
    .mockResolvedValueOnce(loginStart(flowId1))
    .mockResolvedValueOnce(loginStart(flowId2))
    .mockResolvedValueOnce(loginStart(flowId1));
  api.pollFeishuOfficeLogin
    .mockResolvedValueOnce({ status: "pending", office: fsDisabled })
    .mockRejectedValueOnce(new Error("network blip"))
    .mockResolvedValueOnce({ status: "ready", office: fsReady() })
    .mockResolvedValueOnce({ status: "denied", error: "denied", office: fsDisabled })
    .mockResolvedValue({ status: "pending", office: fsDisabled });

  await mount("飞书");
  openDetail("Mira Lab");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  fireEvent.click(button("飞书办公"));
  await flush();
  fireEvent.click(dlg().getByRole("button", { name: "OAuth 授权登录" }));
  await flush();
  expect(api.startFeishuOfficeLogin).toHaveBeenCalledWith(feishuBot.id);
  expect(desktop.openExternalUrl).toHaveBeenCalledWith(verificationUrl);
  expect(screen.getByText(verificationUrl)).toBeInTheDocument();
  expect(screen.getByText(/等待浏览器完成 OAuth 授权/)).toBeInTheDocument();
  expect(dlg().getByRole("status")).not.toHaveTextContent("暂不可用");
  expect(dlg().getByRole("button", { name: "启用并检查" })).toBeDisabled();
  expect(document.body.textContent).not.toContain("deviceCode");
  expect(document.body.textContent).not.toContain("device_code");

  await flush(1000);
  expect(api.pollFeishuOfficeLogin).toHaveBeenCalledTimes(1);
  expect(api.pollFeishuOfficeLogin).toHaveBeenLastCalledWith(feishuBot.id, flowId1);
  // Pending poll re-polls at 1500ms; a poll network error then retries after 2000ms.
  await flush(1500);
  expect(api.pollFeishuOfficeLogin).toHaveBeenCalledTimes(2);
  expect(screen.getByText(/等待浏览器完成 OAuth 授权/)).toBeInTheDocument();
  await flush(1999);
  expect(api.pollFeishuOfficeLogin).toHaveBeenCalledTimes(2);
  await flush(1);
  expect(api.pollFeishuOfficeLogin).toHaveBeenCalledTimes(3);
  expect(screen.getByText("CLI 1.0.101")).toBeInTheDocument();

  // Second flow is denied and surfaces role="alert".
  fireEvent.click(dlg().getByRole("button", { name: "重新 OAuth 授权" }));
  await flush();
  expect(api.pollFeishuOfficeLogin).toHaveBeenCalledTimes(3);
  await flush(1000);
  expect(screen.getByRole("alert")).toHaveTextContent("你拒绝了本次授权或权限不足");

  // Third flow is explicitly cancelled by the user (refresh reset state to disabled).
  fireEvent.click(dlg().getByRole("button", { name: "OAuth 授权登录" }));
  await flush();
  fireEvent.click(dlg().getByRole("button", { name: "取消授权" }));
  await flush();
  expect(api.cancelFeishuOfficeLogin).toHaveBeenCalledWith(feishuBot.id, flowId1);
  expect(screen.queryByText(verificationUrl)).toBeNull();
});

it("MPC-15 expires login links, cancels pending login on close, and shows CLI install hints", async () => {
  setBots([feishuBot]);
  api.getFeishuOffice.mockResolvedValue({ enabled: false, state: "missing", tools: [] });
  api.startFeishuOfficeLogin.mockResolvedValue(loginStart(flowId2));
  api.pollFeishuOfficeLogin.mockResolvedValue({ status: "expired", error: "unavailable", office: fsDisabled });

  await mount("飞书");
  openDetail("Mira Lab");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  fireEvent.click(button("飞书办公"));
  await flush();
  expect(dlg().getByText("npm install -g @larksuite/cli")).toBeInTheDocument();
  expect(dlg().getByText("缺少官方 CLI")).toBeInTheDocument();

  fireEvent.click(dlg().getByRole("button", { name: "OAuth 授权登录" }));
  await flush();
  await flush(1000);
  expect(screen.getByRole("alert")).toHaveTextContent("授权链接已过期，请重新发起 OAuth 授权");

  fireEvent.click(dlg().getByRole("button", { name: "OAuth 授权登录" }));
  await flush();
  expect(screen.getByText(verificationUrl)).toBeInTheDocument();
  fireEvent.keyDown(window, { key: "Escape" });
  await flush();
  expect(queryModalDialog()).toBeNull();
  expect(api.cancelFeishuOfficeLogin).toHaveBeenLastCalledWith(feishuBot.id, flowId2);

  api.getFeishuOffice.mockResolvedValue({ enabled: false, state: "version", tools: [] });
  fireEvent.click(button("飞书办公"));
  await flush();
  expect(dlg().getByText("npm install -g @larksuite/cli")).toBeInTheDocument();
  expect(dlg().getByText("CLI 版本不支持")).toBeInTheDocument();
});

const qqBot = {
  id: "cap-qq", instanceId: "qq-org", enabled: true, name: "QQ Bot", type: "qq.bot",
  config: { appId: "102000001" },
};

it("sets up a QQ bot with the quick-create entry, validates and connects only on request", async () => {
  const qqInstances: any[] = [];
  api.getIntegrationInstances.mockImplementation(async ({ provider }: any) => ({
    instances: provider === "qq" ? qqInstances : [{ id: "org", enabled: true, capabilities: [bot] }],
  }));
  api.createIntegrationInstance.mockResolvedValue({ instance: { id: "qq-org" } });
  api.createIntegrationCapability.mockResolvedValue({ capability: qqBot });
  await mount("QQ");
  fireEvent.click(button("添加 QQ 机器人"));
  expect(screen.getByRole("link", { name: /QQ 快速创建入口/ })).toHaveAttribute("href", "https://q.qq.com/qqbot/openclaw/");
  const secret = screen.getByLabelText("App Secret");
  expect(secret).toHaveAttribute("type", "password");
  fireEvent.change(screen.getByLabelText("App ID"), { target: { value: "102000001" } });
  expect(button("保存并连接")).toBeDisabled();
  fireEvent.change(secret, { target: { value: "test-key" } });
  fireEvent.click(button("保存并连接"));
  await waitFor(() => expect(api.startIntegrationCapability).toHaveBeenCalledWith("cap-qq"));
  expect(api.createIntegrationInstance).toHaveBeenCalledWith({ provider: "qq", name: "QQ" });
  expect(api.createIntegrationCapability).toHaveBeenCalledWith({
    provider: "qq", type: "qq.bot", instanceId: "qq-org", name: "102000001", enabled: true,
    config: { appId: "102000001", appSecret: "test-key" },
  });
  expect(api.startIntegrationCapability).toHaveBeenCalledTimes(1);
});

it("edits a stored QQ bot without resending the secret or starting a second connection", async () => {
  api.getIntegrationInstances.mockImplementation(async ({ provider }: any) => ({
    instances: provider === "qq" ? [{ id: "qq-org", enabled: true, capabilities: [qqBot] }] : [],
  }));
  api.updateIntegrationCapability.mockResolvedValue({ capability: qqBot });
  await mount("QQ");
  expect(screen.getByText("QQ Bot")).toBeInTheDocument();
  fireEvent.click(button("QQ Bot"));
  fireEvent.click(drawer().getByRole("button", { name: "连接配置" }));
  const secret = screen.getByLabelText("App Secret");
  expect(secret).toHaveValue("");
  expect(secret).toHaveAttribute("placeholder", "已保存，留空不修改");
  fireEvent.click(button("保存"));
  await waitFor(() => expect(api.updateIntegrationCapability).toHaveBeenCalledWith("cap-qq", {
    name: "QQ Bot", enabled: true, config: { appId: "102000001" },
  }));
  expect(api.startIntegrationCapability).not.toHaveBeenCalled();
});

it("MPC-20 separates message connection from Feishu personal OAuth without repeating status columns", async () => {
  setBots([feishuBot]);
  api.getIntegrationCapabilityStatus.mockResolvedValue({
    enabled: true, hasSecret: true, status: "connected", lastError: null, lastConnectedAt: null,
  });
  api.getFeishuOffice.mockResolvedValue({ ...fsDisabled, requestedScopes: fsAllScopes });
  await mount("飞书");
  openDetail("Mira Lab");
  const state = drawer().getByTestId("channel-state");
  expect(state).toHaveTextContent("已连接");
  expect(state).not.toHaveTextContent("OAuth");
  expect(state).not.toHaveTextContent("已配置");
  expect(drawer().getByTestId("office-entry")).toHaveTextContent("未启用");
});

it("MPC-20 revoking personal OAuth does not mark the connected Feishu robot as disconnected", async () => {
  setBots([feishuBot]);
  api.getIntegrationCapabilityStatus.mockResolvedValue({
    enabled: true, hasSecret: true, status: "connected", lastError: null, lastConnectedAt: null,
  });
  let office = fsReady();
  api.getFeishuOffice.mockImplementation(async () => office);
  api.revokeFeishuOffice.mockImplementation(async () => { office = fsDisabled; return office; });
  await mount("飞书");
  openDetail("Mira Lab");
  expect(drawer().getByTestId("channel-state")).toHaveTextContent("已连接");
  fireEvent.click(button("飞书办公"));
  await screen.findByText("CLI 1.0.101");
  fireEvent.click(dlg().getByRole("button", { name: "撤销授权" }));
  await waitFor(() => expect(api.revokeFeishuOffice).toHaveBeenCalledWith(feishuBot.id));
  await waitFor(() => expect(dlg().queryByRole("button", { name: "撤销授权" })).toBeNull());
  // Message connection stays connected; the office entry updates from the onChanged refresh.
  expect(drawer().getByTestId("channel-state")).toHaveTextContent("已连接");
  await waitFor(() => expect(drawer().getByTestId("office-entry")).toHaveTextContent("未启用"));
});

it("MPC-20 shows actual extra scopes, missing operation scopes and the limits of default lists", async () => {
  setBots([feishuBot]);
  api.getFeishuOffice.mockResolvedValue({
    ...fsReady(),
    grantedScopes: fsAllScopes.filter(scope => scope !== "base:record:update"),
    missingScopes: ["base:record:update"],
    actualScopes: [...fsAllScopes.filter(scope => scope !== "base:record:update"), "sheets:spreadsheet:readonly"],
    operations: fsAllOperations.map(item => item.id === "feishu_base_record_update"
      ? { ...item, available: false, missingScopes: ["base:record:update"] } : item),
    tools: fsAllTools.filter(id => id !== "feishu_base_record_update"),
  });
  await mount("飞书");
  openDetail("Mira Lab");
  fireEvent.click(button("飞书办公"));
  await screen.findByText("CLI 1.0.101");
  expect(dlg().getByText(/默认范围已授权 5\/6，额外 1 项/)).toBeInTheDocument();
  fireEvent.click(dlg().getByText(/默认范围已授权 5\/6，额外 1 项/));
  expect(dlg().getByText("sheets:spreadsheet:readonly")).toBeInTheDocument();
  expect(dlg().getByText("缺少 base:record:update")).toBeInTheDocument();
  expect(dlg().getByText(/默认范围与下列 7 项已接入操作不等于全部权限/)).toBeInTheDocument();
  expect(screen.getByText("base:record:update").parentElement).toHaveTextContent("未授权");
});

it("MPC-20 labels unavailable Feishu scope and operation evidence as cannot-determine-yet", async () => {
  setBots([feishuBot]);
  api.getFeishuOffice.mockResolvedValue({ enabled: false, state: "unauthorized", tools: [], requestedScopes: fsAllScopes });
  await mount("飞书");
  openDetail("Mira Lab");
  fireEvent.click(button("飞书办公"));
  await screen.findByText("授权已失效");
  expect(dlg().getByText(/当前身份实际授权 · 暂无法判断/)).toBeInTheDocument();
  expect(dlg().getAllByText("暂无法判断").length).toBeGreaterThan(6);
  expect(dlg().getByText("暂无法判断：需要先完成个人 OAuth 授权并通过校验。")).toBeInTheDocument();
});

it("MPC-20 drops the previous instance's Feishu Office data when the selected robot changes", async () => {
  const robotA = { ...feishuBot, id: "cap-fs-a", instanceId: "lark-a", name: "Feishu A" };
  const robotB = { ...feishuBot, id: "cap-fs-b", instanceId: "lark-b", name: "Feishu B" };
  let resolveA!: (value: unknown) => void;
  let resolveB!: (value: unknown) => void;
  const deferredA = new Promise(resolve => { resolveA = resolve; });
  const deferredB = new Promise(resolve => { resolveB = resolve; });
  api.getFeishuOffice.mockImplementation((id: string) => id === robotA.id ? deferredA : deferredB);
  const { rerender } = render(<ModalProvider><FeishuOfficeDialog robot={robotA} onClose={() => {}} /></ModalProvider>);
  await waitFor(() => expect(api.getFeishuOffice).toHaveBeenCalledWith(robotA.id));
  rerender(<ModalProvider><FeishuOfficeDialog robot={robotB} onClose={() => {}} /></ModalProvider>);
  await waitFor(() => expect(api.getFeishuOffice).toHaveBeenCalledWith(robotB.id));
  resolveB(fsReady());
  await screen.findByText("CLI 1.0.101");
  expect(screen.getByText(/额外 0 项/)).toBeInTheDocument();
  // The old instance answers after the switch; it must not replace B's data.
  resolveA({ ...fsReady(), actualScopes: [...fsAllScopes, "legacy:old:scope"] });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(screen.getByText(/额外 0 项/)).toBeInTheDocument();
  expect(screen.queryByText(/额外 1 项/)).toBeNull();
  expect(screen.queryByText("CLI 1.0.101")).toBeInTheDocument();
});

it("MPC-20 gives credential errors a config repair path without clearing saved fields", async () => {
  setBots([feishuBot]);
  api.getIntegrationCapabilityStatus.mockResolvedValue({
    enabled: true, hasSecret: true, status: "error", lastError: "unauthorized", lastConnectedAt: null,
  });
  api.getFeishuOffice.mockResolvedValue({ ...fsDisabled, requestedScopes: fsAllScopes });
  await mount("飞书");
  openDetail("Mira Lab");
  const alert = drawer().getByRole("alert");
  expect(alert).toHaveTextContent("请核对机器人凭据");
  fireEvent.click(within(alert).getByRole("button", { name: "检查配置" }));
  const dialog = modalDialog();
  expect(within(dialog).getByLabelText("App ID")).toHaveValue(appId);
  const secret = within(dialog).getByLabelText("App Secret");
  expect(secret).toHaveValue("");
  expect(secret).toHaveAttribute("placeholder", "已保存，留空不修改");
});

it("MPC-20 offers retry for a network error and keeps config when live status is unavailable", async () => {
  setBots([feishuBot]);
  api.getIntegrationCapabilityStatus.mockResolvedValue({
    enabled: true, hasSecret: true, status: "error", lastError: "network", lastConnectedAt: null,
  });
  api.startIntegrationCapability.mockResolvedValue({
    enabled: true, hasSecret: true, status: "connected", lastError: null, lastConnectedAt: null,
  });
  await mount("飞书");
  openDetail("Mira Lab");
  fireEvent.click(within(drawer().getByRole("alert")).getByRole("button", { name: "重试" }));
  await waitFor(() => expect(api.startIntegrationCapability).toHaveBeenCalledWith(feishuBot.id));

  api.getIntegrationCapabilityStatus.mockRejectedValue(new Error("temporarily unavailable"));
  api.getIntegrationInstances.mockResolvedValue({
    instances: [{ id: "lark-org", enabled: true, capabilities: [{ ...feishuBot, hasSecret: true }] }],
  });
  await act(async () => { fireEvent.click(button("刷新")); });
  openDetail("Mira Lab");
  expect(drawer().getByTestId("channel-state")).toHaveTextContent("状态未知");
  fireEvent.click(drawer().getByRole("button", { name: "连接配置" }));
  expect(screen.getByLabelText("App Secret")).toHaveAttribute("placeholder", "已保存，留空不修改");
});

it("MPC-20 shows WeChat login-expiry as an authorization problem with a re-scan entry", async () => {
  api.listWeixinInstances.mockResolvedValue([
    { ...peer, status: "error", threadId: null, lastError: "login_expired" },
  ]);
  await mount("微信");
  fireEvent.click(button("wx-a"));
  expect(drawer().getByRole("alert")).toHaveTextContent("请重新扫码");
  expect(within(drawer().getByRole("alert")).getByRole("button", { name: "重新扫码" })).toBeInTheDocument();
  expect(drawer().getByTestId("channel-state")).toHaveTextContent("连接异常");
});

it("MPC-20 saves WeCom only on request and reports a failed connect attempt", async () => {
  await mount();
  openDetail("Mira");
  fireEvent.click(drawer().getByRole("button", { name: "连接配置" }));
  api.updateIntegrationCapability.mockResolvedValue({ capability: bot });
  api.startIntegrationCapability.mockResolvedValue({
    enabled: true, hasSecret: true, status: "error", lastError: "unauthorized", lastConnectedAt: null,
  });
  expect(button("保存并连接")).toBeInTheDocument();
  fireEvent.click(button("保存并连接"));
  await waitFor(() => expect(api.startIntegrationCapability).toHaveBeenCalledWith("cap"));
  expect(api.updateIntegrationCapability).toHaveBeenCalledWith("cap", expect.objectContaining({
    config: { botId: "wc-a", mentionName: "米拉" },
  }));
});

it("MPC-20 removes one bot while another instance stays usable", async () => {
  const secondBot = { ...feishuBot, id: "cap-fs-2", instanceId: "lark-two", name: "Mira Two" };
  let removed = false;
  api.getIntegrationInstances.mockImplementation(async ({ provider }: any) => ({
    instances: provider === "lark" ? [
      { id: "lark-org", enabled: true, capabilities: removed ? [] : [feishuBot] },
      { id: "lark-two", enabled: true, capabilities: [secondBot] },
    ] : [],
  }));
  api.getFeishuOffice.mockResolvedValue({ ...fsDisabled, requestedScopes: fsAllScopes });
  api.deleteIntegrationCapability.mockImplementation(async (id: string) => {
    if (id === feishuBot.id) removed = true;
    return { deleted: true };
  });
  api.startIntegrationCapability.mockResolvedValue({
    enabled: true, hasSecret: true, status: "connected", lastError: null, lastConnectedAt: null,
  });
  await mount("飞书");
  fireEvent.click(button("Mira Lab"));
  fireEvent.click(drawer().getByRole("button", { name: "移除机器人" }));
  fireEvent.click(within(modalDialog()).getByRole("button", { name: "移除机器人" }));
  await waitFor(() => expect(api.deleteIntegrationCapability).toHaveBeenCalledWith(feishuBot.id));
  await waitFor(() => expect(screen.queryByText("Mira Lab")).toBeNull());
  expect(button("Mira Two")).toBeInTheDocument();
  fireEvent.click(button("Mira Two"));
  fireEvent.click(drawer().getByRole("button", { name: "启动" }));
  await waitFor(() => expect(api.startIntegrationCapability).toHaveBeenCalledWith(secondBot.id));
});

it("MPC-20 creates a WeCom bot through the minimal form and starts only on save & connect", async () => {
  api.getIntegrationInstances.mockResolvedValue({ instances: [] });
  api.createIntegrationInstance.mockResolvedValue({ instance: { id: "wc-new" } });
  api.createIntegrationCapability.mockResolvedValue({
    capability: { ...bot, id: "wc-new-cap", instanceId: "wc-new", name: "wc-new", config: { botId: "wc-new" } },
  });
  api.startIntegrationCapability.mockResolvedValue({
    enabled: true, hasSecret: true, status: "connected", lastError: null, lastConnectedAt: null,
  });
  await mount();
  fireEvent.click(button("添加机器人"));
  fireEvent.change(screen.getByLabelText("Bot ID"), { target: { value: "wc-new" } });
  fireEvent.change(screen.getByLabelText("Secret"), { target: { value: "wc-secret" } });
  fireEvent.click(button("保存并连接"));
  await waitFor(() => expect(api.startIntegrationCapability).toHaveBeenCalledWith("wc-new-cap"));
  expect(api.createIntegrationInstance).toHaveBeenCalledWith({ provider: "wecom", name: "企业微信" });
  expect(api.createIntegrationCapability).toHaveBeenCalledWith(expect.objectContaining({
    instanceId: "wc-new", provider: "wecom", type: "wecom.smart_robot",
    config: { botId: "wc-new", mentionName: "", secret: "wc-secret" },
  }));
});

it("renders official local brand SVG icons in the sidebar and channel lists", async () => {
  await mount("微信");
  const nav = document.querySelector('nav[aria-label="消息通道"]')!;
  const expected: Record<string, string> = { "微信": "wechat.svg", "企业微信": "wecom.svg", "飞书": "feishu.svg", "QQ": "qq.svg" };
  for (const [name, file] of Object.entries(expected)) {
    const btn = within(nav).getByRole("button", { name, exact: false });
    const img = btn.querySelector("img")!;
    expect(img, name).not.toBeNull();
    expect(img.getAttribute("src"), name).toContain(file);
  }
});

it("renders a single-line drawer header with brand icon and truncating, larger ID", async () => {
  const longId = "a1bQ7XGKBTTau7paINDLFWKPe5t7RRAxZ23";
  api.getIntegrationInstances.mockResolvedValue({
    instances: [{ id: "org", enabled: true, capabilities: [{ ...bot, name: "苏帕", config: { botId: longId, mentionName: "" } }] }],
  });
  await mount();
  openDetail("苏帕");
  const aside = document.querySelector("aside")!;
  const header = aside.querySelector("header")!;
  expect(header.querySelector("img")?.getAttribute("src")).toContain("wecom.svg");
  expect(header.querySelector(".h-9")).not.toBeNull();
  expect(header.textContent).toBe("苏帕" + longId);
  const idSpan = Array.from(header.querySelectorAll("span")).find(el => el.textContent === longId)!;
  expect(idSpan.className).toContain("truncate");
  expect(idSpan.className).toContain("text-[13px]");
});

it("groups drawer sections by user mental model and separates conversation actions from config", async () => {
  api.listChannelBindings.mockResolvedValue([
    { id: "link", instanceId: "wc-a", channel: "wecom", kind: "direct", audience: "owner", chatId: "me", threadId: "active", remoteApproval: false },
    { id: "grp", instanceId: "wc-a", channel: "wecom", kind: "group", audience: "group", chatId: "room1", threadId: "active", remoteApproval: false },
  ]);
  await mount();
  openDetail("Mira");
  const headings = Array.from(document.querySelectorAll("aside section h3")).map(h => h.textContent);
  expect(headings).toEqual(["绑定对话", "默认设置", "配置与扩展"]);
  expect(drawer().queryByText(/\/进度、\/停止/)).toBeNull();
  expect(drawer().getByRole("button", { name: "对话设置" })).toBeInTheDocument();
  expect(drawer().getByRole("button", { name: "换绑" })).toBeInTheDocument();
  expect(drawer().getAllByRole("button", { name: "解绑" }).length).toBe(2);
  const configBtn = drawer().getByRole("button", { name: "连接配置" });
  expect(configBtn).toHaveTextContent("Bot ID · Secret");
  expect(drawer().getByRole("button", { name: "新对话默认值" })).toHaveTextContent("模型 · 工作区");
  fireEvent.click(drawer().getByRole("button", { name: "换绑" }));
  expect(modalDialog()).toBeInTheDocument();
});
