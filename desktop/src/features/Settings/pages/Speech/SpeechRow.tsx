import type { ReactNode } from "react";
import { SectionCardRow } from "@/shared/ui/SectionCard";

export default function SpeechRow({ label, hint, children }: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <SectionCardRow>
      <div className="min-w-0">
        <div className="text-sm font-medium text-text-primary">{label}</div>
        {hint && <div className="mt-0.5 text-xs leading-5 text-text-secondary">{hint}</div>}
      </div>
      <div className="w-[min(17rem,43vw)] min-w-0">{children}</div>
    </SectionCardRow>
  );
}
