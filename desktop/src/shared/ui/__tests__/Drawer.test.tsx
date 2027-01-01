// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import { useEffect, useRef } from "react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import Drawer from "../Drawer";
import { Modal, ModalProvider } from "../Modal";

describe("Drawer", () => {
  it("renders null when closed", () => {
    const { container } = render(
      <Drawer open={false} onClose={() => {}}>
        Content
      </Drawer>,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders children when open", () => {
    render(
      <Drawer open onClose={() => {}}>
        <span data-testid="content">Drawer body</span>
      </Drawer>,
    );
    expect(screen.getByTestId("content")).toBeInTheDocument();
  });

  it("renders header", () => {
    render(
      <Drawer open onClose={() => {}} header={<span data-testid="header" />}>
        Content
      </Drawer>,
    );
    expect(screen.getByTestId("header")).toBeInTheDocument();
  });

  it("renders footer", () => {
    render(
      <Drawer open onClose={() => {}} footer={<span data-testid="footer" />}>
        Content
      </Drawer>,
    );
    expect(screen.getByTestId("footer")).toBeInTheDocument();
  });

  it("calls onClose when mask clicked", async () => {
    const handleClose = vi.fn();
    render(
      <Drawer open onClose={handleClose}>
        Content
      </Drawer>,
    );
    await userEvent.click(screen.getByLabelText("Close drawer"));
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose when close button clicked", async () => {
    const handleClose = vi.fn();
    render(
      <Drawer open onClose={handleClose} closeLabel="Close">
        Content
      </Drawer>,
    );
    const buttons = screen.getAllByRole("button", { name: "Close" });
    await userEvent.click(buttons[buttons.length - 1]);
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it("hides close button when showCloseButton is false", () => {
    render(
      <Drawer open onClose={() => {}} showCloseButton={false}>
        Content
      </Drawer>,
    );
    expect(screen.getAllByRole("button").length).toBe(1);
  });

  it("applies custom width", () => {
    render(
      <Drawer open onClose={() => {}} width={400}>
        Content
      </Drawer>,
    );
    expect(screen.getByRole("dialog")).toHaveStyle({ width: "400px" });
  });

  it("exposes modal dialog semantics and takes its name from the header", () => {
    render(
      <Drawer open onClose={() => {}} header={<h2>运行详情</h2>}>
        Content
      </Drawer>,
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleName("运行详情");
  });

  it("falls back to the close label when there is no header", () => {
    render(
      <Drawer open onClose={() => {}} closeLabel="关闭详情">
        Content
      </Drawer>,
    );
    expect(screen.getByRole("dialog")).toHaveAccessibleName("关闭详情");
  });

  it("closes on Escape", async () => {
    const handleClose = vi.fn();
    render(
      <Drawer open onClose={handleClose}>
        Content
      </Drawer>,
    );
    await userEvent.keyboard("{Escape}");
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it("keeps Escape disabled when enableEscapeClose is false", async () => {
    const handleClose = vi.fn();
    render(
      <Drawer open onClose={handleClose} enableEscapeClose={false}>
        Content
      </Drawer>,
    );
    await userEvent.keyboard("{Escape}");
    expect(handleClose).not.toHaveBeenCalled();
  });

  it("closes a global confirmation first and its parent drawer on the next Escape", async () => {
    const closeDrawer = vi.fn();
    const confirm = vi.fn();
    render(
      <ModalProvider>
        <Drawer open onClose={closeDrawer}>
          <button
            onClick={() => Modal.confirm({
              title: "移除人格",
              description: "确认移除当前人格？",
              onConfirm: confirm,
            })}
          >
            移除
          </button>
        </Drawer>
      </ModalProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "移除" }));
    expect(screen.getByText("确认移除当前人格？")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByText("确认移除当前人格？")).not.toBeInTheDocument();
    expect(confirm).not.toHaveBeenCalled();
    expect(closeDrawer).not.toHaveBeenCalled();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", repeat: true }));
    expect(closeDrawer).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    expect(closeDrawer).toHaveBeenCalledTimes(1);
  });

  it("keeps the dialog and drawer open during confirmation and shows a failure before retry", async () => {
    const user = userEvent.setup();
    const closeDrawer = vi.fn();
    let reject!: (error: Error) => void;
    const pending = new Promise<void>((_, fail) => { reject = fail; });
    const confirm = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(undefined);
    render(
      <ModalProvider>
        <Drawer open onClose={closeDrawer}>
          <button onClick={() => Modal.confirm({
            title: "停用人格", description: "确认停用？", confirmText: "确认停用", onConfirm: confirm,
          })}>停用</button>
        </Drawer>
      </ModalProvider>,
    );
    await user.click(screen.getByRole("button", { name: "停用" }));
    await user.click(screen.getByRole("button", { name: "确认停用" }));
    await user.keyboard("{Escape}");
    expect(screen.getByText("确认停用？")).toBeVisible();
    expect(closeDrawer).not.toHaveBeenCalled();
    reject(new Error("停用失败"));
    expect(await screen.findByText("停用失败")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "确认停用" }));
    await waitFor(() => expect(screen.queryByText("确认停用？")).toBeNull());
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(closeDrawer).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(closeDrawer).toHaveBeenCalledTimes(1);
  });

  it.each([{ enableEscapeClose: false }, { closable: false }])(
    "keeps a blocking global modal and the drawer below it open for %o",
    async (options) => {
      const closeDrawer = vi.fn();
      render(
        <ModalProvider>
          <Drawer open onClose={closeDrawer}>
            <button onClick={() => Modal.show({ content: "处理中", ...options })}>
              处理
            </button>
          </Drawer>
        </ModalProvider>,
      );
      await userEvent.click(screen.getByRole("button", { name: "处理" }));
      await userEvent.keyboard("{Escape}");
      expect(screen.getByText("处理中")).toBeInTheDocument();
      expect(closeDrawer).not.toHaveBeenCalled();
    },
  );

  it("respects visual order even when both layers mount together", async () => {
    const closeModal = vi.fn();
    const closeDrawer = vi.fn();
    render(
      <Drawer open onClose={closeDrawer}>
        <Modal open onClose={closeModal}>确认</Modal>
      </Drawer>,
    );
    await userEvent.keyboard("{Escape}");
    expect(closeModal).toHaveBeenCalledTimes(1);
    expect(closeDrawer).not.toHaveBeenCalled();
  });

  it("dismisses only the topmost overlay when a Modal opens above the drawer", async () => {
    const closeDrawer = vi.fn();
    const closeModal = vi.fn();
    const { rerender } = render(
      <Drawer open onClose={closeDrawer}>
        <span>drawer body</span>
      </Drawer>,
    );
    rerender(
      <Drawer open onClose={closeDrawer}>
        <Modal open onClose={closeModal} title="确认">
          inner
        </Modal>
      </Drawer>,
    );

    await userEvent.keyboard("{Escape}");
    expect(closeModal).toHaveBeenCalledTimes(1);
    expect(closeDrawer).not.toHaveBeenCalled();
  });

  it("moves focus into the panel and restores it on close", async () => {
    const trigger = document.createElement("button");
    trigger.textContent = "open";
    document.body.append(trigger);
    trigger.focus();

    const { rerender } = render(
      <Drawer open onClose={() => {}} header={<h2>详情</h2>}>
        Body
      </Drawer>,
    );
    await waitFor(() => expect(screen.getByRole("dialog")).toHaveFocus());

    rerender(
      <Drawer open={false} onClose={() => {}} header={<h2>详情</h2>}>
        Body
      </Drawer>,
    );
    await waitFor(() => expect(trigger).toHaveFocus());
    trigger.remove();
  });

  it("keeps focus on content that focuses itself on mount", async () => {
    const AutoFocusInput = () => {
      const ref = useRef<HTMLInputElement>(null);
      useEffect(() => {
        ref.current?.focus();
      }, []);
      return <input ref={ref} aria-label="pin" />;
    };

    render(
      <Drawer open onClose={() => {}} header={<h2>扫码</h2>}>
        <AutoFocusInput />
      </Drawer>,
    );

    await waitFor(() => expect(screen.getByLabelText("pin")).toHaveFocus());
  });

  it("does not steal Escape from a child Modal when the drawer re-renders", async () => {
    const closeModal = vi.fn();
    const closeDrawerA = vi.fn();
    const closeDrawerB = vi.fn();
    const { rerender } = render(
      <Drawer open onClose={closeDrawerA}>
        body
      </Drawer>,
    );
    rerender(
      <Drawer open onClose={closeDrawerA}>
        <Modal open onClose={closeModal} title="确认">
          inner
        </Modal>
      </Drawer>,
    );
    // A fresh onClose identity must not re-register the drawer above the Modal.
    rerender(
      <Drawer open onClose={closeDrawerB}>
        <Modal open onClose={closeModal} title="确认">
          inner
        </Modal>
      </Drawer>,
    );

    await userEvent.keyboard("{Escape}");
    expect(closeModal).toHaveBeenCalledTimes(1);
    expect(closeDrawerA).not.toHaveBeenCalled();
    expect(closeDrawerB).not.toHaveBeenCalled();
  });
});
