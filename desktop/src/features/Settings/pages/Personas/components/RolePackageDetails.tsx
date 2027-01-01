import type { PackagePreview, PersonaPackage } from "@/shared/api/rolePackages";
import { useRoleTranslation } from "../i18n/useRoleTranslation";

export function packageAvatar(pkg: PersonaPackage) {
  const path = pkg.manifest.files.avatar;
  if (!path || !pkg.avatarBase64) return null;
  return `data:image/${path.endsWith(".png") ? "png" : "webp"};base64,${pkg.avatarBase64}`;
}

function fileContent(pkg: PersonaPackage, path: string) {
  if (path === pkg.manifest.files.avatar) {
    return <img src={packageAvatar(pkg) ?? undefined} alt={path} className="h-20 w-20 rounded-ui-panel object-contain" />;
  }
  const text = path === "manifest.json" ? JSON.stringify(pkg.manifest, null, 2)
    : path === "SOUL.md" ? pkg.soul
    : path === "IDENTITY.md" ? pkg.identity
    : path === "STYLE.md" ? pkg.style
    : pkg.examples?.find(example => example.path === path)?.text;
  // Untrusted author text must never activate Markdown links, images or HTML.
  return <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-6">{text}</pre>;
}

function FileView({ pkg, path }: { pkg: PersonaPackage; path: string }) {
  const entry = pkg.entries.find(item => item.path === path);
  if (!entry) return null;
  return (
    <div className="space-y-2 py-2">
      <details className="text-xs text-text-secondary">
        <summary className="cursor-pointer">{entry.bytes} B · SHA-256</summary>
        <code className="break-all">{entry.sha256}</code>
      </details>
      {fileContent(pkg, path)}
    </div>
  );
}

export default function RolePackageDetails({ pkg, review }: {
  pkg: PersonaPackage;
  review?: PackagePreview;
}) {
  const t = useRoleTranslation();
  const { manifest } = pkg;
  const previous = review?.previous;
  const paths = review ? review.changes.map(item => item.path) : pkg.entries.map(item => item.path);
  const avatar = packageAvatar(pkg);
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-3">
        {avatar && <img className="h-12 w-12 rounded-full object-cover" src={avatar} alt="" />}
        <div className="min-w-0 space-y-1 break-words">
          <h3 className="text-base font-semibold">{manifest.name}</h3>
          <p className="text-sm">{manifest.packageId} · {previous && <>{previous.manifest.version} → </>}{manifest.version}</p>
          <p className="text-xs text-text-secondary">
            {manifest.author ? t("transfer.authorClaim", { name: manifest.author }) : t("transfer.unknown")}
          </p>
        </div>
      </div>
      <details className="text-xs text-text-secondary">
        <summary className="cursor-pointer">SHA-256 · {pkg.sha256.slice(0, 12)}…</summary>
        <code className="break-all">{pkg.sha256}</code>
      </details>
      <div className="divide-y divide-border border-y border-border">
        {paths.map(path => {
          const change = review?.changes.find(item => item.path === path)?.change;
          const compare = previous && change !== "added" && change !== "unchanged";
          return (
            <details key={path} open={path === "SOUL.md"}>
              <summary className="cursor-pointer py-3 text-sm font-medium">
                {change && <span className="float-right text-xs text-text-secondary">{t(`transfer.${change}`)}</span>}
                <span className="break-all">{path}</span>
              </summary>
              {compare && previous && (
                <div className="mb-2 text-text-secondary">
                  <p className="text-xs font-medium">{t("transfer.before")}</p>
                  <FileView pkg={previous} path={path} />
                </div>
              )}
              {change !== "removed" && (
                <>
                  {compare && <p className="text-xs font-medium">{t("transfer.after")}</p>}
                  <FileView pkg={pkg} path={path} />
                </>
              )}
            </details>
          );
        })}
      </div>
    </section>
  );
}
