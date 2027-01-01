import { ArrowRight, BookOpen, Library, Search, TextQuote } from "lucide-react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import InternalConnectorWorkbenchLayout from "@/app/Layouts/InternalConnectorWorkbenchLayout";
import { checkAtlasAgent, getAtlasAgent, setAtlasAgent } from "@/shared/api/atlas";
import Alert from "@/shared/ui/Alert";
import { Button } from "@/shared/ui/Button";
import { useBuiltin } from "../useBuiltin";
import cover from "./AtlasCover.svg";

const capabilities = [
  { id: "list", icon: Library, color: "bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" },
  { id: "search", icon: Search, color: "bg-sky-50 text-sky-800 dark:bg-sky-950 dark:text-sky-200" },
  { id: "read", icon: TextQuote, color: "bg-orange-50 text-orange-800 dark:bg-orange-950 dark:text-orange-200" },
];

export default function AtlasPage() {
  const { t } = useTranslation();
  const { access, busy, error, refresh } = useBuiltin(getAtlasAgent);
  return (
    <InternalConnectorWorkbenchLayout
      title={t("atlas.page.title")}
      icon={<BookOpen />}
      back={{ to: "/extensions/connectors", label: t("atlas.page.backToConnectors") }}
      slot={
        <div className="flex items-center gap-3 text-xs text-text-secondary">
          <span role="status">{t("atlas.settings.agent." + (busy ? "checking" : (access?.state ?? "host")))}</span>
          <Button size="xs" variant="secondary" disabled={busy} onClick={() => void refresh(checkAtlasAgent)}>
            {t("atlas.settings.agent.check")}
          </Button>
        </div>
      }
    >
      <div className="stable-scrollbar h-full space-y-4 overflow-y-auto pb-6">
        <section className="relative isolate overflow-hidden rounded-ui-panel bg-[#edf4e9] text-[#164c47] dark:bg-[#143d39] dark:text-[#e4f2e9]">
          <img
            alt=""
            src={cover}
            className="absolute bottom-0 right-0 -z-10 h-full w-auto max-w-none [mask-image:linear-gradient(to_right,transparent,black_24%)] opacity-90 dark:brightness-75"
          />
          <div className="absolute inset-0 -z-10 bg-gradient-to-r from-[#edf4e9] via-[#edf4e9]/95 to-transparent sm:via-35% sm:to-70% dark:from-[#143d39] dark:via-[#143d39]/95" />
          <div className="flex min-h-[clamp(252px,37vh,380px)] flex-col items-start justify-center gap-5 p-6 lg:p-10">
            <span className="font-serif text-xs tracking-[.32em]">ATLAS</span>
            <h2 className="font-serif text-2xl font-semibold tracking-wide lg:text-3xl xl:text-4xl">
              {t("atlas.intro.headline")}
            </h2>
            <Link
              to="/atlas"
              className="mt-2 inline-flex items-center gap-3 rounded-ui-control bg-[#165952] px-4 py-2.5 text-sm font-medium text-white hover:bg-[#104640] focus-visible:outline-primary"
            >
              {t("app.connectors.openAtlas")}
              <ArrowRight size={16} />
            </Link>
          </div>
        </section>
        <div className="grid gap-4 md:grid-cols-3">
          {capabilities.map(({ id, icon: Icon, color }) => (
            <section key={id} className={"rounded-ui-panel p-5 lg:p-6 " + color}>
              <div className="flex items-center justify-between gap-2">
                <Icon size={24} strokeWidth={1.6} />
                <code className="text-xs opacity-80">atlas_{id}</code>
              </div>
              <h3 className="mb-1 mt-4 text-base font-semibold">{t("atlas.intro." + id)}</h3>
              <p className="text-sm leading-6">{t("atlas.intro." + id + "Description")}</p>
            </section>
          ))}
        </div>
        {error && <Alert variant="warning" title={error} />}
        <label className="flex items-start gap-2 border-t border-border pt-4 text-xs leading-5 text-text-secondary">
          <input
            type="checkbox"
            className="mt-1"
            checked={access?.agentEnabled ?? false}
            disabled={busy || !access}
            onChange={(event) => {
              const enabled = event.currentTarget.checked;
              void refresh(() => setAtlasAgent(enabled));
            }}
          />
          {t("atlas.settings.agent.grant")}
        </label>
      </div>
    </InternalConnectorWorkbenchLayout>
  );
}
