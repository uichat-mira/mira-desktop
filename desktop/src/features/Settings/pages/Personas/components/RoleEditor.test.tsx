// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ROLE_FIELDS } from "../constants";
import RoleEditor from "./RoleEditor";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../i18n/useRoleTranslation", () => ({
  useRoleTranslation: () => (key: string) => key,
}));
vi.mock("@/shared/ui/AvatarPicker", () => ({
  default: ({ onChange }: { onChange: (option: { id: string }) => void }) => (
    <button onClick={() => onChange({ id: "avatar-2" })}>pick avatar</button>
  ),
}));
vi.mock("@/shared/ui/TagInput", () => ({
  default: ({ onChange }: { onChange: (tags: string[]) => void }) => (
    <button onClick={() => onChange(["updated"])}>change tags</button>
  ),
}));
vi.mock("./RoleLlmProfileCard", () => ({
  default: ({ onClick }: { onClick: () => void }) => (
    <button onClick={onClick}>llm profile</button>
  ),
}));

const draftValues = Object.fromEntries(
  ROLE_FIELDS.map((field) => [field, field === "description" ? "System truth" : ""]),
) as Record<(typeof ROLE_FIELDS)[number], string>;

function renderEditor(overrides: Partial<ComponentProps<typeof RoleEditor>> = {}) {
  const props = {
    busy: false,
    hasDraft: false,
    toolbar: null,
    versionStatus: null,
    onHistory: vi.fn(),
    onOpenPreferences: vi.fn(),
    draftAvatarId: "avatar-1",
    draftName: "Reviewer",
    draftSummary: "Reviews evidence",
    draftTags: ["review"],
    draftValues,
    draftLlmProfile: {},
    avatarOptions: [{ id: "avatar-1", label: "A", src: "/a.png" }],
    isEdited: true,
    isCoreContentEmpty: false,
    formErrors: {},
    onAvatarChange: vi.fn(),
    onAvatarClear: vi.fn(),
    onNameChange: vi.fn(),
    onSummaryChange: vi.fn(),
    onTagsChange: vi.fn(),
    onFieldChange: vi.fn(),
    onOpenFieldDrawer: vi.fn(),
    onOpenLlmProfileDrawer: vi.fn(),
    onPreviewOpen: vi.fn(),
    onSave: vi.fn(),
    onReset: vi.fn(),
    onManage: vi.fn(), onSaveDraft: vi.fn(),
    ...overrides,
  };
  render(<RoleEditor {...props} />);
  return props;
}

describe("RoleEditor", () => {
  it("forwards core edits and top-level actions", async () => {
    const user = userEvent.setup();
    const props = renderEditor();

    const title = screen.getByRole("heading", { name: "Reviewer" });
    for (const name of ["preferences.title", "actions.preview", "common.actions.more", "versions.draft", "versions.publish"]) {
      const button = screen.getByRole("button", { name });
      expect(title.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    await user.click(screen.getByRole("button", { name: "editorStudio.profile" }));
    fireEvent.change(screen.getByLabelText("form.name"), {
      target: { value: "New reviewer" },
    });
    await user.click(screen.getByRole("button", { name: "versions.publish" }));
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(screen.getByRole("button", { name: "common.actions.more" }));
    await user.click(screen.getByRole("menuitem", { name: "common.actions.reset" }));
    await user.click(screen.getByRole("button", { name: "actions.preview" }));
    await user.click(screen.getByRole("button", { name: "preferences.title" }));
    await user.click(screen.getByRole("button", { name: "versions.draft" }));

    expect(props.onNameChange).toHaveBeenLastCalledWith("New reviewer");
    expect(props.onSave).toHaveBeenCalled();
    expect(props.onReset).toHaveBeenCalled();
    expect(props.onPreviewOpen).toHaveBeenCalled();
    expect(props.onOpenPreferences).toHaveBeenCalled();
    expect(props.onSaveDraft).toHaveBeenCalled();
  });

  it("opens field and model drawers and forwards avatar and tags", async () => {
    const user = userEvent.setup();
    const props = renderEditor();

    await user.click(screen.getByRole("button", { name: /form.description/ }));
    await user.click(screen.getByRole("tab", { name: "llmProfile.title" }));
    await user.click(screen.getByRole("button", { name: "llm profile" }));
    await user.click(screen.getByRole("button", { name: "editorStudio.profile" }));
    await user.click(screen.getByRole("button", { name: "pick avatar" }));
    await user.click(screen.getByRole("button", { name: "change tags" }));

    expect(props.onOpenFieldDrawer).toHaveBeenCalledWith("description");
    expect(props.onOpenLlmProfileDrawer).toHaveBeenCalled();
    expect(props.onAvatarChange).toHaveBeenCalledWith({ id: "avatar-2" });
    expect(props.onTagsChange).toHaveBeenCalledWith(["updated"]);
  });

  it("edits seven verbatim fields without detouring through a drawer or saving", async () => {
    const user = userEvent.setup();
    const props = renderEditor();
    for (const field of ROLE_FIELDS.filter(field => field !== "exampleDialogues")) {
      const input = screen.getByRole("textbox", { name: "form." + field });
      const text = "  " + field + "\n" + "文".repeat(15000) + "  ";
      fireEvent.change(input, { target: { value: text } });
      expect(props.onFieldChange).toHaveBeenLastCalledWith(field, text);
    }
    const section = screen.getByText("form.description").closest("details")!;
    await user.click(section.querySelector("summary")!);
    expect(section.open).toBe(false);
    await user.click(screen.getByRole("tab", { name: "form.exampleDialogues" }));
    const example = "  User: Hello\n\nMira: 你好  ";
    fireEvent.change(screen.getByRole("textbox", { name: "form.exampleDialogues" }), {
      target: { value: example },
    });
    expect(props.onFieldChange).toHaveBeenLastCalledWith("exampleDialogues", example);
    expect(props.onOpenFieldDrawer).not.toHaveBeenCalled();
    expect(props.onSave).not.toHaveBeenCalled();
    expect(props.onSaveDraft).not.toHaveBeenCalled();
  });

  it("keeps history available while editing and only offers export for published content", async () => {
    const user = userEvent.setup();
    const props = renderEditor({ versionStatus: "v3", onExport: vi.fn() });
    expect(screen.getByText("v3")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "versions.history" }));
    await user.click(screen.getByRole("button", { name: "common.actions.more" }));
    expect(screen.getByRole("menuitem", { name: "versions.manage" })).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("menuitem", { name: "versions.export" }));
    expect(props.onHistory).toHaveBeenCalledOnce();
    expect(props.onExport).toHaveBeenCalledOnce();
  });

  it("can publish a stored draft and manage it without retyping a change", async () => {
    const props = renderEditor({ hasDraft: true, isEdited: false });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "versions.publish" }));
    const more = screen.getByRole("button", { name: "common.actions.more" });
    more.focus();
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("menuitem", { name: "versions.export" })).toBeNull();
    expect(screen.getByRole("menuitem", { name: "common.actions.reset" })).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("menuitem", { name: "versions.manage" }));
    expect(props.onSave).toHaveBeenCalled();
    expect(props.onManage).toHaveBeenCalled();
  });

  it("shows validation state and disables save for a clean draft", () => {
    renderEditor({
      isEdited: false,
      isCoreContentEmpty: true,
      formErrors: { name: "Name required" },
    });

    expect(screen.getByText("form.coreContentEmpty")).toBeInTheDocument();
    expect(screen.getByText("Name required")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "versions.publish" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "versions.draft" })).toBeDisabled();
  });
});
