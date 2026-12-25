import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useChatRuntime } from "@/features/chat/core/runtime";
import { insertExplicitSkill } from "@/features/chat/components/AgentSkillComposerSuggestion";
import { getWenshuAgent, checkWenshuAgent, installWenshu, setWenshuAgent } from "@/shared/api/wenshu";
import { useTranslation } from "react-i18next";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  FileText,
  Files,
  Presentation,
  Sheet,
} from "lucide-react";
import { Button } from "@/shared/ui/Button";
import InternalConnectorWorkbenchLayout from "@/app/Layouts/InternalConnectorWorkbenchLayout";
import { useBuiltin } from "../../useBuiltin";
import Alert from "@/shared/ui/Alert";
import { message } from "@/shared/ui/Message";
import word from "./docx.webp";
import excel from "./xlsx.webp";
import slides from "./pptx.webp";
import pdf from "./pdf.webp";

const formats = [
  {
    id: "docx",
    name: "Word",
    icon: FileText,
    image: word,
    tone: "bg-blue-50 text-blue-800 dark:bg-blue-950/50 dark:text-blue-200",
    tools: ["docx_create", "docx_read", "docx_review"],
  },
  {
    id: "xlsx",
    name: "Excel",
    icon: Sheet,
    image: excel,
    tone: "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200",
    tools: ["xlsx_create", "xlsx_read", "xlsx_fill", "xlsx_recalculate"],
  },
  {
    id: "pptx",
    name: "PowerPoint",
    icon: Presentation,
    image: slides,
    tone: "bg-orange-50 text-orange-800 dark:bg-orange-950/50 dark:text-orange-200",
    tools: ["pptx_create", "pptx_read", "pptx_replace"],
  },
  {
    id: "pdf",
    name: "PDF",
    icon: Files,
    image: pdf,
    tone: "bg-rose-50 text-rose-800 dark:bg-rose-950/50 dark:text-rose-200",
    tools: ["pdf_create", "pdf_read", "pdf_fill", "pdf_split", "pdf_merge"],
  },
] as const;
const shared = [
  "office_export",
  "page_preview",
  "wenshu_validate",
  "wenshu_runtime",
  "wenshu_guide",
  "wenshu_examples",
];
const key = "app.connectors.";
const prefix = key + "gallery.";
const overview = "/extensions/connectors/wenshu";

const skillName = (id: string) => "wenshu-" + id;

export default function WenshuPage() {
  const { t } = useTranslation();
  const { format } = useParams();
  const selected = formats.find((item) => item.id === format);
  const visibleFormats = selected ? [selected] : [...formats];
  const toolCount = visibleFormats.reduce<number>((count, item) => count + item.tools.length, shared.length);
  const [choice, choose] = useState(0);
  const ws = useBuiltin(getWenshuAgent);
  const [installing, setInstalling] = useState(false);
  const wsState = installing ? "installing" : ws.busy ? "checking" : (ws.access?.state ?? "host");
  const wsStatus = t(key + "wenshuState." + wsState);
  const available = wsState === "ready" && ws.access?.agentEnabled === true;
  const runtime = useChatRuntime();
  const navigate = useNavigate();
  const openWenshuDraft = (skill: string, prompt: string) => {
    if (runtime.isThreadBusy(null)) {
      message.warning(t("app.connectors.gallery.busy"));
      return;
    }
    runtime.enterWelcomeState();
    const current = runtime.getState().composer.text;
    const example = insertExplicitSkill("$", skill) + prompt;
    runtime.setComposerText(current ? current + "\n" + example : example);
    void navigate("/chat");
  };

  return (
    <InternalConnectorWorkbenchLayout
      title={t(key + "wenshu")}
      titleMeta={selected && <span className="text-sm text-text-secondary">/ {selected.name}</span>}
      back={
        selected
          ? { to: overview, label: t(prefix + "back") }
          : { to: "/extensions/connectors", label: t("atlas.page.backToConnectors") }
      }
      slot={
        <div className="flex flex-wrap items-center gap-3 text-xs text-text-secondary">
          <span className="flex-1" role="status">
            {wsStatus}
          </span>
          <Button
            size="xs"
            variant="secondary"
            disabled={ws.busy || installing}
            onClick={() => void ws.refresh(checkWenshuAgent)}
          >
            {t("atlas.settings.agent.check")}
          </Button>
        </div>
      }
    >
      <div key={selected?.id ?? "all"} className="stable-scrollbar h-full overflow-y-auto">
        <div className="w-full space-y-5 pb-6">
          {!selected ? (
            <div className="grid gap-4 sm:grid-cols-2">
              {formats.map((format) => (
                <Link
                  key={format.id}
                  to={overview + "/" + format.id}
                  onClick={() => choose(0)}
                  className={`group relative isolate flex min-h-44 lg:min-h-[clamp(210px,29vh,300px)] flex-col items-start overflow-hidden rounded-ui-panel p-5 lg:p-7 text-left focus-visible:outline-primary ${format.tone}`}
                >
                  <format.icon size={28} strokeWidth={1.7} />
                  <span className="mt-4 text-lg lg:text-xl font-semibold">{format.name}</span>
                  <span className="mt-0.5 max-w-[54%] text-sm leading-5 opacity-85">
                    {t(key + "wenshuSkill" + format.name)}
                  </span>
                  <span className="mt-auto inline-flex items-center gap-1 pt-3 text-xs font-medium">
                    {t(prefix + "explore")}
                    <ChevronRight size={13} />
                  </span>
                  <img
                    alt=""
                    src={format.image}
                    className={`absolute -right-[6%] -z-10 w-[49%] rotate-6 rounded-sm bg-white shadow-lg motion-safe:transition-transform group-hover:rotate-3 group-hover:scale-105 ${format.id === "xlsx" || format.id === "pptx" ? "top-[25%]" : "top-[19%]"}`}
                  />
                </Link>
              ))}
            </div>
          ) : (
            <div className="grid gap-6 md:grid-cols-[1.25fr_1fr] lg:gap-10">
              <figure
                className={`flex min-w-0 flex-col justify-center gap-3 rounded-ui-panel p-5 ${selected.tone}`}
              >
                <img
                  className="mx-auto max-h-[min(54vh,540px)] max-w-full bg-white shadow-md"
                  src={selected.image}
                  alt={t(prefix + selected.id + ".sample")}
                />
                <figcaption className="text-center text-xs">
                  {t(prefix + selected.id + ".sample")}.{selected.id}
                </figcaption>
              </figure>
              <div className="flex min-w-0 flex-col justify-center gap-5 py-3">
                <div>
                  <h3 className="text-xl font-semibold">{t(key + "wenshuSkill" + selected.name)}</h3>
                  <p className="mt-2 text-sm leading-6 text-text-secondary">
                    {t(prefix + selected.id + ".scope")}
                  </p>
                </div>
                <fieldset className="space-y-2">
                  <legend className="text-xs text-text-tertiary">{t(prefix + "try")}</legend>
                  {[0, 1, 2].map((i) => (
                    <label
                      key={i}
                      className={`flex cursor-pointer items-center gap-2 rounded-ui-control border px-4 py-3 text-sm leading-5 focus-within:ring-2 focus-within:ring-primary/40 ${choice === i ? "border-primary bg-surface-secondary" : "border-border hover:bg-surface-secondary"}`}
                    >
                      <input
                        type="radio"
                        name="wenshu-prompt"
                        className="sr-only"
                        checked={choice === i}
                        onChange={() => choose(i)}
                      />
                      <span className="flex-1">{t(prefix + selected.id + ".p" + i)}</span>
                      {choice === i && <Check size={15} className="shrink-0 text-primary" />}
                    </label>
                  ))}
                </fieldset>
                <Button
                  variant="primary"
                  className="w-full"
                  disabled={!available}
                  onClick={() => openWenshuDraft(skillName(selected.id), t(prefix + selected.id + ".p" + choice))}
                >
                  {t(prefix + "use")}
                  <ArrowUpRight size={15} />
                </Button>
                {!available && <p className="text-xs text-text-secondary">{t(prefix + "enable")}</p>}
              </div>
            </div>
          )}
          <details className="group text-xs text-text-secondary">
            <summary className="flex cursor-pointer list-none items-center gap-1 [&::-webkit-details-marker]:hidden">
              <ChevronDown size={14} className="-rotate-90 group-open:rotate-0" />
              {t(key + "wenshuSkills")} · {visibleFormats.length}
              <span className="mx-2 h-3 border-l border-border" aria-hidden="true" />
              {t(prefix + "tools")} · {toolCount}
            </summary>
            <div className="mt-3 divide-y divide-border">
              {[...visibleFormats, { name: t(prefix + "shared"), tools: shared }].map((row) => (
                <div
                  key={row.name}
                  className="grid items-center gap-2 py-3 md:grid-cols-[minmax(14rem,1fr)_2fr] md:gap-5"
                >
                  {"id" in row ? (
                    <div className="space-y-1">
                      <code className="font-medium text-text-primary">{skillName(row.id)}</code>
                      {!selected && <p className="leading-5">{t(prefix + row.id + ".scope")}</p>}
                    </div>
                  ) : (
                    <span>{row.name}</span>
                  )}
                  <div className="flex flex-wrap gap-1">
                    {row.tools.map((tool) => (
                      <code className="rounded bg-surface-secondary px-1.5" key={tool}>
                        {tool}
                      </code>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </details>
          <div className="space-y-3 border-t border-border pt-4">
            {["python", "dependencies", "installFailed"].includes(wsState) && (
              <Button
                size="xs"
                variant="secondary"
                onClick={async () => {
                  setInstalling(true);
                  try {
                    await ws.refresh(installWenshu);
                  } finally {
                    setInstalling(false);
                  }
                }}
              >
                {t("app.connectors.wenshuInstall")}
              </Button>
            )}
            {ws.error && <Alert variant="warning" title={ws.error} />}
            <label className="flex items-start gap-2 text-xs leading-5 text-text-secondary">
              <input
                type="checkbox"
                className="mt-1"
                checked={ws.access?.agentEnabled ?? false}
                disabled={ws.busy || !ws.access || installing}
                onChange={(event) => {
                  const enabled = event.currentTarget.checked;
                  void ws.refresh(() => setWenshuAgent(enabled));
                }}
              />
              {t("app.connectors.wenshuGrant")}
            </label>
          </div>
        </div>
      </div>
    </InternalConnectorWorkbenchLayout>
  );
}
