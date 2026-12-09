// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("DSK-005 Cloud Account page", () => {
  it("fails closed in a non-native shell without prompting for a password or local JWT", () => {
    render(<CloudAccountPage />);
    expect(screen.getByText(/此构建尚不支持原生 Cloud OAuth/)).toBeInTheDocument();
    expect(screen.getByText("移动访问")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "云账号", exact: true }).closest(".max-w-none")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /系统浏览器登录/ })).not.toBeInTheDocument();
  });

  it("starts OAuth using only explicitly selected scopes", async () => {
    const signIn = vi.fn().mockResolvedValue({ ...empty, status: "authorizing" });
    const signOut = vi.fn().mockResolvedValue(empty);
    const status = vi.fn().mockResolvedValue(empty);
    const subscribe = vi.fn().mockReturnValue(() => {});
    window.cloudAccount = { signIn, cancelSignIn: vi.fn(), retryHostSetup: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut, status, subscribe };
    render(<CloudAccountPage />);
    await screen.findByText("当前未登录云账号");
    fireEvent.click(screen.getByText(/权限明细 · 0/));
    fireEvent.click(screen.getByLabelText("读取会话"));
    fireEvent.click(screen.getByRole("button", { name: /使用系统浏览器登录云账号/ }));
    await waitFor(() => expect(signIn).toHaveBeenCalledWith(
      ["threads:read"], "signed.local.jwt"));
    expect(signIn.mock.calls[0][0]).not.toContain("tools:invoke");
    expect(subscribe).toHaveBeenCalled();
  });

  it("offers two independent modes and submits only the explicit tool mode", async () => {
    const signIn = vi.fn().mockResolvedValue({ ...empty, status: "authorizing" });
    window.cloudAccount = {
      status: vi.fn().mockResolvedValue(empty), signIn,
      cancelSignIn: vi.fn(), retryHostSetup: vi.fn(), resetLocalCredentials: vi.fn(),
      signOut: vi.fn(), subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    await screen.findByText("当前未登录云账号");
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
    fireEvent.click(screen.getByRole("button", { name: /使用系统浏览器登录云账号/ }));
    await waitFor(() => expect(signIn).toHaveBeenCalledWith(
      ["tools:read", "tools:invoke", "tools:approve", "tools:control"], "signed.local.jwt"));
  });

  it("offers re-enrollment after Cloud Auth identifies a revoked device", async () => {
    const signIn = vi.fn().mockResolvedValue({ ...empty, status: "authorizing" });
    window.cloudAccount = {
      status: vi.fn().mockResolvedValue({ ...empty, canReenroll: true }),
      signIn, cancelSignIn: vi.fn(), retryHostSetup: vi.fn(), resetLocalCredentials: vi.fn(),
      signOut: vi.fn(), subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    const reenroll = await screen.findByRole("button", { name: "重新登记此设备" });
    expect(screen.queryByRole("button", { name: /使用系统浏览器登录云账号/ })).not.toBeInTheDocument();
    fireEvent.click(reenroll);
    await waitFor(() => expect(signIn).toHaveBeenCalledWith([], "signed.local.jwt", true));
    expect(await screen.findByRole("button", { name: "取消本次授权" })).toBeEnabled();
  });

  it("provides a cancel action during browser authorization and returns to sign-in", async () => {
    const signIn = vi.fn().mockResolvedValue({ ...empty, status: "authorizing" });
    const cancelSignIn = vi.fn().mockResolvedValue(empty);
    window.cloudAccount = {
      status: vi.fn().mockResolvedValue(empty),
      signIn, cancelSignIn, retryHostSetup: vi.fn(), resetLocalCredentials: vi.fn(),
      signOut: vi.fn().mockResolvedValue(empty),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    await screen.findByText("当前未登录云账号");
    fireEvent.click(screen.getByRole("button", { name: /使用系统浏览器登录云账号/ }));
    fireEvent.click(await screen.findByRole("button", { name: "取消本次授权" }));
    await waitFor(() => expect(cancelSignIn).toHaveBeenCalledOnce());
    expect(await screen.findByText("当前未登录云账号")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /使用系统浏览器登录云账号/ })).toBeEnabled();
  });

  it("retries incomplete Host setup without restarting the browser OAuth flow", async () => {
    const setupFailed = {
      ...empty, status: "setup_failed" as const,
      account: { id: "cloud-a", username: "cloud-owner" },
      message: "Host 权限未完成",
    };
    const retryHostSetup = vi.fn().mockResolvedValue({
      ...setupFailed, status: "signed_in", hostId: "host-1",
      scopes: ["threads:read"], permissionsConfigured: true,
    });
    const signIn = vi.fn();
    window.cloudAccount = {
      status: vi.fn().mockResolvedValue(setupFailed), signIn,
      cancelSignIn: vi.fn(), retryHostSetup, resetLocalCredentials: vi.fn(),
      signOut: vi.fn(), subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    fireEvent.click(await screen.findByRole("button", { name: "重试 Host 权限设置" }));
    await waitFor(() => expect(retryHostSetup).toHaveBeenCalledOnce());
    expect(await screen.findByText("已保存的手机访问权限")).toBeInTheDocument();
    expect(signIn).not.toHaveBeenCalled();
  });

  it("offers explicit recovery for unreadable Cloud credentials", async () => {
    const resetLocalCredentials = vi.fn().mockResolvedValue(empty);
    window.cloudAccount = {
      status: vi.fn().mockResolvedValue({
        ...empty, status: "unavailable",
        canResetCredentials: true,
        message: "本机加密 Cloud 凭据无法读取",
      }),
      signIn: vi.fn(), cancelSignIn: vi.fn(), retryHostSetup: vi.fn(),
      resetLocalCredentials, signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    fireEvent.click(await screen.findByRole("button", { name: "重置本机 Cloud 凭据" }));
    await waitFor(() => expect(resetLocalCredentials).toHaveBeenCalledOnce());
    expect(await screen.findByText("当前未登录云账号")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /使用系统浏览器登录云账号/ })).toBeEnabled();
  });

  it("clears prior user's selected scopes before a second Cloud sign-in", async () => {
    let notify: ((state: Awaited<ReturnType<NonNullable<Window["cloudAccount"]>["status"]>>) => void) | undefined;
    const signIn = vi.fn().mockResolvedValue({ ...empty, status: "authorizing" });
    const signOut = vi.fn().mockResolvedValue(empty);
    window.cloudAccount = {
      status: vi.fn().mockResolvedValue(empty), signIn,
      cancelSignIn: vi.fn(), retryHostSetup: vi.fn(), resetLocalCredentials: vi.fn(),
      signOut, subscribe: vi.fn().mockImplementation((listener) => {
        notify = listener;
        return () => {};
      }),
    };
    render(<CloudAccountPage />);
    await screen.findByText("当前未登录云账号");
    fireEvent.click(screen.getByText(/权限明细 · 0/));
    fireEvent.click(screen.getByLabelText("取消远程工具"));
    act(() => notify?.({ ...empty, status: "signed_in",
      account: { id: "user-a", username: "owner-a" },
      hostId: "host-a", permissionsConfigured: true,
      scopes: ["tools:control"] }));
    fireEvent.click(await screen.findByRole("button", { name: "退出云账号" }));
    await waitFor(() => expect(signOut).toHaveBeenCalledOnce());
    fireEvent.click(await screen.findByRole("button", { name: /使用系统浏览器登录云账号/ }));
    await waitFor(() => expect(signIn).toHaveBeenCalledWith(
      [], "signed.local.jwt"));
  });

  it("refuses Cloud login without an authenticated local Mira session", async () => {
    localAuth.token = null;
    const signIn = vi.fn();
    window.cloudAccount = {
      status: vi.fn().mockResolvedValue(empty), signIn,
      cancelSignIn: vi.fn(), retryHostSetup: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    expect(await screen.findByRole("button",
      { name: /使用系统浏览器登录云账号/ })).toBeDisabled();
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
      status: vi.fn().mockResolvedValue(owned), readHostPolicy,
      signIn: vi.fn(), updateHostPolicy, cancelSignIn: vi.fn(), retryHostSetup: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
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
      status: vi.fn().mockResolvedValue(cached),
      readHostPolicy: latest, updateHostPolicy: write,
      signIn: vi.fn(), cancelSignIn: vi.fn(), retryHostSetup: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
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
      status: vi.fn().mockResolvedValue(owned),
      readHostPolicy: vi.fn().mockResolvedValue({ revision: 18, scopes: ["threads:read"] }),
      updateHostPolicy, signIn: vi.fn(), cancelSignIn: vi.fn(), retryHostSetup: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn(), subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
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
      status: vi.fn().mockResolvedValue(owned),
      readHostPolicy: vi.fn().mockRejectedValue(new Error("Cloud Auth 不可用")),
      updateHostPolicy: write, signIn: vi.fn(), cancelSignIn: vi.fn(),
      retryHostSetup: vi.fn(), resetLocalCredentials: vi.fn(), signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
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
      status: vi.fn().mockResolvedValue(unbound),
      signIn: vi.fn(), updateHostPolicy, cancelSignIn: vi.fn(), retryHostSetup: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn(),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    expect(await screen.findByText("owner")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "调整 Host 权限上限" }))
      .not.toBeInTheDocument();
    expect(updateHostPolicy).not.toHaveBeenCalled();
  });

  it("shows existing cloud account without reusing local credentials", async () => {
    const status = vi.fn().mockResolvedValue({
      ...empty,
      status: "signed_in",
      account: { id: "cloud-a", username: "cloud-owner" },
      hostId: "host-1",
      scopes: ["threads:read"],
      permissionsConfigured: true,
    });
    window.cloudAccount = {
      status, signIn: vi.fn(), cancelSignIn: vi.fn(), retryHostSetup: vi.fn(),
      resetLocalCredentials: vi.fn(), signOut: vi.fn().mockResolvedValue(empty),
      subscribe: vi.fn().mockReturnValue(() => {}),
    };
    render(<CloudAccountPage />);
    expect(await screen.findByText("cloud-owner")).toBeInTheDocument();
    expect(screen.getByText("部分开放 · 1/7")).toBeInTheDocument();
    fireEvent.click(screen.getByText(/权限明细 · 1/));
    expect(screen.getByText("读取会话")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /使用系统浏览器登录云账号/ })).not.toBeInTheDocument();
  });
});
