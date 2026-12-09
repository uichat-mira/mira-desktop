// @vitest-environment jsdom
import { useState } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import InternalConnectorWorkbenchLayout from "./InternalConnectorWorkbenchLayout";

function Example() {
  const [tab, setTab] = useState<"list" | "settings">("list");
  const location = useLocation();
  return (
    <InternalConnectorWorkbenchLayout
      miniTitle="Connector"
      title="Example"
      description="Connector description"
      back={{ to: "/extensions/connectors?view=internal", label: "Back to connectors" }}
      tabs={[{ value: "list", label: "Library" }, { value: "settings", label: "Settings" }]}
      activeTab={tab}
      onTabChange={setTab}
      tabsLabel="Connector views"
      notice={<div>Connector notice</div>}
      slot={<button>Header action</button>}
    >
      <div>{tab === "list" ? "Library content" : "Settings content"}</div>
      <output>{location.pathname + location.search}</output>
    </InternalConnectorWorkbenchLayout>
  );
}

describe("internal connector workbench layout", () => {
  it("composes an accessible tab panel, header action, notice and return link", async () => {
    const user = userEvent.setup();
    render(<MemoryRouter initialEntries={["/example"]}><Example /></MemoryRouter>);
    expect(screen.getByRole("heading", { name: "Example" })).toBeInTheDocument();
    expect(screen.getByRole("tablist", { name: "Connector views" })).toBeInTheDocument();
    expect(screen.getByRole("tabpanel", { name: "Library" })).toHaveTextContent("Library content");
    expect(screen.getByText("Connector notice")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Header action" })).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    expect(screen.getByRole("tabpanel", { name: "Settings" })).toHaveTextContent("Settings content");
    await user.click(screen.getByRole("link", { name: "Back to connectors" }));
    expect(screen.getByText("/extensions/connectors?view=internal")).toBeInTheDocument();
  });
});
