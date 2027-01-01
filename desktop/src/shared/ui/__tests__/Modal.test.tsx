// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ModalProvider, ModalShell, useModal, useModalDismissLock } from "../Modal";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("ModalShell", () => {
  it("renders null when closed", () => {
    const { container } = render(
      <ModalShell open={false} onClose={() => {}}>
        Content
      </ModalShell>,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders title and children", () => {
    render(
      <ModalShell open title="Title" onClose={() => {}}>
        <span data-testid="content">Body</span>
      </ModalShell>,
    );
    expect(screen.getByText("Title")).toBeInTheDocument();
    expect(screen.getByTestId("content")).toBeInTheDocument();
  });

  it("keeps large dialogs inside the chrome-safe viewport and exposes a clickable close button", async () => {
    const onClose = vi.fn();
    render(
      <ModalShell open title="Large dialog" height={760} maxHeight="90vh" onClose={onClose} footer={null}>
        Content
      </ModalShell>,
    );
    const dialog = screen.getByRole("dialog", { name: "Large dialog" });
    expect(dialog.parentElement).toHaveClass("mira-modal-viewport", "mira-window-no-drag");
    expect(dialog).toHaveClass("min-h-0");
    expect(dialog.style.maxHeight).toBe("min(100%, 90vh)");
    await userEvent.click(screen.getAllByLabelText("ui.modal.closeAria")[1]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("calls onClose when mask clicked", async () => {
    const handleClose = vi.fn();
    render(
      <ModalShell open onClose={handleClose}>
        Content
      </ModalShell>,
    );
    const [maskButton] = screen.getAllByLabelText("ui.modal.closeAria");
    await userEvent.click(maskButton);
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it("does not call onClose when maskClosable is false", async () => {
    const handleClose = vi.fn();
    render(
      <ModalShell open onClose={handleClose} maskClosable={false}>
        Content
      </ModalShell>,
    );
    const [maskButton] = screen.getAllByLabelText("ui.modal.closeAria");
    await userEvent.click(maskButton);
    expect(handleClose).not.toHaveBeenCalled();
  });

  it("calls onClose when Escape pressed", () => {
    const handleClose = vi.fn();
    render(
      <ModalShell open onClose={handleClose}>
        Content
      </ModalShell>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(handleClose).toHaveBeenCalledTimes(1);
  });

  it("locks only the owning shell until its last pending action settles", () => {
    function Pending() {
      useModalDismissLock(true);
      return null;
    }
    const close = vi.fn();
    const dialog = (count: number) => (
      <ModalShell open onClose={close}>
        {count > 0 && <Pending />}
        {count > 1 && <Pending />}
      </ModalShell>
    );
    const { rerender } = render(dialog(2));
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(3);
    for (const button of buttons) expect(button).toBeDisabled();
    rerender(dialog(1));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(close).not.toHaveBeenCalled();
    rerender(dialog(0));
    for (const button of buttons) expect(button).toBeEnabled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("renders custom footer", () => {
    render(
      <ModalShell
        open
        onClose={() => {}}
        footer={<span data-testid="footer" />}
      >
        Content
      </ModalShell>,
    );
    expect(screen.getByTestId("footer")).toBeInTheDocument();
  });

  it("hides footer when footer is null", () => {
    render(
      <ModalShell open onClose={() => {}} footer={null}>
        Content
      </ModalShell>,
    );
    expect(document.querySelector("footer")).not.toBeInTheDocument();
  });
});

function TestModal() {
  const modal = useModal();
  return (
    <button
      type="button"
      onClick={() =>
        modal.show({
          title: "Hello",
          content: <span data-testid="modal-body">World</span>,
        })
      }
    >
      Show
    </button>
  );
}

describe("ModalProvider", () => {
  it("shows and closes modal", async () => {
    render(
      <ModalProvider>
        <TestModal />
      </ModalProvider>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByTestId("modal-body")).toBeInTheDocument();

    const closeButtons = screen.getAllByLabelText("ui.modal.closeAria");
    await userEvent.click(closeButtons[closeButtons.length - 1]);
    expect(screen.queryByTestId("modal-body")).not.toBeInTheDocument();
  });
});
