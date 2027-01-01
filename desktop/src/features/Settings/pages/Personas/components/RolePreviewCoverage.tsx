import type { TrialReply } from "@/shared/api/rolePreview";
import { ROLE_FIELDS } from "../constants";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

export default function RolePreviewCoverage({ reply }: { reply: TrialReply }) {
  const t = useRoleTranslation();
  const { fields, budgetTokens, estimatedTokens } = reply.coverage;
  const prior = reply.session ? reply.session.turns - 1 : 0;
  const keys = ["name", ...ROLE_FIELDS] as const;
  const full = keys.filter(key => fields[key].status === "full");
  const shortened = keys.filter(key => fields[key].status === "shortened");
  const omitted = keys.filter(key => {
    const value = fields[key];
    return value.status === "omitted" && value.reason === "budget";
  });
  const labels = (list: typeof full) => list.map(key => t("form." + key)).join(" · ");

  return (
    <div className="space-y-1 text-xs leading-5 text-text-secondary">
      {!!shortened.length && <p>{t("preview.shortened", { fields: labels(shortened) })}</p>}
      {!!omitted.length && <p>{t("preview.omitted", { fields: labels(omitted) })}</p>}
      <details>
        <summary className="cursor-pointer select-none hover:text-text-primary">
          {t("preview.sent")} · {prior ? t("preview.history", { count: prior }) : t("preview.noHistory")}
          {" · "}{t("preview.tokens", { count: reply.usage.totalTokens })}
        </summary>
        <div className="mt-1.5 space-y-0.5 border-l border-border pl-3">
          <p>{t("preview.full", { fields: labels(full) })}</p>
          <p>{t(fields.preferences.status === "full" ? "preview.prefsSent" : "preview.prefsAbsent")}</p>
          <p>{t("preview.estimate", { used: estimatedTokens, budget: budgetTokens })}</p>
        </div>
      </details>
    </div>
  );
}
