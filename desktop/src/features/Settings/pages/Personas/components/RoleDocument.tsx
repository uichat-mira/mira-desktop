import { useState } from "react";
import { ChevronDown, Maximize2 } from "lucide-react";
import { IconButton } from "@/shared/ui/Button";
import NavigationCardTabs from "@/shared/ui/NavigationCardTabs";
import { FIELD_META } from "../constants";
import { useRoleTranslation } from "../i18n/useRoleTranslation";
import type { RoleDraft, RoleField, RoleLlmProfile } from "../types";
import RoleExamples from "./RoleExamples";
import RoleLlmProfileCard from "./RoleLlmProfileCard";

type Section = "identity" | "examples" | "model";

// Presentation order only. Existing packages and prompts retain their own field order.
const identity: RoleField[] = ["description", "persona", "style", "worldview", "scenario", "constraints"];
const examples: RoleField[] = ["exampleDialogues"];

interface RoleDocumentProps {
  draftValues: RoleDraft;
  draftLlmProfile: RoleLlmProfile;
  onFieldChange: (field: RoleField, value: string) => void;
  onOpenFieldDrawer: (field: RoleField) => void;
  onOpenLlmProfileDrawer: () => void;
}

export default function RoleDocument({
  draftValues, draftLlmProfile, onFieldChange, onOpenFieldDrawer, onOpenLlmProfileDrawer,
}: RoleDocumentProps) {
  const t = useRoleTranslation();
  const [section, setSection] = useState<Section>("identity");
  const fields = section === "examples" ? examples : identity;

  return (
    <NavigationCardTabs<Section>
      ariaLabel={t("editor.title")}
      activeTabStyle="plain"
      className="!sticky top-0 z-10 bg-surface-primary"
      value={section}
      onChange={setSection}
      tabs={[
        { value: "identity", label: t("editor.title") },
        { value: "examples", label: t("form.exampleDialogues") },
        { value: "model", label: t("llmProfile.title") },
      ]}
      panelClassName="min-w-0"
      panel={section === "model" ? (
        <section className="grid min-w-0 gap-2 py-4">
          <span className="text-xs text-text-secondary">{t("versions.local")}</span>
          <RoleLlmProfileCard profile={draftLlmProfile} onClick={onOpenLlmProfileDrawer} />
        </section>
      ) : fields.map(field => {
        const Icon = FIELD_META[field].icon;
        const label = t("form." + field);
        const advanced = label + " · " + t("editorStudio.advanced");
        const editor = (
          <div key={field} className="relative border-b border-border py-3 last:border-0">
            <details open className="group">
              <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-ui-control pr-10 text-sm font-semibold text-text-primary focus-visible:ring-2 focus-visible:ring-primary/30 [&::-webkit-details-marker]:hidden">
                <Icon className="size-4 shrink-0 text-icon-secondary" />
                {label}
                <ChevronDown className="ml-auto size-4 shrink-0 -rotate-90 text-icon-secondary group-open:rotate-0" />
              </summary>
              <textarea
                aria-label={label}
                rows={1}
                className="mt-1 block min-h-7 w-full resize-none rounded-ui-control bg-transparent py-0.5 text-sm leading-7 text-text-secondary placeholder:text-text-tertiary focus:bg-surface-secondary focus:text-text-primary focus:outline-none focus:ring-2 focus:ring-primary/20 [field-sizing:content]"
                value={draftValues[field]}
                placeholder={t("guide." + field + ".description")}
                onChange={event => onFieldChange(field, event.currentTarget.value)}
              />
            </details>
            <IconButton size="sm" className="absolute top-3 right-0"
              title={advanced} ariaLabel={advanced} onClick={() => onOpenFieldDrawer(field)}>
              <Maximize2 className="size-3.5" />
            </IconButton>
          </div>
        );
        return field === "exampleDialogues" ? (
          <RoleExamples key={field} value={draftValues[field]} onChange={value => onFieldChange(field, value)}>
            {editor}
          </RoleExamples>
        ) : editor;
      })}
    />
  );
}
