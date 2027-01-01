import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/shared/lib/request", () => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
}));

import { get, post, patch, del } from "@/shared/lib/request";
import {
  listRoles,
  getRoleVersions,
  getRoleVersion,
  saveRoleDraft,
  publishRoleDraft,
  rollbackRole,
  cloneRole,
  getRoleById,
  createRole,
  updateRole,
  deleteRole,
  type RoleSummary,
  type RoleMutationPayload,
} from "../roles";

const sampleRole: RoleSummary = {
  id: "role-1",
  revisionId: "rev-a",
  generation: 2,
  llmProfile: {},
  prompt: {
    description: "", worldview: "", persona: "", scenario: "",
    exampleDialogues: "", style: "", constraints: "",
  },
  name: "助手",
  summary: "通用助手",
  avatarId: null,
  status: "active",
  tags: [],
  createdAt: "2026-07-06T00:00:00.000Z",
  updatedAt: "2026-07-06T00:00:00.000Z",
};

describe("roles api", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("listRoles 支持查询参数", async () => {
    vi.mocked(get).mockResolvedValueOnce([sampleRole]);

    const result = await listRoles({
      status: "active",
      sortBy: "name",
      sortOrder: "asc",
    });

    expect(get).toHaveBeenCalledWith("/roles", {
      params: { status: "active", sortBy: "name", sortOrder: "asc" },
    });
    expect(result).toEqual([sampleRole]);
  });

  it("getRoleById 获取角色详情", async () => {
    vi.mocked(get).mockResolvedValueOnce(sampleRole);

    const result = await getRoleById("role-1");

    expect(get).toHaveBeenCalledWith("/roles/role-1");
    expect(result).toBe(sampleRole);
  });

  it("createRole 创建角色", async () => {
    vi.mocked(post).mockResolvedValueOnce(sampleRole);

    const payload: RoleMutationPayload = { name: "新角色" };
    const result = await createRole(payload);

    expect(post).toHaveBeenCalledWith("/roles", payload);
    expect(result).toBe(sampleRole);
  });

  it("updateRole 更新角色", async () => {
    vi.mocked(patch).mockResolvedValueOnce(sampleRole);

    const payload: RoleMutationPayload = { name: "已更新" };
    const result = await updateRole("role-1", payload);

    expect(patch).toHaveBeenCalledWith("/roles/role-1", payload);
    expect(result).toBe(sampleRole);
  });

  it("deleteRole 删除角色", async () => {
    vi.mocked(del).mockResolvedValueOnce({ deleted: true });

    const result = await deleteRole("role-1");

    expect(del).toHaveBeenCalledWith("/roles/role-1");
    expect(result).toEqual({ deleted: true });
  });

  it("reads exact revisions and binds edits only to the observed generation", async () => {
    const { name, summary, avatarId, tags, prompt } = sampleRole;
    const content = { name, summary, avatarId, tags, prompt };
    await getRoleVersions("role-1");
    await getRoleVersion("role-1", "rev-a");
    await saveRoleDraft("role-1", 2, content);
    await publishRoleDraft("role-1", 3);
    await rollbackRole("role-1", 4, "rev-a");
    await cloneRole("role-1", "rev-a");
    expect(vi.mocked(get).mock.calls).toEqual([
      ["/roles/role-1/versions"],
      ["/roles/role-1/versions/rev-a"],
    ]);
    expect(patch).toHaveBeenCalledWith("/roles/role-1/draft", { expectedGeneration: 2, content });
    expect(vi.mocked(post).mock.calls).toEqual([
      ["/roles/role-1/publish", { expectedGeneration: 3 }],
      ["/roles/role-1/rollback", { expectedGeneration: 4, revisionId: "rev-a" }],
      ["/roles/role-1/versions/rev-a/clone", {}],
    ]);
  });
});
