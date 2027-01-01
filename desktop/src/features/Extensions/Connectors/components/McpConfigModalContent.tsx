import { useTranslation } from "react-i18next";
import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/shared/ui/Button";
import { TextArea, TextInput } from "@/shared/ui/Input";
import {
  getExternalMcpServerConfig,
  getExternalMcpServerConfigSchema,
  updateExternalMcpServerConfig,
  type ExternalMcpConfigSchemaResolution,
  type ExternalMcpConfigUpdate,
  type ExternalMcpServerConfigRecord,
} from "@/shared/api/tools";

type ConfigData = {
  schema: ExternalMcpConfigSchemaResolution;
  config: ExternalMcpServerConfigRecord;
};

type McpConfigModalContentProps = {
  serverId: string;
  onCancel: () => void;
  onSaved: () => void;
};

export default function McpConfigModalContent({ serverId, onCancel, onSaved }: McpConfigModalContentProps) {
  const { t } = useTranslation();
  const [data, setData] = useState<ConfigData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([getExternalMcpServerConfigSchema(serverId), getExternalMcpServerConfig(serverId)])
      .then(([schema, config]) => {
        if (!cancelled) setData({ schema, config });
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(cause instanceof Error && cause.message ? cause.message : t("settings.mcp.messages.configLoadFailed"));
      });
    return () => { cancelled = true; };
  }, [serverId, t]);

  if (!data) {
    return error ? (
      <div role="alert" className="rounded-ui-control border border-danger/20 bg-danger/5 px-3 py-2 text-sm text-danger">{error}</div>
    ) : (
      <div className="flex min-h-[220px] items-center justify-center gap-2 text-sm text-text-secondary">
        <Loader2 className="size-4 animate-spin" />{t("settings.mcp.config.loading")}
      </div>
    );
  }

  const save = async (input: ExternalMcpConfigUpdate) => {
    setIsSubmitting(true);
    setError(null);
    try {
      await updateExternalMcpServerConfig(serverId, input);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.mcp.messages.configSaveFailed"));
      setIsSubmitting(false);
      return;
    }
    onSaved();
  };

  return <ConfigForm {...data} isSubmitting={isSubmitting} error={error} onCancel={onCancel} onSubmit={save} />;
}

type FormState = {
  endpointUrl: string;
  command: string;
  argsText: string;
  cwd: string;
  envJson: string;
  authType: "none" | "bearer";
  timeoutMs: string;
  customHeadersJson: string;
  bearerToken: string;
};

function ConfigForm({
  schema,
  config,
  isSubmitting,
  error,
  onCancel,
  onSubmit,
}: ConfigData & {
  isSubmitting: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (input: ExternalMcpConfigUpdate) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState<FormState>({
    endpointUrl: config.endpointUrl ?? "",
    command: config.command ?? "",
    argsText: config.argsText ?? "",
    cwd: config.cwd ?? "",
    envJson: config.envJson ?? "{}",
    authType: config.authType,
    timeoutMs: String(config.timeoutMs),
    customHeadersJson: config.customHeadersJson,
    bearerToken: "",
  });

  const fieldKeys = useMemo(() => new Set(schema.fields.map((field) => field.key)), [schema.fields]);
  const showsAuth = fieldKeys.has("bearerToken") || fieldKeys.has("customHeadersJson");
  const isCommandTransport =
    fieldKeys.has("command") || fieldKeys.has("argsText") || fieldKeys.has("cwd") || fieldKeys.has("envJson");
  const packageHint = config.packageName?.trim();

  const renderField = (field: ExternalMcpConfigSchemaResolution["fields"][number]) => {
    const label = ["endpointUrl", "bearerToken", "timeoutMs", "customHeadersJson"].includes(field.key)
      ? t("settings.mcp.config." + field.key)
      : field.label;
    const commonProps = {
      label,
      placeholder: field.placeholder,
      disabled: isSubmitting,
    };

    switch (field.key) {
      case "endpointUrl":
        return (
          <TextInput
            key={field.key}
            {...commonProps}
            value={form.endpointUrl}
            onChange={(value) => setForm((current) => ({ ...current, endpointUrl: value }))}
            type="url"
          />
        );
      case "command":
        return (
          <TextInput
            key={field.key}
            {...commonProps}
            value={form.command}
            onChange={(value) => setForm((current) => ({ ...current, command: value }))}
          />
        );
      case "argsText":
      case "customHeadersJson":
      case "cwd":
        return (
          <TextArea
            key={field.key}
            {...commonProps}
            value={
              field.key === "argsText"
                ? form.argsText
                : field.key === "cwd"
                  ? form.cwd
                  : form.customHeadersJson
            }
            onChange={(value) =>
              setForm((current) => ({
                ...current,
                [field.key]: value,
              }))
            }
            rows={6}
          />
        );
      case "envJson":
        return (
          <TextArea
            key={field.key}
            {...commonProps}
            value={form.envJson}
            onChange={(value) => setForm((current) => ({ ...current, envJson: value }))}
            rows={6}
          />
        );
      case "timeoutMs":
        return (
          <TextInput
            key={field.key}
            {...commonProps}
            value={form.timeoutMs}
            onChange={(value) => setForm((current) => ({ ...current, timeoutMs: value }))}
            type="number"
          />
        );
      case "bearerToken":
        return (
          <div key={field.key} className="space-y-2">
            <TextInput
              {...commonProps}
              value={form.bearerToken}
              onChange={(value) => setForm((current) => ({ ...current, bearerToken: value }))}
              type="password"
              placeholder={config.hasBearerToken ? t("settings.mcp.config.clearTokenHint") : field.placeholder}
            />
            {config.hasBearerToken ? (
              <div className="text-xs text-text-tertiary">{t("settings.mcp.config.clearTokenHint")}</div>
            ) : null}
          </div>
        );
      default:
        return (
          <TextInput
            key={field.key}
            {...commonProps}
            value={String(field.defaultValue ?? "")}
            onChange={() => undefined}
            disabled
          />
        );
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="stable-scrollbar min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
        <div className="rounded-ui-control border border-border bg-surface-secondary px-3 py-2 text-xs text-text-secondary">
          {t("settings.mcp.config.knownPartial")}
        </div>

        {isCommandTransport ? (
          <div className="space-y-2 rounded-ui-control border border-border bg-surface-secondary px-3 py-3">
            <div className="text-xs font-medium text-text-secondary">{t("settings.mcp.config.launcher")}</div>
            <div className="flex flex-wrap items-center gap-2 text-sm text-text-primary">
              <span className="rounded-full border border-border bg-surface-primary px-2 py-0.5 text-[11px] text-text-tertiary">
                {form.command || "npx"}
              </span>
              {packageHint ? (
                <span className="rounded-full border border-border bg-surface-primary px-2 py-0.5 text-[11px] text-text-tertiary">
                  {packageHint}
                </span>
              ) : null}
            </div>
            <div className="text-xs leading-5 text-text-tertiary">
              {packageHint ? t("settings.mcp.config.packageLauncher") : t("settings.mcp.config.localLauncher")}
            </div>
          </div>
        ) : null}

        {schema.fields.map(renderField)}

        {showsAuth ? (
          <div className="space-y-2">
            <div className="text-xs font-medium text-text-secondary">{t("settings.mcp.config.authType")}</div>
            <div className="flex flex-wrap gap-2">
              <Button
                variant={form.authType === "none" ? "secondary" : "outline"}
                size="sm"
                onClick={() => setForm((current) => ({ ...current, authType: "none" }))}
                disabled={isSubmitting}
              >
                {t("settings.mcp.config.authTypeNone")}
              </Button>
              <Button
                variant={form.authType === "bearer" ? "secondary" : "outline"}
                size="sm"
                onClick={() => setForm((current) => ({ ...current, authType: "bearer" }))}
                disabled={isSubmitting}
              >
                {t("settings.mcp.config.authTypeBearer")}
              </Button>
            </div>
          </div>
        ) : null}

        {schema.notes && schema.notes.length > 0 ? (
          <div className="space-y-1 rounded-ui-control border border-border bg-surface-secondary px-3 py-3">
            <div className="text-xs font-medium text-text-secondary">{t("settings.mcp.config.notesTitle")}</div>
            {schema.notes.map((note) => (
              <div key={note} className="text-xs text-text-tertiary">
                {note}
              </div>
            ))}
          </div>
        ) : null}

        {error ? (
          <div className="rounded-ui-control border border-danger/20 bg-danger/5 px-3 py-2 text-xs text-danger">
            {error}
          </div>
        ) : null}
      </div>

      <div className="mt-4 flex shrink-0 justify-end gap-2 border-t border-border pt-4">
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={isSubmitting}>
          {t("settings.mcp.config.cancel")}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={isSubmitting}
          onClick={() =>
            onSubmit({
              endpointUrl: fieldKeys.has("endpointUrl") ? form.endpointUrl : undefined,
              command: fieldKeys.has("command") ? form.command : undefined,
              argsText: fieldKeys.has("argsText") ? form.argsText : undefined,
              cwd: fieldKeys.has("cwd") ? form.cwd : undefined,
              envJson: fieldKeys.has("envJson") ? form.envJson : undefined,
              authType: form.authType,
              timeoutMs: Number(form.timeoutMs || "0"),
              customHeadersJson: fieldKeys.has("customHeadersJson") ? form.customHeadersJson : "",
              bearerToken:
                fieldKeys.has("bearerToken") && form.authType === "bearer"
                  ? form.bearerToken
                  : null,
            })
          }
        >
          {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
          {isSubmitting ? t("settings.mcp.config.saveLoading") : t("settings.mcp.config.save")}
        </Button>
      </div>
    </div>
  );
}
