import { Monitor, Wrench } from "lucide-react";
import {
  MOBILE_ACCESS_MODES,
  changeMobileAccessMode,
  changeMobileAccessScope,
  describeMobileAccessMode,
  mobileAccessScopeLabel,
} from "./mobileAccessModes";

const checkboxClass = "h-4 w-4 shrink-0 rounded border-border accent-primary";

type Props<T extends string> = {
  scopes: readonly T[];
  available: readonly T[];
  english: boolean;
  disabled?: boolean;
  onChange?: (next: T[]) => void;
};

/** Shared UI for Cloud Host permission ceilings and Direct pairing requests. */
export default function MobileAccessPermissions<T extends string>({
  scopes, available, english, disabled = false, onChange,
}: Props<T>) {
  const language = english ? "en" : "zh";
  const detailScopes = onChange
    ? [...new Set([...available, ...scopes])]
    : [...new Set(scopes)];
  return (
    <div className="space-y-3">
      <div className="space-y-3">
        {MOBILE_ACCESS_MODES.map((mode) => {
          const access = describeMobileAccessMode(mode.id, scopes, available);
          const Icon = mode.id === "tools" ? Wrench : Monitor;
          const status = access.state === "full"
            ? (english ? "Allowed" : "已开放")
            : access.state === "partial"
              ? (english ? "Partially allowed" : "部分开放")
              : (english ? "Not allowed" : "未开放");
          const content = (
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <Icon aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-icon-secondary" />
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-sm font-medium text-text-primary">{mode.title[language]}</span>
                  <span className="text-xs text-text-secondary">{status} · {access.selected}/{access.total}</span>
                </div>
                <p className="text-xs leading-5 text-text-secondary">{mode.description[language]}</p>
                {onChange && access.available < access.total ? (
                  <p className="text-xs leading-5 text-text-tertiary">
                    {access.available === 0
                      ? (english ? "Not requested by this device." : "此设备未申请该模式的权限。")
                      : (english
                        ? `This device requested only ${access.available}/${access.total} permissions; the full mode is unavailable.`
                        : `此设备仅申请 ${access.available}/${access.total} 项权限，无法开放完整模式。`)}
                  </p>
                ) : null}
              </div>
            </div>
          );
          return onChange ? (
            <label key={mode.id} className="flex items-start gap-3 rounded-ui-control px-1 py-1">
              {content}
              <input type="checkbox" className={checkboxClass + " mt-1"}
                aria-label={mode.title[language]}
                aria-checked={access.state === "partial" ? "mixed" : access.allAvailableSelected}
                checked={access.allAvailableSelected}
                ref={(node) => { if (node) node.indeterminate = access.state === "partial"; }}
                disabled={disabled || access.available === 0}
                onChange={(event) => onChange(changeMobileAccessMode(mode.id, scopes, available, event.target.checked))}
              />
            </label>
          ) : (
            <div key={mode.id} className="px-1 py-1">{content}</div>
          );
        })}
      </div>
      <p className="text-xs leading-5 text-text-secondary">
        {english
          ? "This grants access to capabilities, not automatic approval of individual operations."
          : "此处授权使用能力，不代表自动批准每一次具体操作。"}
      </p>
      {detailScopes.length ? (
        <details className="text-xs text-text-secondary">
          <summary className="cursor-pointer select-none py-1 font-medium">
            {english ? "Permission details" : "权限明细"} · {scopes.length}
          </summary>
          {onChange ? (
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {detailScopes.map((scope) => (
                <label key={scope} className="flex items-center gap-2 py-1">
                  <input type="checkbox" className={checkboxClass}
                    aria-label={mobileAccessScopeLabel(scope, language)}
                    checked={scopes.includes(scope)}
                    disabled={disabled || (!available.includes(scope) && !scopes.includes(scope))}
                    onChange={(event) => onChange(changeMobileAccessScope(scope, scopes, available, event.target.checked))}
                  />
                  <span>{mobileAccessScopeLabel(scope, language)}</span>
                </label>
              ))}
            </div>
          ) : (
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
              {detailScopes.map((scope) => <span key={scope}>{mobileAccessScopeLabel(scope, language)}</span>)}
            </div>
          )}
        </details>
      ) : null}
    </div>
  );
}
