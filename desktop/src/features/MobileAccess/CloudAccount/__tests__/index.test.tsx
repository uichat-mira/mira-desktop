// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { RelaySettings } from "../../RemoteAccess/RelaySettings";
import CloudAccountPage from "../index";

const localAuth = vi.hoisted(() => ({ token: "signed.local.jwt" as string | null }));
vi.mock("@/app/providers/AuthProvider", () => ({
  useAuth: () => ({
    session: localAuth.token ? { token: localAuth.token, user: { id: 7 } } : null,
    isCheckingSession: false,
  }),
}));

const empty = {
  status: "signed_out" as const,
  account: null,
  hostId: null,
  scopes: [],
  expiresAt: null,
  permissionsConfigured: false,
  message: "",
};

afterEach(() => {
  delete window.cloudAccount;
  vi.restoreAllMocks();
  localAuth.token = "signed.local.jwt";
});

const bridge = () => ({
  syncSession: vi.fn().mockResolvedValue(undefined),
  status: vi.fn().mockResolvedValue(empty),
  signIn: vi.fn().mockResolvedValue({ ...empty, status: "authorizing" }),
  cancelSignIn: vi.fn().mockResolvedValue(empty),
  resetLocalCredentials: vi.fn().mockResolvedValue(empty),
  signOut: vi.fn().mockResolvedValue(empty),
  listDevices: vi.fn().mockResolvedValue([]), openPortal: vi.fn(), refresh: vi.fn(),
  enableRelay: vi.fn(), disableRelay: vi.fn(), readHostPolicy: vi.fn(), updateHostPolicy: vi.fn(),
  subscribe: vi.fn().mockReturnValue(() => {}),
});
const signed = {
  ...empty, status: "signed_in" as const, account: { id: "a", username: "mira-a" },
  localOwnerBound: true, hasSession: true,
};
const accountPage = () => render(<MemoryRouter><CloudAccountPage /></MemoryRouter>);
const relayPage = () => render(<MemoryRouter><RelaySettings /></MemoryRouter>);

describe("Mira ID and independent cloud relay", () => {
  it("does not offer OAuth without the native app", () => {
    accountPage();
    expect(screen.getByText("请在桌面客户端中登录。")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /系统浏览器登录/ })).toBeNull();
  });
  it("does not issue native calls when local login is missing", () => {
    localAuth.token = null;
    const b = window.cloudAccount = bridge();
    accountPage();
    expect(screen.getByText("请先登录本地账号。")).toBeInTheDocument();
    expect(b.status).not.toHaveBeenCalled();
    expect(b.signIn).not.toHaveBeenCalled();
  });
  it("can cancel browser login without choosing phone scopes or starting a Host", async () => {
    const b = window.cloudAccount = bridge();
    accountPage();
    expect(await screen.findByText(/登录后将暂停 Tailscale/)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", {name:"使用系统浏览器登录"}));
    expect(await screen.findByRole("button",{name:"取消授权"})).toBeEnabled();
    expect(b.signIn).toHaveBeenCalledWith(localAuth.token, undefined);
    fireEvent.click(screen.getByRole("button",{name:"取消授权"}));
    expect(await screen.findByRole("button",{name:"使用系统浏览器登录"})).toBeEnabled();
    expect(b.enableRelay).not.toHaveBeenCalled();
  });
  it("requires an explicit action to re-enroll a revoked device", async () => {
    const b = window.cloudAccount = bridge();
    b.status.mockResolvedValue({...empty, canReenroll:true});
    accountPage();
    fireEvent.click(await screen.findByRole("button",{name:"重新登记此设备"}));
    await waitFor(()=>expect(b.signIn).toHaveBeenCalledWith(localAuth.token,true));
  });
  it("offers explicit recovery for unreadable cloud credentials", async () => {
    const b = window.cloudAccount = bridge();
    b.status.mockResolvedValue({...empty,status:"unavailable",canResetCredentials:true});
    accountPage();
    fireEvent.click(await screen.findByRole("button",{name:"重置本机云凭据"}));
    await waitFor(()=>expect(b.resetLocalCredentials).toHaveBeenCalledWith(localAuth.token));
  });
  it("lists devices without opening the browser, then hands off explicitly and signs out", async () => {
    const b = window.cloudAccount = bridge();
    b.status.mockResolvedValue(signed);
    b.listDevices.mockResolvedValue([{id:"device",name:"Mac mini",current:true}]);
    accountPage();
    expect(await screen.findByText("Mac mini")).toBeInTheDocument();
    expect(b.openPortal).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"管理 Mira ID"}));
    await waitFor(()=>expect(b.openPortal).toHaveBeenCalledWith(localAuth.token));
    await waitFor(()=>expect(screen.getByRole("button",{name:"退出 Mira ID"})).toBeEnabled());
    fireEvent.click(screen.getByRole("button",{name:"退出 Mira ID"}));
    await waitFor(()=>expect(screen.queryByText("Mac mini")).toBeNull());
    expect(b.signOut).toHaveBeenCalledWith(localAuth.token);
  });
  it("can disable a paused relay without signing out or reconnecting", async () => {
    const b = window.cloudAccount = bridge();
    b.status.mockResolvedValue({ ...signed, status: "unavailable", relayEnabled: true });
    b.disableRelay.mockResolvedValue({ ...signed, status: "unavailable", relayEnabled: false });
    relayPage();
    expect(await screen.findByText("已暂停")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "关闭云中继" }));
    expect(await screen.findByText("已关闭")).toBeInTheDocument();
    expect(b.disableRelay).toHaveBeenCalledWith(localAuth.token);
    expect(b.signOut).not.toHaveBeenCalled();
    expect(b.enableRelay).not.toHaveBeenCalled();
  });
  it("keeps both modes off until the owner explicitly enables the tool scope", async () => {
    const b = window.cloudAccount = bridge();
    b.status.mockResolvedValue(signed);
    b.enableRelay.mockResolvedValue({...signed,permissionsConfigured:true,hostId:"host",scopes:["tools:read"]});
    b.disableRelay.mockResolvedValue(signed);
    relayPage();
    fireEvent.click(await screen.findByRole("button",{name:"设置云中继"}));
    const tools = screen.getByRole("checkbox", { name: "工具模式" });
    const direct = screen.getByRole("checkbox", { name: "直连模式" });
    expect(tools).not.toBeChecked();
    expect(direct).not.toBeChecked();
    expect(screen.getByText(/权限明细 · 0/).closest("details")).not.toHaveAttribute("open");
    fireEvent.click(tools);
    expect(tools).toBeChecked();
    expect(direct).not.toBeChecked();
    fireEvent.click(direct);
    expect(tools).toBeChecked();
    expect(direct).toBeChecked();
    fireEvent.click(direct);
    expect(tools).toBeChecked();
    expect(direct).not.toBeChecked();
    expect(b.enableRelay).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"开启云中继"}));
    await waitFor(()=>expect(b.enableRelay).toHaveBeenCalledWith(localAuth.token,
      ["tools:read", "tools:invoke", "tools:approve", "tools:control"]));
    fireEvent.click(await screen.findByRole("button",{name:"关闭云中继"}));
    await waitFor(()=>expect(b.disableRelay).toHaveBeenCalledWith(localAuth.token));
    expect(b.signOut).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button",{name:"设置云中继"}));
    expect(screen.getByRole("checkbox",{name:"工具模式"})).not.toBeChecked();
  });
  it("only saves widened Host scope with an explicit signed-in owner confirmation", async () => {
    const owned = {
      ...empty,
      status: "signed_in" as const,
      account: { id: "cloud-a", username: "owner" },
      hostId: "host-1",
      scopes: ["threads:read"],
      permissionsConfigured: true,
      localOwnerBound: true,
    };
    const updateHostPolicy = vi.fn().mockResolvedValue({
      ...owned, scopes: ["threads:read", "messages:read"],
    });
    const readHostPolicy = vi.fn().mockResolvedValue({
      revision: 7, scopes: ["threads:read"],
    });
    window.cloudAccount = { ...bridge(),
      status: vi.fn().mockResolvedValue(owned), readHostPolicy,
      signIn: vi.fn(), updateHostPolicy, cancelSignIn: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    relayPage();
    const edit = await screen.findByRole("button", { name: "调整 Host 权限上限" });
    expect(updateHostPolicy).not.toHaveBeenCalled();
    fireEvent.click(edit);
    await waitFor(() => expect(readHostPolicy).toHaveBeenCalledWith("signed.local.jwt"));
    await screen.findByLabelText("直连模式");
    fireEvent.click(screen.getByText(/权限明细 · 1/));
    fireEvent.click(screen.getByLabelText("读取消息"));
    expect(updateHostPolicy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保存 Host 授权" }));
    await waitFor(() => expect(updateHostPolicy).toHaveBeenCalledWith(
      ["threads:read", "messages:read"], 7, "signed.local.jwt",
    ));
    expect(await screen.findByText("部分开放 · 2/7")).toBeInTheDocument();
    fireEvent.click(screen.getByText(/权限明细 · 2/));
    expect(screen.getByText("读取消息")).toBeInTheDocument();
  });

  it("seeds editor from fresh server scopes, not an older wider local cache", async () => {
    const cached = {
      ...empty, status: "signed_in" as const,
      account: { id: "cloud-a", username: "owner" },
      hostId: "host-1", scopes: ["threads:read", "messages:read"],
      permissionsConfigured: true, localOwnerBound: true,
    };
    const latest = vi.fn().mockResolvedValue({ revision: 18, scopes: ["threads:read"] });
    const write = vi.fn().mockResolvedValue({ ...cached, scopes: ["threads:read"] });
    window.cloudAccount = { ...bridge(),
      status: vi.fn().mockResolvedValue(cached),
      readHostPolicy: latest, updateHostPolicy: write,
      signIn: vi.fn(), cancelSignIn: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    relayPage();
    fireEvent.click(await screen.findByRole("button", { name: "调整 Host 权限上限" }));
    const mode = await screen.findByLabelText("直连模式");
    expect(mode).toBePartiallyChecked();
    fireEvent.click(screen.getByText(/权限明细 · 1/));
    const input = screen.getByLabelText("读取消息");
    expect(input).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "保存 Host 授权" }));
    await waitFor(() => expect(write).toHaveBeenCalledWith(
      ["threads:read"], 18, "signed.local.jwt",
    ));
    expect(latest).toHaveBeenCalledOnce();
  });

  it("cancels edited mode selections without updating the saved ceiling", async () => {
    const owned = {
      ...empty, status: "signed_in" as const,
      account: { id: "cloud-a", username: "owner" }, hostId: "host-1",
      scopes: ["threads:read"], permissionsConfigured: true, localOwnerBound: true,
    };
    const updateHostPolicy = vi.fn();
    window.cloudAccount = { ...bridge(),
      status: vi.fn().mockResolvedValue(owned),
      readHostPolicy: vi.fn().mockResolvedValue({ revision: 18, scopes: ["threads:read"] }),
      updateHostPolicy, signIn: vi.fn(), cancelSignIn: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn(), subscribe: vi.fn().mockReturnValue(() => {}),
    };
    relayPage();
    fireEvent.click(await screen.findByRole("button", { name: "调整 Host 权限上限" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "工具模式" }));
    fireEvent.click(screen.getByRole("button", { name: "取消", exact: true }));
    expect(updateHostPolicy).not.toHaveBeenCalled();
    expect(screen.getByText("部分开放 · 1/7")).toBeInTheDocument();
    expect(screen.getByText("未开放 · 0/4")).toBeInTheDocument();
  });

  it("does not expose the editor when the fresh Cloud Auth policy fails to load", async () => {
    const owned = {
      ...empty, status: "signed_in" as const,
      account: { id: "cloud-a", username: "owner" },
      hostId: "host-1", scopes: ["threads:read"],
      permissionsConfigured: true, localOwnerBound: true,
    };
    const write = vi.fn();
    window.cloudAccount = { ...bridge(),
      status: vi.fn().mockResolvedValue(owned),
      readHostPolicy: vi.fn().mockRejectedValue(new Error("Cloud Auth 不可用")),
      updateHostPolicy: write, signIn: vi.fn(), cancelSignIn: vi.fn(),
       resetLocalCredentials: vi.fn(), signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    relayPage();
    fireEvent.click(await screen.findByRole("button", { name: "调整 Host 权限上限" }));
    expect(await screen.findByText("Cloud Auth 不可用")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存 Host 授权" })).not.toBeInTheDocument();
    expect(write).not.toHaveBeenCalled();
  });

  it("does not offer Host ceiling editing to a Cloud Session without local owner binding", async () => {
    const unbound = {
      ...empty, status: "signed_in" as const,
      account: { id: "cloud-a", username: "owner" },
      hostId: "host-1",
      scopes: ["threads:read"], permissionsConfigured: true,
      localOwnerBound: false,
    };
    const updateHostPolicy = vi.fn();
    window.cloudAccount = { ...bridge(),
      status: vi.fn().mockResolvedValue(unbound),
      signIn: vi.fn(), updateHostPolicy, cancelSignIn: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    relayPage();
    expect(await screen.findByText(/手机访问仍被拒绝/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "调整 Host 权限上限" }))
      .not.toBeInTheDocument();
    expect(updateHostPolicy).not.toHaveBeenCalled();
  });

});
