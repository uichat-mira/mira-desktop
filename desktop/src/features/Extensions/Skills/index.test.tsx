// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SkillCatalogItem, SkillDetail, SkillFileDescriptor } from "@/shared/api/skills";
import SkillsSettings from "./index";

const api = vi.hoisted(() => ({
  deleteSkill: vi.fn(),
  getSkillCatalog: vi.fn(),
  getSkillDetail: vi.fn(),
  getSkillFileContent: vi.fn(),
  importSkillPackage: vi.fn(),
  setSkillEnabled: vi.fn(),
  updateSkill: vi.fn(),
}));

import i18n from "@/shared/i18n";
vi.mock("@/shared/api/skills", () => api);
beforeEach(async () => { await i18n.changeLanguage("zh-CN"); });

const createSkill = (
  status: SkillCatalogItem["runtime"]["status"],
): SkillCatalogItem => ({
  id: "xlsx",
  invocation: "automatic",
  version: "1.0.0",
  name: "Spreadsheet Skill",
  source: "UIChat Mira",
  category: "办公效率",
  description: "Create and edit spreadsheets.",
  origin: "built-in",
  featured: true,
  runtimeRequirements: ["example-runtime@1"],
  runtime: {
    requirements: ["example-runtime@1"],
    status,
  },
});

const createDetail = (
  status: SkillCatalogItem["runtime"]["status"],
  files: SkillFileDescriptor[] = [],
): SkillDetail => ({
  ...createSkill(status),
  files,
});

const openDetail = async () => {
  const user = userEvent.setup();
  render(<SkillsSettings />);
  await user.click(await screen.findByRole("button", { name: /Spreadsheet Skill/ }));
  await screen.findByRole("button", { name: "关闭" });
  return user;
};

describe("SkillsSettings detail actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows declared dependencies without promising installation or verification", async () => {
    const skill = createSkill("unknown");
    api.getSkillCatalog.mockResolvedValue({ skills: [skill] });
    api.getSkillDetail.mockResolvedValue(createDetail("unknown"));

    await openDetail();
    expect(screen.getByRole("button", { name: /Spreadsheet Skill/ }).parentElement?.parentElement).toHaveClass("w-full", "grid-cols-1", "md:grid-cols-2", "xl:grid-cols-3");

    expect(screen.queryByRole("button", { name: "去使用" })).not.toBeInTheDocument();
    expect(screen.getByText("未验证")).toBeVisible();
    expect(screen.getByText(/example-runtime@1/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "安装" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "卸载" })).not.toBeInTheDocument();
  });

  it("localizes known Skill metadata and preserves unknown fields", async () => {
    const skill = createSkill("unknown");
    const entry: SkillFileDescriptor = {
      path: "SKILL.md",
      name: "SKILL.md",
      kind: "entry",
      extension: ".md",
      mimeType: "text/markdown",
      size: 256,
      previewable: true,
      contentAvailable: true,
      declaredOnly: false,
    };
    api.getSkillCatalog.mockResolvedValue({ skills: [skill] });
    api.getSkillDetail.mockResolvedValue(createDetail("unknown", [entry]));
    api.getSkillFileContent.mockResolvedValue({
      path: "SKILL.md",
      mimeType: "text/markdown",
      size: 256,
      truncated: false,
      content: [
        "---",
        "execution.context: fork",
        "execution.agent: subAgent",
        "execution.allowedTools: read, terminal",
        "execution.workspaceBound: true",
        "customField: keep-me",
        "---",
        "# Instructions",
      ].join("\n"),
    });

    await openDetail();

    expect(await screen.findByText("执行模式")).toBeInTheDocument();
    expect(screen.getByText("独立执行")).toBeInTheDocument();
    expect(screen.getByText("执行智能体")).toBeInTheDocument();
    expect(screen.getByText("子智能体")).toBeInTheDocument();
    expect(screen.getByText("可用工具")).toBeInTheDocument();
    expect(screen.getByText("读取文件、终端")).toBeInTheDocument();
    expect(screen.getByText("工作区范围")).toBeInTheDocument();
    expect(screen.getByText("仅当前工作区")).toBeInTheDocument();
    expect(screen.getByText("customField")).toBeInTheDocument();
    expect(screen.getByText("keep-me")).toBeInTheDocument();
    expect(screen.queryByText("execution.context")).not.toBeInTheDocument();
    expect(screen.queryByText("execution.allowedTools")).not.toBeInTheDocument();
  });
});

it("requires an explicit choice before replacing an installed package", async () => {
  const user = userEvent.setup();
  api.getSkillCatalog.mockResolvedValue({skills: [], disabledIds: ["paused"]});
  api.setSkillEnabled.mockResolvedValue({});
  const choice = {file: "skills/demo/SKILL.md", id: "demo", installed: true, protected: false, disabled: false};
  api.importSkillPackage.mockResolvedValueOnce({choices: [choice]}).mockRejectedValueOnce(new Error("更新失败"));
  render(<SkillsSettings />);
  await user.click(await screen.findByRole("button", {name: "启用"}));
  expect(api.setSkillEnabled).toHaveBeenCalledWith("paused", true);
  await user.click(screen.getByRole("button", {name: "导入技能"}));
  const file = new File(["archive"], "test.zip", {type: "application/zip"});
  await user.upload(document.querySelector<HTMLInputElement>('input[accept=".md,.zip"]')!, file);
  const replace = await screen.findByRole("button", {name: "替换已安装版本"});
  expect(api.importSkillPackage).toHaveBeenCalledTimes(1);
  await user.click(replace);
  expect(api.importSkillPackage).toHaveBeenLastCalledWith([file], choice);
  await screen.findByText("更新失败");
});

it("shows unfeatured imports by default and copies the explicit command in English", async () => {
  await i18n.changeLanguage("en-US");
  const user = userEvent.setup();
  const skill = {
    ...createDetail("unknown"), id: "manual-only", origin: "user", source: "用户导入",
    featured: false, invocation: "explicit",
  };
  api.getSkillCatalog.mockResolvedValue({ skills: [skill] });
  api.getSkillDetail.mockResolvedValue(skill);
  render(<SkillsSettings />);
  await user.click(await screen.findByRole("button", { name: /Spreadsheet Skill/ }));
  expect(await screen.findByText("User import")).toBeVisible();
  expect(screen.getAllByText("Explicit only").length).toBeGreaterThan(0);
  expect(screen.getByText(/example-runtime@1/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Copy command" }));
  expect(await navigator.clipboard.readText()).toBe("/skill:manual-only");
});
