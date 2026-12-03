// @vitest-environment jsdom
import "@/shared/i18n";
import { fireEvent, render, screen } from "@testing-library/react";
import { Globe2, FileText } from "lucide-react";
import { describe, expect, it } from "vitest";
import { WorkbenchRuntime } from "./runtime";
import { WorkbenchHomeSurface } from "./WorkbenchHomeSurface";

describe("WorkbenchHomeSurface", () => {
  it("renders launcher entries in registry order and opens the selected surface", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface({
      id: "file",
      kind: "file",
      title: "File",
      entry: {
        title: "文件",
        description: "浏览工作区文件",
        icon: <FileText aria-hidden="true" />,
        order: 20,
        instanceId: "file:root",
      },
      create: () => <div>File surface</div>,
    });
    runtime.registerSurface({
      id: "browser",
      kind: "browser",
      title: "Browser",
      entry: {
        title: "浏览器",
        description: "浏览网页",
        icon: <Globe2 aria-hidden="true" />,
        order: 10,
      },
      create: () => <div>Browser surface</div>,
    });

    render(<WorkbenchHomeSurface runtime={runtime} />);

    const buttons = screen.getAllByRole("button");
    expect(buttons[0]).toHaveTextContent("浏览器");
    expect(buttons[1]).toHaveTextContent("文件");

    fireEvent.click(buttons[0]);
    const activeId = runtime.store.getState().auxiliaryGroup.activeSurfaceId;
    expect(activeId).toMatch(/^browser:/);
    expect(runtime.store.getState().instances[activeId ?? ""]).toMatchObject({
      definitionId: "browser",
      kind: "browser",
    });
  });

  it("shows a quiet empty state when no surface exposes a launcher entry", () => {
    const runtime = new WorkbenchRuntime();
    runtime.registerSurface({
      id: "internal",
      kind: "internal",
      title: "Internal",
      create: () => null,
    });

    render(<WorkbenchHomeSurface runtime={runtime} />);
    expect(screen.getByText(/暂时没有可用入口|No entries are available yet/)).toBeVisible();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
