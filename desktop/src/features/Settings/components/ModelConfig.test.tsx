// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18next from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { describe, expect, it, vi } from "vitest";
import { updateRoleModelConfigParams, type RoleModelConfig } from "@/shared/api/modelSettings";
import type { ReactNode } from "react";

const modalMocks = vi.hoisted(() => ({
  showMock: vi.fn((_options: { content: ReactNode }) => "modal-1"),
  closeMock: vi.fn(),
}));

vi.mock("@/shared/ui/Modal", () => ({
  Modal: {
    show: modalMocks.showMock,
    close: modalMocks.closeMock,
  },
}));

vi.mock("@/shared/api/modelSettings", async importOriginal => ({
  ...(await importOriginal<typeof import("@/shared/api/modelSettings")>()),
  updateRoleModelConfigParams: vi.fn(),
}));

vi.mock("@/shared/business/modelAccess", () => ({
  hasConfiguredProviderBinding: (config: RoleModelConfig | null) =>
    Boolean(config?.remoteModelId),
}));

const i18n = i18next.createInstance();
void i18n.use(initReactI18next).init({
  lng: "en",
  fallbackLng: "en",
  resources: {
    en: {
      translation: {
        "settings.model.config.llm.title": "LLM",
        "settings.model.config.llm.subtitle": "LLM subtitle",
        "settings.model.config.configured": "Configured",
        "settings.model.config.notConfigured": "Not configured",
        "settings.model.config.selectModel": "Select model",
        "settings.model.config.connectionLabel": "Connection: {{provider}}",
        "settings.model.config.chooseModel": "Choose Model",
        "settings.model.config.openEditor": "Edit Params",
        "settings.model.config.viewDetails": "View Details",
        "settings.model.config.moreActionsAriaLabel": "More actions for {{model}}",
        "settings.model.config.editInDialogHint": "Edit in dialog",
        "settings.model.config.viewInDialogHint": "View in dialog",
      },
    },
  },
});

import ModelConfig from "./ModelConfig";

describe("ModelConfig", () => {
  it("renders summary card and opens dialog entry instead of inline params", async () => {
    const user = userEvent.setup();
    const config: RoleModelConfig = {
      id: "llm-1",
      type: "llm",
      name: "gpt-4.1",
      providerCode: "openai",
      providerConnectionId: "conn-openai",
      providerConnectionDisplayName: "OpenAI Main",
      providerTemplateCode: "openai",
      remoteModelId: "gpt-4.1",
      params: { temperature: 0.7, maxTokens: 4096 },
      isDefault: true,
      createdAt: "2026-07-06T10:00:00.000Z",
      updatedAt: "2026-07-06T10:00:00.000Z",
    };

    render(
      <I18nextProvider i18n={i18n}>
        <ModelConfig modelType="llm" config={config} onUpdated={() => {}} />
      </I18nextProvider>,
    );

    expect(screen.getByText("LLM")).toBeInTheDocument();
    expect(screen.getByText("LLM subtitle")).toBeInTheDocument();
    expect(screen.getByText("gpt-4.1")).toBeInTheDocument();
    expect(screen.queryByText("Temperature")).not.toBeInTheDocument();
    expect(screen.queryByText("Configured")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Configured")).toBeInTheDocument();
    const summary = screen.getByTestId("model-config-summary");
    expect(summary).not.toHaveClass(
      "border",
      "bg-surface-secondary",
      "rounded-ui-panel",
    );
    expect(
      screen.queryByRole("button", { name: "Choose Model" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Edit Params" }),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "More actions for LLM" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Edit Params" }));

    expect(modalMocks.showMock).toHaveBeenCalledTimes(1);

    await user.click(
      screen.getByRole("button", { name: "More actions for LLM" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Choose Model" }));

    expect(modalMocks.showMock).toHaveBeenCalledTimes(2);
  });
});


it("Child model output limit is editable without changing managed sampling", async () => {
  const config: RoleModelConfig = {
    id: "child-1", type: "agentTask", name: "fixture-child", providerCode: "openai",
    providerConnectionId: "conn-openai", providerConnectionDisplayName: "OpenAI Child", providerTemplateCode: "openai",
    remoteModelId: "fixture-child", params: {temperature:0,maxTokens:32768,topP:1,topK:20,frequencyPenalty:0,presencePenalty:0},
    isDefault: true, createdAt: "2026-12-09T00:00:00Z", updatedAt: "2026-12-09T00:00:00Z",
  };
  const updated={...config,params:{...config.params,maxTokens:8192}};
  vi.mocked(updateRoleModelConfigParams).mockResolvedValue(updated);
  const onUpdated=vi.fn();
  const user=userEvent.setup();
  render(<I18nextProvider i18n={i18n}><ModelConfig modelType="agentTask" config={config} onUpdated={onUpdated}/></I18nextProvider>);
  await user.click(screen.getByRole("button",{name:"More actions for settings.model.config.agentTask.title"}));
  await user.click(screen.getByRole("menuitem",{name:"Edit Params"}));
  const editor=modalMocks.showMock.mock.lastCall?.[0].content;
  render(<I18nextProvider i18n={i18n}>{editor}</I18nextProvider>);
  const output=screen.getByRole("spinbutton",{name:"Max Tokens"});
  expect(output).toHaveValue(32768);
  expect(output).toBeEnabled();
  expect(screen.getByRole("spinbutton",{name:"Temperature"})).toBeDisabled();
  fireEvent.change(output,{target:{value:"8192"}});
  await user.click(screen.getByRole("button",{name:"settings.model.config.save"}));
  await waitFor(()=>expect(onUpdated).toHaveBeenCalledWith(updated));
  expect(updateRoleModelConfigParams).toHaveBeenCalledWith("agentTask",{maxTokens:8192});
});
