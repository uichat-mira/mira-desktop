// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  delete window.cloudServices;
  vi.restoreAllMocks();
  localAuth.token = "signed.local.jwt";
});

describe("DSK-005 Mira ID page", () => {
  it("fails closed in a non-native shell without prompting for a password or local JWT", () => {
    render(<CloudAccountPage />);
    expect(screen.getByText(/当前版本不支持登录 Mira ID/)).toBeInTheDocument();
    expect(screen.getByText("移动访问")).toBeInTheDocument();
    expect(document.querySelector("section img")).toHaveAttribute("src", expect.stringContaining("mira-id-app.svg"));
    expect(screen.getByRole("heading", { name: "Mira ID", exact: true }).closest(".max-w-none")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /登录 Mira ID/ })).not.toBeInTheDocument();
  });

  it("aggregates authorized services by app, shows network failure and removes revoked services", async () => {
    const user = { id: "owner", username: "cloud-owner" };
    window.cloudAccount = {
      status: vi.fn().mockResolvedValue({ ...empty, status: "signed_in", account: user }),
      setLocalSession: vi.fn(), retrySession: vi.fn(), signIn: vi.fn(), signOut: vi.fn(), cancelSignIn: vi.fn(),
      readHostPolicy: vi.fn(), updateHostPolicy: vi.fn(), retryRelay: vi.fn(),
      resetLocalCredentials: vi.fn(), subscribe: vi.fn().mockReturnValue(() => {}),
    };
    const service = { key: "one", serviceId: "mail", name: "Mail", enabled: false, allowAgent: false,
      state: "idle", scopes: ["mail.read"], tools: [] };
    const apps = [{ appId: "app-mail", name: "Office", origin: "https://office.example",
      services: [service, { ...service, key: "two", name: "Calendar", enabled: true }] }];
    let notify = () => {};
    const change = vi.fn();
    window.cloudServices = {
      status: vi.fn().mockResolvedValueOnce({ phase: "ready", apps, conflicts: 0 })
        .mockResolvedValueOnce({ phase: "unavailable", apps, conflicts: 0 })
        .mockResolvedValue({ phase: "ready", apps: [], conflicts: 0 }),
      subscribe(listener) { notify = listener; return () => {}; },
      change, refresh: vi.fn(async () => notify()), brand: vi.fn(),
    };
    render(<CloudAccountPage />);
    fireEvent.click(await screen.findByText("Office"));
    expect(screen.getByText("1 / 2 已启用")).toBeVisible();
    expect(screen.getByText("Calendar")).toBeVisible();
    expect(screen.queryByRole("button", { name: /启用|停用/ })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByText(/暂时无法刷新授权/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /启用|停用/ })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByText(/暂无可在本机使用/)).toBeVisible();
    expect(screen.queryByText("Office")).toBeNull();
    expect(change).not.toHaveBeenCalled();
    expect(window.cloudAccount.retryRelay).not.toHaveBeenCalled();
  });

  it("explains automatic Relay and TS exclusion but requests no phone permissions by default", async () => {
    const signIn = vi.fn().mockResolvedValue({ ...empty, status: "authorizing" });
    const signOut = vi.fn().mockResolvedValue(empty);
    const status = vi.fn().mockResolvedValue(empty);
    const subscribe = vi.fn().mockReturnValue(() => {});
    window.cloudAccount = {
      setLocalSession: vi.fn(), retrySession: vi.fn(),
      readHostPolicy: vi.fn(), updateHostPolicy: vi.fn(), signIn, cancelSignIn: vi.fn(), retryRelay: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut, status, subscribe };
    render(<CloudAccountPage />);
    await screen.findByText("尚未登录");
    expect(screen.getByText(/登录后自动开启云中继，暂停 Tailscale 直连/)).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "工具模式" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: /登录 Mira ID/ }));
    await waitFor(() => expect(signIn).toHaveBeenCalledWith([], "signed.local.jwt", false));
    expect(window.cloudAccount.retryRelay).not.toHaveBeenCalled();
    expect(subscribe).toHaveBeenCalled();
  });

  it("offers two independent modes and submits only the explicit tool mode", async () => {
    const signIn = vi.fn().mockResolvedValue({ ...empty, status: "authorizing" });
    window.cloudAccount = {
      setLocalSession: vi.fn(), retrySession: vi.fn(),
      status: vi.fn().mockResolvedValue(empty), signIn, retryRelay: vi.fn(),
      cancelSignIn: vi.fn(), resetLocalCredentials: vi.fn(), readHostPolicy: vi.fn(), updateHostPolicy: vi.fn(),
      signOut: vi.fn(), subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    const tools = await screen.findByRole("checkbox", { name: "工具模式" });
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
    fireEvent.click(screen.getByRole("button", { name: /登录 Mira ID/ }));
    await waitFor(() => expect(signIn).toHaveBeenCalledWith(
      ["tools:read", "tools:invoke", "tools:approve", "tools:control"], "signed.local.jwt", false));
    expect(window.cloudAccount.retryRelay).not.toHaveBeenCalled();
  });

  it("offers re-enrollment after Cloud Auth identifies a revoked device", async () => {
    const signIn = vi.fn().mockResolvedValue({ ...empty, status: "authorizing" });
    window.cloudAccount = {
      setLocalSession: vi.fn(), retrySession: vi.fn(),
      readHostPolicy: vi.fn(), updateHostPolicy: vi.fn(),
      status: vi.fn().mockResolvedValue({ ...empty, canReenroll: true }),
      signIn, cancelSignIn: vi.fn(), retryRelay: vi.fn(), resetLocalCredentials: vi.fn(),
      signOut: vi.fn(), subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    const reenroll = await screen.findByRole("button", { name: "重新登记此设备" });
    expect(screen.queryByRole("button", { name: /登录 Mira ID/ })).not.toBeInTheDocument();
    fireEvent.click(reenroll);
    await waitFor(() => expect(signIn).toHaveBeenCalledWith([], "signed.local.jwt", true));
    expect(await screen.findByRole("button", { name: "取消本次授权" })).toBeEnabled();
  });

  it("provides a cancel action during browser authorization and returns to sign-in", async () => {
    const signIn = vi.fn().mockResolvedValue({ ...empty, status: "authorizing" });
    const cancelSignIn = vi.fn().mockResolvedValue(empty);
    window.cloudAccount = {
      setLocalSession: vi.fn(), retrySession: vi.fn(),
      readHostPolicy: vi.fn(), updateHostPolicy: vi.fn(),
      status: vi.fn().mockResolvedValue(empty),
      signIn, cancelSignIn, retryRelay: vi.fn(), resetLocalCredentials: vi.fn(),
      signOut: vi.fn().mockResolvedValue(empty),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    await screen.findByText("尚未登录");
    fireEvent.click(screen.getByRole("button", { name: /登录 Mira ID/ }));
    fireEvent.click(await screen.findByRole("button", { name: "取消本次授权" }));
    await waitFor(() => expect(cancelSignIn).toHaveBeenCalledWith("signed.local.jwt"));
    expect(await screen.findByText("尚未登录")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /登录 Mira ID/ })).toBeEnabled();
  });

  it("revalidates an unavailable session without OAuth or Host setup", async () => {
    const signed = { ...empty, status: "signed_in", account: { id: "a", username: "owner" } };
    const retrySession = vi.fn().mockResolvedValue(signed);
    window.cloudAccount = {
      status: vi.fn().mockResolvedValue({ ...signed, status: "unavailable" }),
      setLocalSession: vi.fn(), retrySession, subscribe: vi.fn().mockReturnValue(() => {}),
      signIn: vi.fn(), signOut: vi.fn(), cancelSignIn: vi.fn(), resetLocalCredentials: vi.fn(),
      retryRelay: vi.fn(), readHostPolicy: vi.fn(), updateHostPolicy: vi.fn(),
    };
    render(<CloudAccountPage />);
    fireEvent.click(await screen.findByRole("button", { name: "重新验证" }));
    expect(await screen.findByText("已登录")).toBeInTheDocument();
    expect(retrySession).toHaveBeenCalledWith("signed.local.jwt");
    expect(window.cloudAccount.signIn).not.toHaveBeenCalled();
    expect(window.cloudAccount.retryRelay).not.toHaveBeenCalled();
  });

  it("allows retry after Host failure without a second OAuth login", async () => {
    const signed = { ...empty, status: "signed_in", account: { id: "a", username: "owner" }, localOwnerBound: true };
    const retryRelay = vi.fn()
      .mockResolvedValueOnce({ ...signed, message: "未能开启云中继" })
      .mockResolvedValueOnce({ ...signed, permissionsConfigured: true, hostId: "h1" });
    const signIn = vi.fn();
    window.cloudAccount = {
      setLocalSession: vi.fn(), retrySession: vi.fn(),
      status: vi.fn().mockResolvedValue(signed), signIn, retryRelay,
      cancelSignIn: vi.fn(), resetLocalCredentials: vi.fn(), readHostPolicy: vi.fn(), updateHostPolicy: vi.fn(),
      signOut: vi.fn(), subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    fireEvent.click(await screen.findByRole("button", { name: "重试云中继" }));
    expect(await screen.findByText(/未能开启云中继/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "重试云中继" }));
    expect(await screen.findByText(/云中继已配置，可在「远程连接」调整手机权限/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /重试云中继|关闭云中继/ })).toBeNull();
    expect(retryRelay).toHaveBeenCalledWith([], "signed.local.jwt");
    expect(signIn).not.toHaveBeenCalled();
  });

  it("offers explicit recovery for unreadable Cloud credentials", async () => {
    const resetLocalCredentials = vi.fn().mockResolvedValue(empty);
    window.cloudAccount = {
      setLocalSession: vi.fn(), retrySession: vi.fn(),
      readHostPolicy: vi.fn(), updateHostPolicy: vi.fn(),
      status: vi.fn().mockResolvedValue({
        ...empty, status: "unavailable",
        canResetCredentials: true,
        message: "本机加密 Mira ID 凭据无法读取",
      }),
      signIn: vi.fn(), cancelSignIn: vi.fn(), retryRelay: vi.fn(),
      resetLocalCredentials, signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    fireEvent.click(await screen.findByRole("button", { name: "重置本机 Mira ID 凭据" }));
    await waitFor(() => expect(resetLocalCredentials).toHaveBeenCalledWith("signed.local.jwt"));
    expect(await screen.findByText("尚未登录")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /登录 Mira ID/ })).toBeEnabled();
  });

  it("keeps a second cloud login independent of the previous Host scopes", async () => {
    let notify: ((state: Awaited<ReturnType<NonNullable<Window["cloudAccount"]>["status"]>>) => void) | undefined;
    const signIn = vi.fn().mockResolvedValue({ ...empty, status: "authorizing" });
    const signOut = vi.fn().mockResolvedValue(empty);
    window.cloudAccount = {
      setLocalSession: vi.fn(), retrySession: vi.fn(),
      readHostPolicy: vi.fn(), updateHostPolicy: vi.fn(),
      status: vi.fn().mockResolvedValue(empty), signIn,
      cancelSignIn: vi.fn(), retryRelay: vi.fn(), resetLocalCredentials: vi.fn(),
      signOut, subscribe: vi.fn().mockImplementation((listener) => {
        notify = listener;
        return () => {};
      }),
    };
    render(<CloudAccountPage />);
    await screen.findByText("尚未登录");
    fireEvent.click(screen.getByRole("checkbox", { name: "工具模式" }));
    act(() => notify?.({ ...empty, status: "signed_in",
      account: { id: "user-a", username: "owner-a" },
      hostId: "host-a", permissionsConfigured: true,
      scopes: ["tools:control"] }));
    fireEvent.click(await screen.findByRole("button", { name: "退出登录" }));
    await waitFor(() => expect(signOut).toHaveBeenCalledWith("signed.local.jwt"));
    fireEvent.click(await screen.findByRole("button", { name: /登录 Mira ID/ }));
    await waitFor(() => expect(signIn).toHaveBeenCalledWith([], "signed.local.jwt", false));
  });

  it("refuses Cloud login without an authenticated local Mira session", async () => {
    localAuth.token = null;
    const signIn = vi.fn();
    window.cloudAccount = {
      setLocalSession: vi.fn(), retrySession: vi.fn(),
      readHostPolicy: vi.fn(), updateHostPolicy: vi.fn(),
      status: vi.fn().mockResolvedValue(empty), signIn,
      cancelSignIn: vi.fn(), retryRelay: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    expect(await screen.findByRole("button",
      { name: /登录 Mira ID/ })).toBeDisabled();
    expect(signIn).not.toHaveBeenCalled();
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
    window.cloudAccount = {
      setLocalSession: vi.fn(), retrySession: vi.fn(),
      status: vi.fn().mockResolvedValue(owned), readHostPolicy,
      signIn: vi.fn(), updateHostPolicy, cancelSignIn: vi.fn(), retryRelay: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<RelaySettings />);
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
    window.cloudAccount = {
      setLocalSession: vi.fn(), retrySession: vi.fn(),
      status: vi.fn().mockResolvedValue(cached),
      readHostPolicy: latest, updateHostPolicy: write,
      signIn: vi.fn(), cancelSignIn: vi.fn(), retryRelay: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<RelaySettings />);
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
    window.cloudAccount = {
      setLocalSession: vi.fn(), retrySession: vi.fn(),
      status: vi.fn().mockResolvedValue(owned),
      readHostPolicy: vi.fn().mockResolvedValue({ revision: 18, scopes: ["threads:read"] }),
      updateHostPolicy, signIn: vi.fn(), cancelSignIn: vi.fn(), retryRelay: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn(), subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<RelaySettings />);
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
    window.cloudAccount = {
      setLocalSession: vi.fn(), retrySession: vi.fn(),
      status: vi.fn().mockResolvedValue(owned),
      readHostPolicy: vi.fn().mockRejectedValue(new Error("Cloud Auth 不可用")),
      updateHostPolicy: write, signIn: vi.fn(), cancelSignIn: vi.fn(),
      retryRelay: vi.fn(), resetLocalCredentials: vi.fn(), signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<RelaySettings />);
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
    window.cloudAccount = {
      setLocalSession: vi.fn(), retrySession: vi.fn(),
      status: vi.fn().mockResolvedValue(unbound), readHostPolicy: vi.fn(),
      signIn: vi.fn(), updateHostPolicy, cancelSignIn: vi.fn(), retryRelay: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<RelaySettings />);
    expect(await screen.findByText(/Mira ID 尚未关联本地账号/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "调整 Host 权限上限" }))
      .not.toBeInTheDocument();
    expect(updateHostPolicy).not.toHaveBeenCalled();
  });

  it("shows existing cloud account without reusing local credentials", async () => {
    const status = vi.fn().mockResolvedValue({
      ...empty,
      status: "signed_in",
      account: { id: "cloud-a", username: "cloud-owner" },
      message: "已保留云端原有 Host 权限",
      hostId: "host-1",
      scopes: ["threads:read"],
      permissionsConfigured: true,
    });
    window.cloudAccount = {
      setLocalSession: vi.fn(), retrySession: vi.fn(),
      readHostPolicy: vi.fn(), updateHostPolicy: vi.fn(),
      status, signIn: vi.fn(), cancelSignIn: vi.fn(), retryRelay: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn().mockResolvedValue(empty),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    expect(await screen.findByText("cloud-owner")).toBeInTheDocument();
    expect(screen.queryByText("已保存的手机访问权限")).toBeNull();
    expect(screen.queryByText(/已保留云端原有 Host 权限/)).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /登录 Mira ID/ })).not.toBeInTheDocument();
  });
});
