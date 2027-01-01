import { teamModes, type TeamMode } from "@ui-chat-mira/core";
import { Switch } from "@/shared/ui/Switch";
import { useEffect, useState, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { TextArea } from "@/shared/ui/Input";
import { Select } from "@/shared/ui/Select";
import { ModalShell } from "@/shared/ui/Modal";
import { forgeApi, type ForgeMainThread } from "@/shared/api/forge";
import { useChatRuntime } from "../core/runtime";
import { useWorkbenchRuntime } from "@/app/workbench/react";
import { chatWorkbenchThreadSessionId } from "../core/workbenchScope";
import { conversationText, type CliMember } from "./members";

export type Invitation = {
  follow?: CliMember;
  reply?: string;
  toMira?: boolean;
};
type Adapter = ForgeMainThread["adapter"];
type Props = {
  request: Invitation;
  threadId: string;
  scope: string;
  close: () => void;
  opened: (t: ForgeMainThread) => void;
  refresh: () => void;
};
export default function Invite({
  request,
  threadId,
  scope,
  close,
  opened,
  refresh,
}: Props) {
  const chat = useChatRuntime(),
    workbench = useWorkbenchRuntime();
  const { t } = useTranslation();
  const tr = (key: string) => t("app.workbench.agentTeam." + key);
  const [cli, setCli] = useState(!!request.follow);
  const [text, setText] = useState(request.reply ?? "");
  const [mode, setMode] = useState<TeamMode>("blind");
  const [ids, setIds] = useState<string[]>([]);
  const [sources] = useState(() =>
    (
      chat.store.getState().threads.find((x) => x.id === threadId)?.messages ??
      []
    )
      .filter((m) => m.threadId === threadId && m.status !== "streaming")
      .flatMap((m) => {
        const body = conversationText([m]);
        return body ? [{ id: m.id, role: m.role, body }] : [];
      })
      .reverse(),
  );
  const choices = sources.filter((m) => mode !== "blind" || m.role === "user");
  const needsSelection =
    !request.toMira && !request.follow && mode === "selected" && !ids.length;
  const [adapters, setAdapters] = useState<Adapter[]>([]);
  const [adapter, setAdapter] = useState<Adapter>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const created = request.follow?.thread;
  useEffect(() => {
    if (!cli || created) return;
    let active = true;
    setError("");
    forgeApi.getMeta().then(
      (meta) => {
        if (!active) return;
        setAdapters(meta.mainThreadAdapters);
      },
      () => {
        if (active) setError(tr("forgeError"));
      },
    );
    return () => {
      active = false;
    };
  }, [cli, created]);
  const current = () =>
    chat.store.getState().activeThreadId === threadId &&
    workbench.getActiveSessionId() === chatWorkbenchThreadSessionId(threadId);
  async function submit() {
    const content = text.trim();
    if (!current() || !content || submitting.current) return;
    if (needsSelection) return;
    const context = { mode, ...(ids.length ? { sourceIds: ids } : {}) };
    if (!cli) {
      const existing = chat.store.getState().composer.text;
      const brief = request.toMira
        ? content
        : [
            tr("delegate"),
            tr("parameters") + " " + JSON.stringify(context),
            content,
          ].join("\n");
      chat.setComposerText(existing ? existing + "\n\n" + brief : brief);
      close();
      workbench.setAuxiliaryVisible(false);
      return;
    }
    if (!created && !adapter) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const pending = forgeApi.sendChatTurn(threadId, {
        adapter: created?.adapter ?? adapter!,
        message: content,
        ...(created ? { threadId: created.id } : context),
      });
      const timer = setInterval(refresh, 2500);
      const { thread } = await pending.finally(() => clearInterval(timer));
      if (!current()) return;
      if (
        !thread.id.startsWith(scope) ||
        thread.adapter !== (created?.adapter ?? adapter) ||
        (created && created.id !== thread.id)
      )
        throw Error(tr("forgeError"));
      opened(thread);
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("sendError"));
      refresh();
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return (
    <ModalShell
      open
      title={tr(request.toMira ? "toMira" : request.follow ? "ask" : "invite")}
      onClose={close}
      width={460}
      footer={
        <Button
          variant="primary"
          size="sm"
          disabled={
            busy ||
            needsSelection ||
            !text.trim() ||
            (cli && !created && !adapter)
          }
          onClick={submit}
        >
          {tr(busy ? "sending" : cli ? "send" : "draft")}
        </Button>
      }
    >
      <div className="space-y-4">
        {!request.toMira && !created && (
          <Select
            label={tr("type")}
            value={cli ? "cli" : "native"}
            onChange={(v) => {
              setCli(v === "cli");
              setError("");
            }}
            options={[
              { value: "native", label: tr("native") },
              { value: "cli", label: tr("localCli") },
            ]}
            disabled={busy}
          />
        )}
        {cli && !created && (
          <>
            <Select
              label={tr("adapter")}
              value={adapter ?? ""}
              onChange={(v) => setAdapter(adapters.find((a) => a === v))}
              options={[
                { value: "", label: tr("choose") },
                ...adapters.map((value) => ({ value, label: value })),
              ]}
              disabled={busy}
            />
          </>
        )}
        {created && (
          <p className="break-words text-xs">
            {created.title} · {created.adapter}
          </p>
        )}
        <TextArea
          label={tr(cli ? "sentText" : "task")}
          value={text}
          onChange={setText}
          rows={4}
          disabled={busy}
        />
        {!request.toMira && !created && (
          <>
            <Select
              label={tr("handoff")}
              value={mode}
              disabled={busy}
              options={teamModes.map((value) => ({ value, label: tr(value) }))}
              onChange={(v) => {
                setMode(v as TeamMode);
                setIds([]);
                setError("");
              }}
            />
            <p className="text-xs leading-5 text-text-secondary">
              {tr(mode + "Hint")}
            </p>
            {mode !== "conversation" && (
              <div className="max-h-36 overflow-y-auto">
                {!choices.length && (
                  <p className="text-xs text-text-secondary">
                    {tr("emptyContext")}
                  </p>
                )}
                {choices.map(({ id, body }) => (
                  <div
                    key={id}
                    className="flex items-center gap-2 py-1.5 text-xs"
                  >
                    <Switch
                      size="sm"
                      ariaLabel={body.slice(0, 80)}
                      disabled={busy}
                      checked={ids.includes(id)}
                      onChange={() =>
                        setIds((old) =>
                          old.includes(id)
                            ? old.filter((x) => x !== id)
                            : [...old, id],
                        )
                      }
                    />
                    <details className="min-w-0 flex-1">
                      <summary className="cursor-pointer truncate">
                        {body}
                      </summary>
                      <p className="whitespace-pre-wrap break-words py-2">
                        {body}
                      </p>
                    </details>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
        {!request.toMira && (
          <p className="text-xs leading-5 text-text-secondary">
            {tr(cli ? "cliNote" : "nativeNote")}
          </p>
        )}
        {error && (
          <p role="alert" className="break-words text-xs text-danger">
            {error}
          </p>
        )}
      </div>
    </ModalShell>
  );
}
