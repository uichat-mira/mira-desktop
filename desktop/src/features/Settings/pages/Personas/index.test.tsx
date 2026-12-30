// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import RoleSettings from "./index";

const actions = vi.hoisted(() => ({
  handleNewRole: vi.fn(),
  handleSave: vi.fn(),
  openFieldDrawer: vi.fn(),
  openLlmProfileDrawer: vi.fn(),
  startPreview: vi.fn(),
  setSelectedRoleId: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("./i18n/useRoleTranslation", () => ({
  useRoleTranslation: () => (key: string) => key,
}));
vi.mock("@/shared/api/rolePackages", () => ({ listBuiltinPersonas: async () => [] }));
vi.mock("@/shared/avatars", () => ({
  getBuiltinAvatarPack16Options: () => [
    { id: "avatar-1", label: "A", src: "/avatar.png" },
  ],
}));
vi.mock("./hooks/useRoles", () => ({
  useRoles: () => ({
    roles: [{ id: "role-1", name: "Reviewer", avatarId: "avatar-1" }],
    library: { selectedId: "role-1", personal: [], entries: [] },
    isLoading: false,
    selectedRole: { id: "role-1", name: "Reviewer", avatarId: "avatar-1" },
    selectedRoleId: "role-1",
    setSelectedRoleId: actions.setSelectedRoleId,
    draft: { name: "Reviewer", prompt: { description: "", persona: "", scenario: "" }, avatarId: "avatar-1" },
    history: { personaId: "role-1", generation: 1, versions: [], currentRevisionId: null, draft: {} },
    draftAvatarId: "avatar-1",
    draftName: "Reviewer",
    draftSummary: "Summary",
    draftValues: {},
    draftTags: [],
    draftLlmProfile: {},
    isEdited: true,
    isCoreContentEmpty: false,
    formErrors: {},
    setDraftAvatarId: vi.fn(),
    setDraftName: vi.fn(),
    setDraftSummary: vi.fn(),
    setDraftTags: vi.fn(),
    snapshot: undefined,
    startPreview: actions.startPreview,
    activeField: null,
    closeFieldDrawer: vi.fn(),
    openFieldDrawer: actions.openFieldDrawer,
    fieldEditorValue: "",
    setFieldEditorValue: vi.fn(),
    fieldEditorKey: "key",
    resetFieldEditor: vi.fn(),
    handleSaveField: vi.fn(),
    handleNewRole: actions.handleNewRole,
    handleSave: actions.handleSave,
    handleDelete: vi.fn(),
    resetDraft: vi.fn(),
    isLlmProfileDrawerOpen: false,
    isSavingLlmProfile: false,
    openLlmProfileDrawer: actions.openLlmProfileDrawer,
    closeLlmProfileDrawer: vi.fn(),
    patchDraftLlmProfile: vi.fn(),
    resetDraftLlmProfile: vi.fn(),
    handleSaveLlmProfile: vi.fn(),
  }),
}));
vi.mock("@/app/providers/AuthProvider", () => ({ useAuth: () => ({ session: { user: { id: 1 } } }) }));
vi.mock("../../components/SettingsPageLayout", () => ({
  default: ({ slot, children }: { slot: React.ReactNode; children: React.ReactNode }) => <main>{slot}{children}</main>,
}));
vi.mock("./components/RoleList", () => ({
  default: ({ onNewRole, onSelectRoleId }: { onNewRole: () => void; onSelectRoleId: (id: string) => void }) => (
    <div>
      <button onClick={onNewRole}>new role</button>
      <button onClick={() => onSelectRoleId("role-2")}>select role</button>
    </div>
  ),
}));
vi.mock("./components/RoleEditor", () => ({
  default: ({ onSave, onOpenFieldDrawer, onOpenLlmProfileDrawer, onPreviewOpen }: {
    onSave: () => void;
    onOpenFieldDrawer: (field: string) => void;
    onOpenLlmProfileDrawer: () => void;
    onPreviewOpen: () => void;
  }) => (
    <div>
      <button onClick={onSave}>save role</button>
      <button onClick={() => onOpenFieldDrawer("description")}>open field</button>
      <button onClick={onOpenLlmProfileDrawer}>open model</button>
      <button onClick={onPreviewOpen}>open preview</button>
    </div>
  ),
}));
vi.mock("@/features/chat/components/PersonaAvatar", () => ({
  PersonaAvatarScope: ({ children }: { children: React.ReactNode }) => children,
  usePersonaAvatar: () => null,
}));
vi.mock("./components/RolePlacement", () => ({ default: () => null }));
vi.mock("./components/RoleTransfer", () => ({ default: () => null }));
vi.mock("./components/RolePreviewDrawer", () => ({ default: () => <div>preview drawer</div> }));
vi.mock("./components/RoleFieldDrawer", () => ({ default: () => <div>field drawer</div> }));
vi.mock("./components/RoleLlmProfileDrawer", () => ({ default: () => <div>model drawer</div> }));

describe("RoleSettings", () => {
  it("connects the list, editor, preview, field, and model surfaces", async () => {
    const user = userEvent.setup();
    render(<RoleSettings />);

    expect(screen.getByRole("button", { name: "budget.title" })).toBeEnabled();
    expect(screen.getByText("preview drawer")).toBeInTheDocument();
    expect(screen.getByText("field drawer")).toBeInTheDocument();
    expect(screen.getByText("model drawer")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "new role" }));
    await user.click(screen.getByRole("button", { name: "select role" }));
    await user.click(screen.getByRole("button", { name: "save role" }));
    await user.click(screen.getByRole("button", { name: "open field" }));
    await user.click(screen.getByRole("button", { name: "open model" }));
    await user.click(screen.getByRole("button", { name: "open preview" }));

    expect(actions.handleNewRole).toHaveBeenCalled();
    expect(actions.setSelectedRoleId).toHaveBeenCalledWith("role-2");
    expect(actions.handleSave).toHaveBeenCalled();
    expect(actions.openFieldDrawer).toHaveBeenCalledWith("description");
    expect(actions.openLlmProfileDrawer).toHaveBeenCalled();
    expect(actions.startPreview).toHaveBeenCalledOnce();
  });
});
