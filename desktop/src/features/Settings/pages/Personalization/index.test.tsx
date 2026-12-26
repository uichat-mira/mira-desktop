// @vitest-environment jsdom
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "@/shared/i18n";
import PersonalizationSettings from "./index";

const memoryApi = vi.hoisted(() => ({
  getMemoryOverview: vi.fn(),
  updateMemorySettings: vi.fn(),
  changeMemory: vi.fn(),
  createMemory: vi.fn(),
  updateMemory: vi.fn(),
  deleteMemory: vi.fn(),
}));

vi.mock("@/shared/api/memory", () => memoryApi);

const emptyOverview = {
  enabled: true,
  records: [],
};

const initialLanguage = i18n.language;
afterAll(async () => {
  await i18n.changeLanguage(initialLanguage);
});

beforeEach(async () => {
  await i18n.changeLanguage("en-US");
  vi.clearAllMocks();
  memoryApi.getMemoryOverview.mockResolvedValue(emptyOverview);
  memoryApi.updateMemorySettings.mockImplementation(async (enabled: boolean) => ({
    enabled,
    records: [],
  }));
  memoryApi.createMemory.mockResolvedValue(emptyOverview);
  memoryApi.updateMemory.mockResolvedValue(emptyOverview);
  memoryApi.deleteMemory.mockResolvedValue(emptyOverview);
});

const waitForMemoryLoaded = async () => {
  await waitFor(() => {
    expect(memoryApi.getMemoryOverview).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", {
        name: "Manage",
      }),
    ).toBeEnabled();
  });
};

describe("PersonalizationSettings", () => {
  it("loads real memory state and opens the existing memory drawer", async () => {
    render(<PersonalizationSettings />);

    expect(
      screen.getByText("Base style and tone"),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("Custom instructions"),
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText("Nickname"),
    ).toBeInTheDocument();

    await waitForMemoryLoaded();
    await userEvent.click(
      screen.getByRole("button", {
        name: "Manage",
      }),
    );

    expect(screen.getByText("Manage memories")).toBeInTheDocument();
    expect(screen.getByText("0 memories")).toBeInTheDocument();
    expect(screen.getByText("No memories yet.")).toBeInTheDocument();
    expect(
      screen.getByLabelText("Add or update"),
    ).toBeInTheDocument();
  });

  it("renders loading, categories, origins and editing in both languages", async () => {
    const user = userEvent.setup();
    memoryApi.getMemoryOverview.mockResolvedValue({
      enabled: true,
      records: ["preference", "fact", "decision", "constraint"].map((kind) => ({
        id: kind, kind, content: "Example " + kind, origin: "conversation",
      })),
    });
    render(<PersonalizationSettings />);
    expect(screen.getByText("Loading memories…")).toBeInTheDocument();
    await waitForMemoryLoaded();
    await user.click(screen.getByRole("button", { name: "Manage" }));
    expect(screen.getByText("4 memories")).toBeInTheDocument();
    for (const label of ["Preference", "Fact", "Decision", "Constraint", "From conversation"]) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    await user.click(screen.getAllByRole("button", { name: "Edit memory" })[0]);
    expect(screen.getByRole("button", { name: "Save changes" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/[一-鿿]|settings\.personalization\./);
    await act(async () => { await i18n.changeLanguage("zh-CN"); });
    expect(screen.getByText("4 条记忆")).toBeInTheDocument();
    expect(screen.getByText("长期事实")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存修改" })).toBeInTheDocument();
    expect(memoryApi.getMemoryOverview).toHaveBeenCalledTimes(1);
  });

  it("persists the existing memory switch and disables management", async () => {
    render(<PersonalizationSettings />);

    await waitForMemoryLoaded();
    const memorySwitch = screen.getByRole("switch", {
      name: "Enable memory",
    });
    expect(memorySwitch).toBeEnabled();
    await userEvent.click(memorySwitch);

    await waitFor(() => {
      expect(memoryApi.updateMemorySettings).toHaveBeenCalledWith(false);
    });
    expect(
      screen.getByRole("button", {
        name: "Manage",
      }),
    ).toBeDisabled();
  });

  it("uses the displayed versions when managing chat memories, even with memory disabled", async () => {
    const user = userEvent.setup();
    const record = { id: "one", kind: "preference", content: "Weekly notes", origin: "conversation" };
    const overview = { enabled: false, autoRemember: false, records: [] };
    memoryApi.getMemoryOverview
      .mockResolvedValueOnce(overview)
      .mockResolvedValueOnce({ ...overview, records: [{ ...record, version: 1 }] })
      .mockResolvedValueOnce({ ...overview, records: [{ ...record, version: 2 }] })
      .mockResolvedValueOnce(overview);
    render(<PersonalizationSettings />);
    await waitForMemoryLoaded();
    await user.click(screen.getByRole("button", { name: "Manage" }));
    await user.type(screen.getByLabelText("Add or update"), record.content);
    await user.click(screen.getByRole("button", { name: "Add memory" }));
    await user.click(await screen.findByRole("button", { name: "Edit memory" }));
    await user.type(screen.getByDisplayValue(record.content), " first");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await user.click(await screen.findByRole("button", { name: "Delete memory" }));
    await waitFor(() => expect(memoryApi.changeMemory).toHaveBeenCalledTimes(3));
    const calls = memoryApi.changeMemory.mock.calls.map(([command]) => command);
    expect(calls).toMatchObject([
      { action: "create", content: record.content },
      { action: "replace", id: "one", expectedVersion: 1 },
      { action: "forget", id: "one", expectedVersion: 2 },
    ]);
    expect(new Set(calls.map(c => c.operationId)).size).toBe(3);
    expect(memoryApi.deleteMemory).not.toHaveBeenCalled();
  });

  it("creates a manual memory from the existing drawer input", async () => {
    memoryApi.createMemory.mockResolvedValue({
      enabled: true,
      records: [
        {
          id: "mem-1",
          kind: "preference",
          content: "技术讨论先给结论。",
          origin: "manual",
          createdAt: "2026-08-01T00:00:00.000Z",
          updatedAt: "2026-08-01T00:00:00.000Z",
        },
      ],
    });
    render(<PersonalizationSettings />);

    await waitForMemoryLoaded();
    await userEvent.click(
      screen.getByRole("button", {
        name: "Manage",
      }),
    );
    await userEvent.type(
      screen.getByLabelText("Add or update"),
      "技术讨论先给结论。",
    );
    await userEvent.click(
      screen.getByRole("button", {
        name: "Add memory",
      }),
    );

    await waitFor(() => {
      expect(memoryApi.createMemory).toHaveBeenCalledWith({
        kind: "preference",
        content: "技术讨论先给结论。",
      });
    });
    expect(screen.getByText("技术讨论先给结论。")).toBeInTheDocument();
    expect(screen.getByText("1 memory")).toBeInTheDocument();
    expect(screen.getByText("Added manually")).toBeInTheDocument();
  });
});
