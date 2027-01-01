import { isValidElement, type ReactElement } from "react";
import { ChevronRight, LoaderCircle, type LucideIcon } from "lucide-react";
import { Card } from "@/shared/ui";

type ExtensionCardProps = {
  name: string;
  source: string;
  description: string;
  icon: LucideIcon | string | ReactElement<unknown>;
  className: string;
  status: string | null;
  statusClass: string;
  loading?: boolean;
  onOpen: () => void;
};

export default function ExtensionCard({
  name, source, description, icon: Icon, className, status, statusClass, loading, onOpen,
}: ExtensionCardProps) {
  return (
    <Card interactive padding="none" className="min-h-[132px] overflow-hidden">
      <button type="button" onClick={onOpen} disabled={loading} className="group block h-full w-full p-4 text-left disabled:cursor-wait">
        <div className="flex items-start gap-3">
          <div className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-[11px] ${className}`}>
            {isValidElement(Icon) ? Icon : typeof Icon === "string"
                ? <img src={Icon} alt="" className="h-8 w-8 object-contain" />
                : <Icon size={22} />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h4 className="truncate text-sm font-semibold text-text-primary">{name}</h4>
              {status ? <span className={`text-xs ${statusClass}`}>· {status}</span> : null}
            </div>
            <p className="mt-1 text-xs text-text-tertiary">{source}</p>
          </div>
          {loading ? <LoaderCircle size={16} className="animate-spin text-text-tertiary" /> : <ChevronRight size={17} className="text-text-tertiary transition-transform group-hover:translate-x-0.5" />}
        </div>
        <p className="mt-4 line-clamp-2 text-xs leading-5 text-text-secondary">{description}</p>
      </button>
    </Card>
  );
}
