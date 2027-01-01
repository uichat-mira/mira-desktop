// @vitest-environment jsdom
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeAll, beforeEach, expect, test, vi } from "vitest";
import {
  executeCleanup, previewCleanup, type CleanupPreview, type CleanupResult,
} from "@/shared/api/thread";
import { ApiError } from "@/shared/lib/request";
import i18n from "@/shared/i18n";
import StorageCleanupDialog from "./StorageCleanupDialog";

vi.mock("@/shared/api/thread", async importOriginal => ({
  ...await importOriginal<typeof import("@/shared/api/thread")>(),
  previewCleanup: vi.fn(),
  executeCleanup: vi.fn(),
}));

vi.mock("@/shared/ui/Select", () => ({
  Select: ({ ariaLabel, disabled, options, value, onChange }: {
    ariaLabel: string; disabled: boolean; options: { value: string; label: string }[];
    value: string; onChange: (value: string) => void;
  }) => (
    <select aria-label={ariaLabel} disabled={disabled} value={value} onChange={e => onChange(e.target.value)}>
      {options.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
    </select>
  ),
}));

const preview = vi.mocked(previewCleanup);
const execute = vi.mocked(executeCleanup);
const zero = { count: 0, bytes: 0, protectedCount: 0 };
const file = { ...zero, count: 1, bytes: 1024 };
const empty: CleanupPreview = {
  token: "none", selectedCount: 0, estimatedBytes: 0, protectedCount: 0,
  categories: { temporary: zero, expired: zero, logs: file, media: file, history: zero, archived: zero },
};
const single: CleanupPreview = { ...empty, token: "one", selectedCount: 1, estimatedBytes: 1024 };
const cleaned: CleanupResult = {
  cleaned: 1, skipped: 0, failed: 0, releasedBytes: 1024, deletedThreads: 0, deletedMessages: 0,
};
const mount = () => {
  const user = userEvent.setup();
  render(<StorageCleanupDialog onClose={vi.fn()} />);
  return user;
};
const button = (name: string) => screen.getByRole("button", { name });
const checkbox = (name: string) => screen.getByRole("checkbox", { name });
const oldLanguage = i18n.language;
beforeAll(async () => { await i18n.changeLanguage("zh-CN"); });
afterAll(async () => { await i18n.changeLanguage(oldLanguage); });
beforeEach(() => {
  preview.mockReset().mockResolvedValue(empty);
  execute.mockReset().mockResolvedValue(cleaned);
});

test("defaults spare logs, media and both histories; a stale reply cannot enable cleanup", async () => {
  let resolve!: (result: CleanupPreview) => void;
  preview.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const user = mount();
  expect(button("清理所选")).toBeDisabled();
  expect(screen.getByText(/上传满 7 天且已无引用/)).toBeVisible();
  expect(screen.getByText(/语音合成失败残片，保留成品/)).toBeVisible();
  expect(screen.getAllByRole("checkbox", { checked: true })).toEqual([
    checkbox("临时文件与无引用缓存"), checkbox("过期运行产物"),
  ]);
  await user.click(checkbox("临时文件与无引用缓存"));
  expect(preview.mock.calls[0][1]?.aborted).toBe(true);
  await act(async () => resolve(single));
  expect(screen.getByText("所选范围内没有可清理的项目。")).toBeVisible();
  expect(button("清理所选")).toBeDisabled();
  await user.click(checkbox("过期运行产物"));
  expect(await screen.findByText("请选择要清理的项目。")).toBeVisible();
  expect(button("清理所选")).toBeDisabled();
  expect(execute).not.toHaveBeenCalled();
});

test("a historical cleanup names the age and private data, cancellation never executes", async () => {
  preview.mockResolvedValue({
    ...single, token: "archive", protectedCount: 3,
    categories: { ...empty.categories, archived: { ...file, protectedCount: 3 } },
  });
  const user = mount();
  await user.click(checkbox("已归档对话"));
  const period = screen.getByRole("combobox", { name: "对话最后更新时间" });
  for (const age of [90, 180, 0, 30]) {
    await user.selectOptions(period, String(age));
    expect(preview).toHaveBeenLastCalledWith(
      { categories: ["temporary", "expired", "archived"], olderThanDays: age }, expect.any(AbortSignal),
    );
  }
  expect(screen.getByText(/已跳过 3 个受保护/)).toBeVisible();
  await user.click(button("清理所选"));
  expect(screen.getByText(/已归档对话 × 1.*30 天以前.*会话私有目录/)).toBeVisible();
  await user.keyboard("{Escape}");
  expect(execute).not.toHaveBeenCalled();
  const updated = vi.fn();
  window.addEventListener("uichat:threads-cleaned", updated, { once: true });
  execute.mockResolvedValueOnce({ ...cleaned, deletedThreads: 1, deletedMessages: 21 });
  await user.click(button("清理所选"));
  await user.click(button("确认清理"));
  expect(execute).toHaveBeenCalledWith("archive");
  expect(updated).toHaveBeenCalledOnce();
  expect(screen.getByText(/已删除 1 个对话，共 21 条消息/)).toBeVisible();
});

test("log-only cleanup double-click cannot resubmit and reports bytes without deleted conversations", async () => {
  const user = mount();
  preview.mockResolvedValue(single);
  await user.click(checkbox("服务端日志（本机共享）"));
  await user.click(button("清理所选"));
  expect(screen.getByText(/所有账号共享/)).toBeVisible();
  let release!: (value: CleanupResult) => void;
  execute.mockReturnValueOnce(new Promise(done => { release = done; }));
  await user.dblClick(button("确认清理"));
  expect(button("正在清理…")).toBeDisabled();
  expect(execute).toHaveBeenCalledExactlyOnceWith("one");
  await act(async () => release(cleaned));
  expect(screen.getByText("已释放 1 KB")).toBeVisible();
  expect(screen.queryByText(/已删除.*对话/)).toBeNull();
});

test("media-only changes notify chat, then a partial failure is reviewed separately before retry", async () => {
  const user = mount();
  const updated = vi.fn();
  window.addEventListener("uichat:threads-cleaned", updated, { once: true });
  preview.mockResolvedValue({ ...single, selectedCount: 2 });
  await user.click(checkbox("生成的图片和音频"));
  await user.click(button("清理所选"));
  expect(screen.getByText(/保留的对话/)).toBeVisible();
  execute.mockResolvedValueOnce({ ...cleaned, skipped: 2, failed: 1, retryToken: "failures" });
  await user.click(button("确认清理"));
  expect(updated.mock.calls[0][0].detail.mediaChanged).toBe(true);
  expect(screen.getByText(/已清理 1 项，跳过 2 项，失败 1 项/)).toBeVisible();
  preview.mockResolvedValue({ ...single, token: "retry" });
  await user.click(button("查看失败项"));
  expect(preview).toHaveBeenLastCalledWith({ retryToken: "failures" }, expect.any(AbortSignal));
  expect(checkbox("生成的图片和音频")).toBeDisabled();
  expect(execute).toHaveBeenCalledOnce();
  await user.click(button("清理所选"));
  await user.click(button("确认清理"));
  expect(execute).toHaveBeenLastCalledWith("retry");
});

test("failed reads and expired confirmations require a new preview and user confirmation", async () => {
  preview.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({
    ...single, categories: { ...empty.categories, temporary: file },
  });
  execute.mockRejectedValueOnce(new ApiError({
    success: false, code: "STORAGE_PREVIEW_STALE", message: "stale", timestamp: "",
  }));
  const user = mount();
  await user.click(await screen.findByText("重新预览"));
  await user.click(button("清理所选"));
  await user.click(button("确认清理"));
  expect(screen.getByRole("alert")).toHaveTextContent(/预览已过期/);
  await user.click(button("重新预览"));
  await waitFor(() => expect(button("清理所选")).toBeEnabled());
  expect(execute).toHaveBeenCalledOnce();
});

test("overlapping media is counted once and expired retries never widen the selection", async () => {
  preview.mockResolvedValue({ ...single, categories: { ...empty.categories, history: file } });
  execute.mockResolvedValue({ ...cleaned, cleaned: 0, failed: 1, retryToken: "retry" });
  const user = mount();
  await user.click(checkbox("未归档对话"));
  await user.click(checkbox("生成的图片和音频"));
  await user.click(button("清理所选"));
  expect(screen.getByText(/在总数中只计一次/)).toBeVisible();
  await user.click(button("确认清理"));
  preview.mockRejectedValueOnce(new ApiError({
    success: false, code: "STORAGE_PREVIEW_STALE", message: "stale", timestamp: "",
  }));
  await user.click(button("查看失败项"));
  expect(screen.getByRole("alert")).toHaveTextContent("失败项的预览已过期");
  expect(screen.queryByRole("button", { name: "重新预览" })).toBeNull();
  expect(preview).toHaveBeenLastCalledWith({ retryToken: "retry" }, expect.any(AbortSignal));
  expect(execute).toHaveBeenCalledOnce();
});
