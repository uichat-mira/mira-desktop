// @vitest-environment jsdom
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import MobileAccessPermissions from "./MobileAccessPermissions";
import { MOBILE_ACCESS_SCOPES } from "./mobileAccessModes";

describe("MobileAccessPermissions", () => {
  it("shows partial existing access in English without normalizing it", async () => {
    function Probe() {
      const [scopes, setScopes] = useState<string[]>(["threads:read"]);
      return <MobileAccessPermissions scopes={scopes} available={MOBILE_ACCESS_SCOPES}
        english onChange={setScopes} />;
    }
    render(<Probe />);
    const direct = screen.getByRole("checkbox", { name: "Remote chat mode" });
    const tools = screen.getByRole("checkbox", { name: "Tool mode" });
    expect(direct).toBePartiallyChecked();
    expect(tools).not.toBeChecked();
    expect(screen.getByText("Partially allowed · 1/7")).toBeInTheDocument();
    expect(screen.getByText(/Permission details/).closest("details")).not.toHaveAttribute("open");
    await userEvent.click(tools);
    expect(direct).toBePartiallyChecked();
    expect(tools).toBeChecked();
    await userEvent.click(screen.getByText(/Permission details/));
    expect(screen.getByRole("checkbox", { name: "Read threads" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Read messages" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Invoke remote tools" })).toBeChecked();
  });
});
