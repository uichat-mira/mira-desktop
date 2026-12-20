import { PackageImport } from "./PackageImport";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import {
  Check,
  ChevronRight,
  Download,
  File,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  LoaderCircle,
  Pencil,
  Presentation,
  Search,
  Trash2,
  X,
} from "lucide-react";
import AppPageLayout from "@/app/Layouts/AppPageLayout";
import ExtensionCard from "../ExtensionCard";
import { Button, IconButton, MarkdownText, Modal, Result, Skeleton, TextInput } from "@/shared/ui";
import { ModalShell } from "@/shared/ui/Modal";
import {
  deleteSkill,
  getSkillCatalog,
  getSkillDetail,
  getSkillFileContent,
  exportSkillPackage,
  setSkillEnabled,
  installSkillRuntime,
  updateSkill,
  type SkillCatalogItem,
  type SkillDetail,
  type SkillFileDescriptor,
  type SkillRuntimeStatus,
} from "@/shared/api/skills";
import { getSkillPresentation, type SkillIconKind } from "./catalog";
import { EXTENSION_CATALOG_GRID_CLASS, EXTENSION_CATALOG_SCROLL_CLASS } from "../catalogStyles";

const categoryKeys: Record<string, string> = {
  "": "all", 精选技能: "featured", 办公效率: "office", 商业金融: "finance",
  内容创作: "writing", 学术研究: "academic", 营销增长: "marketing", 工程研发: "engineering", 其他: "other",
};
const categoryLabel = (t: TFunction, name: string) =>
  Object.hasOwn(categoryKeys, name) ? t("settings.skills.center." + categoryKeys[name]) : name;
const sourceLabel = (t: TFunction, source: string) =>
  source === "用户导入" ? t("settings.skills.center.sourceUser") : source;
const invocationLabel = (t: TFunction, skill: SkillCatalogItem) => {
  if (skill.invocation === "unavailable") return t("settings.skills.center.incompatible");
  if (skill.invocation === "explicit") return t("settings.skills.center.manual");
  return t("settings.skills.center.enabled");
};

function SkillCommand({ id, starter }: { id: string; starter?: string }) {
  const { t } = useTranslation();
  const [message, setMessage] = useState("");
  const command = "/skill:" + id + (starter ? " " + starter : "");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setMessage(t("settings.skills.center.copied"));
    } catch {
      setMessage(t("settings.skills.center.copyError"));
    }
  };
  return (
    <div className="space-y-2 px-2 py-3 text-xs">
      <code className="block select-text break-all">{command}</code>
      <Button size="xs" variant="secondary" onClick={copy}>
        {starter ? t("settings.skills.center.start") : t("settings.skills.center.copy")}
      </Button>
      <p role="status">{message}</p>
    </div>
  );
}

const PREFERRED_CATEGORIES = ["办公效率", "商业金融", "内容创作", "学术研究", "营销增长", "工程研发"];

const iconConfig: Record<SkillIconKind, { Icon: typeof FileText; className: string }> = {
  spreadsheet: { Icon: FileSpreadsheet, className: "bg-emerald-50 text-emerald-500" },
  pdf: { Icon: FileText, className: "bg-red-50 text-red-400" },
  word: { Icon: FileText, className: "bg-blue-50 text-blue-500" },
  presentation: { Icon: Presentation, className: "bg-violet-50 text-violet-500" },
  markdown: { Icon: FileText, className: "bg-surface-secondary text-text-tertiary" },
};

const runtimeLabel = (t: TFunction, status: SkillRuntimeStatus) => {
  if (status === "available") return t("settings.skills.center.available");
  if (status === "not-installed") return t("settings.skills.center.missingRuntime");
  if (status === "broken") return t("settings.skills.center.broken");
  if (status === "unknown") return t("settings.skills.center.unknown");
  return null;
};

const runtimeClassName = (status: SkillRuntimeStatus) => {
  if (status === "available") return "text-success-text";
  if (status === "broken") return "text-danger-text";
  return "text-text-tertiary";
};

const originLabel = (t: TFunction, origin: SkillCatalogItem["origin"]) => {
  if (origin === "built-in") return t("settings.skills.center.builtin");
  if (origin === "user") return t("settings.skills.center.user");
  return t("settings.skills.center.external");
};

const formatBytes = (bytes: number | null) => {
  if (bytes === null) return "-";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

const parseMarkdownDocument = (content: string) => {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines[0]?.trim() !== "---") return { body: content, metadata: [] as Array<[string, unknown]> };

  const closingIndex = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (closingIndex === -1) return { body: content, metadata: [] as Array<[string, unknown]> };

  try {
    const parsed = parseYaml(lines.slice(1, closingIndex).join("\n")) as unknown;
    const metadata = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? Object.entries(parsed as Record<string, unknown>)
      : [];

    return {
      body: lines.slice(closingIndex + 1).join("\n").trimStart(),
      metadata,
    };
  } catch {
    return { body: content, metadata: [] as Array<[string, unknown]> };
  }
};

const formatMetadataValue = (value: unknown) => {
  if (value === null || value === undefined) return "-";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return stringifyYaml(value).trim();
};

const METADATA_LABEL_KEYS: Record<string, string> = {
  id: "settings.skills.metadata.labels.id",
  name: "settings.skills.metadata.labels.name",
  displayName: "settings.skills.metadata.labels.displayName",
  description: "settings.skills.metadata.labels.description",
  version: "settings.skills.metadata.labels.version",
  category: "settings.skills.metadata.labels.category",
  visibility: "settings.skills.metadata.labels.visibility",
  source: "settings.skills.metadata.labels.source",
  status: "settings.skills.metadata.labels.status",
  "execution.context": "settings.skills.metadata.labels.executionContext",
  "execution.agent": "settings.skills.metadata.labels.executionAgent",
  "execution.allowedTools": "settings.skills.metadata.labels.allowedTools",
  "execution.runtimeBindings": "settings.skills.metadata.labels.runtimeBindings",
  "execution.workspaceBound": "settings.skills.metadata.labels.workspaceBound",
};

const METADATA_VALUE_KEYS: Record<string, Record<string, string>> = {
  visibility: {
    public: "settings.skills.metadata.values.visibility.public",
    private: "settings.skills.metadata.values.visibility.private",
  },
  status: {
    active: "settings.skills.metadata.values.status.active",
    review: "settings.skills.metadata.values.status.review",
    draft: "settings.skills.metadata.values.status.draft",
    deprecated: "settings.skills.metadata.values.status.deprecated",
  },
  "execution.context": {
    fork: "settings.skills.metadata.values.executionContext.fork",
    inline: "settings.skills.metadata.values.executionContext.inline",
  },
  "execution.agent": {
    subAgent: "settings.skills.metadata.values.executionAgent.subAgent",
    mainAgent: "settings.skills.metadata.values.executionAgent.mainAgent",
  },
  "execution.workspaceBound": {
    true: "settings.skills.metadata.values.workspaceBound.true",
    false: "settings.skills.metadata.values.workspaceBound.false",
  },
};

const METADATA_TOOL_KEYS: Record<string, string> = {
  read: "settings.skills.metadata.values.tools.read",
  list: "settings.skills.metadata.values.tools.list",
  glob: "settings.skills.metadata.values.tools.glob",
  grep: "settings.skills.metadata.values.tools.grep",
  terminal: "settings.skills.metadata.values.tools.terminalSession",
  github_repository: "settings.skills.metadata.values.tools.githubRepository",
  github_pull_request: "settings.skills.metadata.values.tools.githubPullRequest",
  github_actions: "settings.skills.metadata.values.tools.githubActions",
};

const translateMetadata = (t: TFunction, key: string, fallback: string) =>
  String(t(key, { defaultValue: fallback }));

const formatMetadataLabel = (key: string, t: TFunction) => {
  const translationKey = METADATA_LABEL_KEYS[key];
  return translationKey ? translateMetadata(t, translationKey, key) : key;
};

const formatLocalizedMetadataValue = (key: string, value: unknown, t: TFunction) => {
  const fallback = formatMetadataValue(value);

  if (key === "execution.allowedTools") {
    const tools = Array.isArray(value)
      ? value.map(String)
      : typeof value === "string"
        ? value.split(",")
        : [];
    const localizedTools = tools
      .map((tool) => tool.trim())
      .filter(Boolean)
      .map((tool) => {
        const translationKey = METADATA_TOOL_KEYS[tool];
        return translationKey ? translateMetadata(t, translationKey, tool) : tool;
      });
    return localizedTools.length > 0 ? localizedTools.join("、") : fallback;
  }

  const normalizedValue = typeof value === "string" || typeof value === "boolean"
    ? String(value).trim()
    : fallback;
  const translationKey = METADATA_VALUE_KEYS[key]?.[normalizedValue];
  return translationKey ? translateMetadata(t, translationKey, fallback) : fallback;
};

type SkillView = SkillCatalogItem & {
  icon: SkillIconKind;
};

const toSkillView = (skill: SkillCatalogItem): SkillView => {
  const presentation = getSkillPresentation(skill.id);
  return { ...skill, icon: presentation.icon };
};

export default function SkillsSettings() {
  const { t } = useTranslation();
  const [disabledIds, setDisabledIds] = useState<string[]>([]);
  const [activeCategory, setActiveCategory] = useState("");
  const [creating, setCreating] = useState(false);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [skills, setSkills] = useState<SkillCatalogItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [selectedSkill, setSelectedSkill] = useState<SkillDetail | null>(null);
  const [installingSkillId, setInstallingSkillId] = useState<string | null>(null);
  const [deletingSkillId, setDeletingSkillId] = useState<string | null>(null);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice(null), 2600);
  }, []);

  const loadCatalog = useCallback(async () => {
    setCatalogLoading(true);
    setCatalogError(null);
    try {
      const response = await getSkillCatalog();
      setSkills(response.skills);
      setDisabledIds(response.disabledIds ?? []);
    } catch (error) {
      setCatalogError(error instanceof Error ? error.message : t("settings.skills.center.loadFailed"));
    } finally {
      setCatalogLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadCatalog();
    const reload = () => void loadCatalog();
    window.addEventListener("mira:skills-changed", reload);
    return () => window.removeEventListener("mira:skills-changed", reload);
  }, [loadCatalog]);

  const skillViews = useMemo(() => skills.map(toSkillView), [skills]);

  const categories = useMemo(() => {
    const discovered = [...new Set(skillViews.map((skill) => skill.category).filter(Boolean))];
    const ordered = [
      ...PREFERRED_CATEGORIES.filter((category) => discovered.includes(category)),
      ...discovered.filter((category) => !PREFERRED_CATEGORIES.includes(category)),
    ];
    return ["", ...(skillViews.some(skill => skill.featured) ? ["精选技能"] : []), ...ordered.filter(category => category !== "精选技能")];
  }, [skillViews]);

  useEffect(() => {
    if (!categories.includes(activeCategory)) setActiveCategory("");
  }, [activeCategory, categories]);

  const visibleSkills = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    return skillViews.filter((skill) => {
      const matchesCategory = !activeCategory || (activeCategory === "精选技能"
        ? skill.featured
        : skill.category === activeCategory);
      const matchesQuery = !normalizedQuery || `${skill.id} ${skill.name} ${skill.description} ${sourceLabel(t, skill.source)} ${categoryLabel(t, skill.category)}`.toLowerCase().includes(normalizedQuery);
      return matchesCategory && matchesQuery;
    });
  }, [activeCategory, query, skillViews, t]);
  const visibleDisabled = activeCategory ? [] : disabledIds.filter(id => id.toLowerCase().includes(query.trim().toLowerCase()));

  const openSkill = async (id: string) => {
    setDetailLoadingId(id);
    try {
      setSelectedSkill(await getSkillDetail(id));
    } catch (error) {
      showNotice(error instanceof Error ? error.message : t("settings.skills.center.detailFailed"));
    } finally {
      setDetailLoadingId(null);
    }
  };

  const refreshSkills = () => {
    window.dispatchEvent(new Event("mira:skills-changed"));
  };

  const toggle = async (id: string, enabled: boolean) => {
    try {
      await setSkillEnabled(id, enabled);
      setSelectedSkill(null);
      refreshSkills();
    } catch (error) {
      showNotice(error instanceof Error ? error.message : t("settings.skills.center.stateFailed"));
    }
  };

  const installSkill = async (skill: SkillDetail) => {
    setInstallingSkillId(skill.id);
    showNotice(skill.runtime.status === "broken" ? t("settings.skills.center.repairing") : t("settings.skills.center.installing"));
    try {
      const installed = await installSkillRuntime(skill.id);
      setSelectedSkill(installed);
      refreshSkills();
      showNotice(
        installed.runtime.status === "available"
          ? t("settings.skills.center.ready")
          : installed.runtime.error || t("settings.skills.center.unavailable"),
      );
    } catch (error) {
      showNotice(error instanceof Error ? error.message : t("settings.skills.center.installFailed"));
    } finally {
      setInstallingSkillId(null);
    }
  };

  const handleSkillChanged = async (skill: SkillDetail) => {
    setSelectedSkill(skill);
    refreshSkills();
  };

  const handleDelete = (skill: SkillDetail) => {
    Modal.confirm({
      title: t("settings.skills.center.removeQuestion",{name:skill.name}),
      description: t("settings.skills.center.removeHint"),
      confirmText: t("settings.skills.center.delete"),
      cancelText: t("settings.skills.center.cancel"),
      tone: "danger",
      onConfirm: async () => {
        setDeletingSkillId(skill.id);
        try {
          await deleteSkill(skill.id);
          setSelectedSkill(null);
          refreshSkills();
          showNotice(t("settings.skills.center.removed",{name:skill.name}));
        } catch (error) {
          showNotice(error instanceof Error ? error.message : t("settings.skills.center.deleteFailed"));
        } finally {
          setDeletingSkillId(null);
        }
      },
    });
  };

  return (
    <>
      <AppPageLayout
        miniTitle={t("app.navigation.extensions")}
        title={t("app.navigation.skills")}
        contentWidth="full"
        contentClassName="pt-6"
        scrollBody={false}
      >
        <div className="flex min-h-0 flex-1 flex-col gap-5">
          <div className="flex min-w-0 shrink-0 items-center gap-3">
            <div className="stable-scrollbar min-w-0 flex-1 overflow-x-auto pb-1">
              <div className="flex gap-1">
                {categories.map((category) => (
                  <Button key={category} size="xs" variant={activeCategory === category ? "secondary" : "ghost"} onClick={() => setActiveCategory(category)} className="shrink-0">
                    {categoryLabel(t, category)}
                  </Button>
                ))}
              </div>
            </div>

            {skills.some(skill => skill.id === "skill-creator" && skill.invocation !== "unavailable") && (
              <>
                <Button size="xs" variant="secondary" onClick={() => setCreating(true)}>{t("settings.skills.center.create")}</Button>
                <ModalShell open={creating} onClose={() => setCreating(false)} title={t("settings.skills.center.create")} width={480} footer={null}>
                  <SkillCommand id="skill-creator" starter={t("settings.skills.center.starter")} />
                </ModalShell>
              </>
            )}
            <PackageImport onInstalled={skill => {
              setActiveCategory("");
              setQuery("");
              setSelectedSkill(skill);
              refreshSkills();
            }} />
            <div className={`h-8 shrink-0 overflow-hidden transition-[width] duration-200 ease-out ${searchOpen || query ? "w-40" : "w-8"}`}>
              {searchOpen || query ? (
                <TextInput autoFocus ariaLabel={t("settings.skills.center.search")} compact placeholder={t("settings.skills.center.search")} value={query} onChange={setQuery} onBlur={() => setSearchOpen(false)} />
              ) : (
                <IconButton ariaLabel={t("settings.skills.center.search")} size="sm" styleType="filled" onClick={() => setSearchOpen(true)}>
                  <Search size={17} />
                </IconButton>
              )}
            </div>
          </div>

          <div className={EXTENSION_CATALOG_SCROLL_CLASS}>
            {visibleDisabled.map(id => (
              <div key={id} className="mb-2 flex items-center gap-3 text-sm text-text-secondary">
                <span>{id} · {t("settings.skills.center.disabled")}</span>
                <Button size="xs" variant="secondary" onClick={() => void toggle(id, true)}>{t("settings.skills.center.enable")}</Button>
              </div>
            ))}
            {catalogLoading ? (
              <div className={EXTENSION_CATALOG_GRID_CLASS}><Skeleton.Card showAvatar /><Skeleton.Card showAvatar /><Skeleton.Card showAvatar /></div>
            ) : catalogError ? (
              <Result variant="danger" size="sm" title={t("settings.skills.center.loadFailed")} description={catalogError} action={<Button size="sm" variant="secondary" onClick={() => void loadCatalog()}>{t("settings.skills.center.retry")}</Button>} />
            ) : visibleSkills.length || visibleDisabled.length ? (
              <div className={EXTENSION_CATALOG_GRID_CLASS}>
                {visibleSkills.map((skill) => (
                  <SkillCard
                    key={skill.id}
                    skill={skill}
                    loading={detailLoadingId === skill.id}
                    onOpen={() => void openSkill(skill.id)}
                  />
                ))}
              </div>
            ) : (
              <Result size="sm" icon={<Search className="h-4 w-4" />} title={t("settings.skills.center.empty")} description={t("settings.skills.center.tryOther")} />
            )}
          </div>
        </div>
      </AppPageLayout>

      {notice ? <div role="status" className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-[10px] bg-ink px-4 py-2 text-xs text-white shadow-shadow-md">{notice}</div> : null}
      {selectedSkill ? (
        <SkillDetailModal
          skill={selectedSkill}
          installing={installingSkillId === selectedSkill.id}
          deleting={deletingSkillId === selectedSkill.id}
          onClose={() => setSelectedSkill(null)}
          onInstall={() => void installSkill(selectedSkill)}
          onChanged={(skill) => void handleSkillChanged(skill)}
          onDisable={() => void toggle(selectedSkill.id, false)}
          onDelete={() => void handleDelete(selectedSkill)}
          onNotice={showNotice}
        />
      ) : null}
    </>
  );
}

function SkillCard({ skill, loading, onOpen }: { skill: SkillView; loading: boolean; onOpen: () => void }) {
  const { t } = useTranslation();
  const { Icon, className } = iconConfig[skill.icon];
  const invocation = invocationLabel(t, skill);
  return (
    <ExtensionCard
      name={skill.name}
      source={t("settings.skills.center.from",{source:sourceLabel(t,skill.source)})}
      description={skill.description}
      icon={Icon}
      className={className}
      status={invocation}
      statusClass={skill.invocation === "unavailable" ? "text-danger-text" : "text-text-tertiary"}
      loading={loading}
      onOpen={onOpen}
    />
  );
}

function SkillDetailModal({
  skill,
  installing,
  deleting,
  onClose,
  onInstall,
  onChanged,
  onDisable,
  onDelete,
  onNotice,
}: {
  skill: SkillDetail;
  installing: boolean;
  deleting: boolean;
  onClose: () => void;
  onInstall: () => void;
  onChanged: (skill: SkillDetail) => void;
  onDisable: () => void;
  onDelete: () => void;
  onNotice: (message: string) => void;
}) {
  const { t } = useTranslation();
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set(["reference", "references", "runtime", "scripts", "templates", "examples"]));
  const [selectedFile, setSelectedFile] = useState("SKILL.md");
  const [fileContent, setFileContent] = useState<string>("");
  const [fileLoading, setFileLoading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [fileTruncated, setFileTruncated] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState({
    name: skill.name,
    version: skill.version,
    source: skill.source,
    category: skill.category,
    description: skill.description,
    featured: skill.featured,
  });

  useEffect(() => {
    setSelectedFile(skill.files.some((file) => file.path === "SKILL.md") ? "SKILL.md" : skill.files[0]?.path || "");
    setEditing(false);
    setDraft({
      name: skill.name,
      version: skill.version,
      source: skill.source,
      category: skill.category,
      description: skill.description,
      featured: skill.featured,
    });
  }, [skill.id]);

  const selectedDescriptor = skill.files.find((file) => file.path === selectedFile) ?? null;

  useEffect(() => {
    let cancelled = false;
    if (editing || !selectedDescriptor?.contentAvailable) {
      setFileContent("");
      setFileError(null);
      setFileTruncated(false);
      return () => { cancelled = true; };
    }
    setFileLoading(true);
    setFileError(null);
    void getSkillFileContent(skill.id, selectedDescriptor.path)
      .then((response) => {
        if (cancelled) return;
        setFileContent(response.content);
        setFileTruncated(response.truncated);
      })
      .catch((error) => {
        if (cancelled) return;
        setFileError(error instanceof Error ? error.message : t("settings.skills.center.fileError"));
      })
      .finally(() => {
        if (!cancelled) setFileLoading(false);
      });
    return () => { cancelled = true; };
  }, [editing, selectedDescriptor?.contentAvailable, selectedDescriptor?.path, skill.id]);

  const rootFiles = skill.files.filter((file) => !file.path.includes("/"));
  const folderEntries = Array.from(new Set(skill.files.filter((file) => file.path.includes("/")).map((file) => file.path.split("/")[0]))).map((folder) => ({
    folder,
    files: skill.files.filter((file) => file.path.startsWith(`${folder}/`)),
  }));

  const toggleFolder = (folder: string) => setExpandedFolders((current) => {
    const next = new Set(current);
    if (next.has(folder)) next.delete(folder);
    else next.add(folder);
    return next;
  });

  const handleSave = async () => {
    setSaving(true);
    try {
      const updated = await updateSkill(skill.id, draft);
      onChanged(updated);
      setEditing(false);
      onNotice(t("settings.skills.center.updated"));
    } catch (error) {
      onNotice(error instanceof Error ? error.message : t("settings.skills.center.updateFailed"));
    } finally {
      setSaving(false);
    }
  };

  const markdownDocument = fileContent && selectedDescriptor?.extension === ".md"
    ? parseMarkdownDocument(fileContent)
    : { body: fileContent, metadata: [] as Array<[string, unknown]> };

  return (
    <ModalShell
      open
      onClose={onClose}
      width={1080}
      height="min(760px, calc(100vh - 64px))"
      showCloseButton={false}
      footer={null}
      bodyClassName="flex overflow-hidden p-0"
      title={
        <div className="flex w-full min-w-0 items-center gap-3">
          <span className="truncate">{skill.name}</span>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {skill.origin === "user" ? (
              <>
                <Button size="xs" variant="ghost" disabled={saving || deleting}
                  onClick={() => void exportSkillPackage(skill.id).catch(() => onNotice(t("settings.skills.center.exportFailed")))}>{t("settings.skills.center.exportZip")}</Button>
                <Button size="xs" variant="ghost" disabled={saving || deleting} onClick={onDisable}>{t("settings.skills.center.disable")}</Button>
                <Button size="xs" variant="ghost" onClick={() => setEditing((value) => !value)} disabled={saving || deleting}>
                  <Pencil size={14} />{editing ? t("settings.skills.center.back") : t("settings.skills.center.edit")}
                </Button>
                <Button size="xs" variant="ghost" onClick={onDelete} disabled={saving || deleting}>
                  {deleting ? <LoaderCircle size={14} className="animate-spin" /> : <Trash2 size={14} />}{deleting ? t("settings.skills.center.deleting") : t("settings.skills.center.delete")}
                </Button>
              </>
            ) : null}
            {skill.runtime.status === "not-installed" || skill.runtime.status === "broken" ? (
              <Button size="xs" variant="secondary" onClick={onInstall} disabled={installing || deleting || saving}>
                {installing ? <LoaderCircle size={14} className="animate-spin" /> : <Download size={14} />}
                {installing ? t("settings.skills.center.preparing") : skill.runtime.status === "broken" ? t("settings.skills.center.repair") : t("settings.skills.center.install")}
              </Button>
            ) : null}
            <IconButton ariaLabel={t("settings.skills.center.close")} size="sm" onClick={onClose}><X size={18} /></IconButton>
          </div>
        </div>
      }
    >
      <div className="grid h-full min-h-0 w-full grid-cols-[280px_minmax(0,1fr)]">
        <aside className="stable-scrollbar min-h-0 overflow-y-auto border-r border-border px-5 py-5">
          <p className="px-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-text-tertiary">{t("settings.skills.center.about")}</p>
          <p className="mt-3 px-2 text-xs leading-6 text-text-secondary">{skill.description}</p>
          <dl className="mt-5 grid grid-cols-[64px_minmax(0,1fr)] gap-x-2 gap-y-2 border-t border-border px-2 pt-4 text-xs">
            <dt className="text-text-tertiary">{t("settings.skills.center.source")}</dt><dd className="text-text-secondary">{sourceLabel(t, skill.source)}</dd>
            <dt className="text-text-tertiary">{t("settings.skills.center.version")}</dt><dd className="text-text-secondary">{skill.version}</dd>
            <dt className="text-text-tertiary">{t("settings.skills.center.category")}</dt><dd className="text-text-secondary">{categoryLabel(t, skill.category)}</dd>
            <dt className="text-text-tertiary">{t("settings.skills.center.type")}</dt><dd className="text-text-secondary">{originLabel(t, skill.origin)}</dd>
            {skill.license ? <><dt className="text-text-tertiary">{t("settings.skills.center.license")}</dt><dd className="break-words text-text-secondary">{skill.license}</dd></> : null}
            <dt className="text-text-tertiary">{t("settings.skills.center.runtime")}</dt><dd className={runtimeClassName(skill.runtime.status)}>{runtimeLabel(t, skill.runtime.status) || t("settings.skills.center.none")}</dd>
            <dt className="text-text-tertiary">{t("settings.skills.center.status")}</dt><dd>{invocationLabel(t, skill)}</dd>
          </dl>
          {skill.invocation !== "unavailable" && <SkillCommand key={skill.id} id={skill.id} />}
          {skill.runtime.requirements.length ? <p className="mt-3 px-2 text-[11px] leading-5 text-text-tertiary">{t("settings.skills.center.requirements")} {skill.runtime.requirements.join(", ")}</p> : null}
          {skill.runtime.missing?.length ? <p className="mt-2 px-2 text-[11px] leading-5 text-danger-text">{t("settings.skills.center.missing")} {skill.runtime.missing.join(", ")}</p> : null}
          {skill.runtime.error ? <p className="mt-2 px-2 text-[11px] leading-5 text-danger-text">{skill.runtime.error}</p> : null}

          <div className="mt-5 border-t border-border pt-4">
            <p className="px-2 text-[11px] font-semibold uppercase tracking-[0.1em] text-text-tertiary">{t("settings.skills.center.files")}</p>
            <div className="mt-2 space-y-0.5">
              {rootFiles.map((file) => <FileTreeRow key={file.path} file={file} selected={selectedFile === file.path} onClick={() => { setEditing(false); setSelectedFile(file.path); }} />)}
              {folderEntries.map(({ folder, files }) => (
                <div key={folder}>
                  <Button type="button" size="xs" variant="ghost" onClick={() => toggleFolder(folder)} className="w-full !justify-start gap-1.5 text-left">
                    {expandedFolders.has(folder) ? <FolderOpen size={14} className="shrink-0 text-text-tertiary" /> : <Folder size={14} className="shrink-0 text-text-tertiary" />}
                    <span className="min-w-0 flex-1 truncate">{folder}</span>
                    <ChevronRight size={13} className={`ml-auto shrink-0 transition-transform ${expandedFolders.has(folder) ? "rotate-90" : ""}`} />
                  </Button>
                  {expandedFolders.has(folder) ? (
                    <div className="ml-3 border-l border-border pl-2">
                      {files.map((file) => <FileTreeRow key={file.path} file={file} label={file.path.slice(folder.length + 1)} selected={selectedFile === file.path} onClick={() => { setEditing(false); setSelectedFile(file.path); }} />)}
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        </aside>

        <main className="flex min-h-0 min-w-0 flex-col">
          {editing ? (
            <>
              <div className="flex h-14 shrink-0 items-center border-b border-border px-6"><h3 className="text-lg font-semibold text-text-primary">{t("settings.skills.center.editInfo")}</h3></div>
              <div className="stable-scrollbar min-h-0 flex-1 overflow-y-auto">
                <div className="mx-auto w-full max-w-[760px] space-y-4 px-6 py-6">
                  <Field label={t("settings.skills.center.name")}><TextInput ariaLabel={t("settings.skills.center.name")} value={draft.name} onChange={(name) => setDraft((current) => ({ ...current, name }))} /></Field>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <Field label={t("settings.skills.center.version")}><TextInput ariaLabel={t("settings.skills.center.version")} value={draft.version} onChange={(version) => setDraft((current) => ({ ...current, version }))} /></Field>
                    <Field label={t("settings.skills.center.category")}><TextInput ariaLabel={t("settings.skills.center.category")} value={draft.category} onChange={(category) => setDraft((current) => ({ ...current, category }))} /></Field>
                  </div>
                  <Field label={t("settings.skills.center.source")}><TextInput ariaLabel={t("settings.skills.center.source")} value={draft.source} onChange={(source) => setDraft((current) => ({ ...current, source }))} /></Field>
                  <Field label={t("settings.skills.center.description")}>
                    <textarea className="min-h-28 w-full resize-y rounded-[10px] border border-border bg-surface px-3 py-2 text-sm text-text-primary outline-none focus:border-border-strong" value={draft.description} onChange={(event) => setDraft((current) => ({ ...current, description: event.target.value }))} />
                  </Field>
                  <label className="flex items-center gap-2 text-sm text-text-secondary">
                    <input type="checkbox" checked={draft.featured} onChange={(event) => setDraft((current) => ({ ...current, featured: event.target.checked }))} />
                    {t("settings.skills.center.showFeatured")}
                  </label>
                  <div className="flex justify-end gap-2 border-t border-border pt-4">
                    <Button size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={saving}>{t("settings.skills.center.cancel")}</Button>
                    <Button size="sm" variant="secondary" onClick={() => void handleSave()} disabled={saving || !draft.name.trim() || !draft.category.trim()}>
                      {saving ? <LoaderCircle size={14} className="animate-spin" /> : <Check size={14} />}{saving ? t("settings.skills.center.saving") : t("settings.skills.center.save")}
                    </Button>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="flex h-14 shrink-0 items-center border-b border-border px-6">
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-lg font-semibold text-text-primary">{selectedDescriptor?.path || t("settings.skills.center.files")}</h3>
                  {selectedDescriptor ? <p className="mt-0.5 text-[11px] text-text-tertiary">{selectedDescriptor.kind} · {formatBytes(selectedDescriptor.size)}</p> : null}
                </div>
              </div>
              <div className="stable-scrollbar min-h-0 flex-1 overflow-y-auto">
                <div className="mx-auto w-full max-w-[760px] px-6 py-6">
                  {!selectedDescriptor ? (
                    <Result size="sm" title={t("settings.skills.center.noFiles")} description={t("settings.skills.center.noFilesHint")} />
                  ) : selectedDescriptor.declaredOnly ? (
                    <Result size="sm" title={t("settings.skills.center.notBundled")} description={t("settings.skills.center.notBundledHint")} />
                  ) : !selectedDescriptor.previewable ? (
                    <Result size="sm" title={t("settings.skills.center.unsupported")} description={t("settings.skills.center.unsupportedHint",{name:selectedDescriptor.name})} />
                  ) : fileLoading ? (
                    <div className="flex min-h-40 items-center justify-center"><LoaderCircle className="animate-spin text-text-tertiary" size={22} /></div>
                  ) : fileError ? (
                    <Result variant="danger" size="sm" title={t("settings.skills.center.fileFailed")} description={fileError} />
                  ) : selectedDescriptor.extension === ".md" && (markdownDocument.body || markdownDocument.metadata.length > 0) ? (
                    <>
                      {fileTruncated ? <p className="mb-4 rounded-[8px] bg-surface-secondary px-3 py-2 text-xs text-text-secondary">{t("settings.skills.center.truncated")}</p> : null}
                      {markdownDocument.metadata.length > 0 ? (
                        <dl className="mb-6 space-y-2 border-b border-border pb-5 text-sm">
                          {markdownDocument.metadata.map(([key, value]) => (
                            <div key={key} className="grid min-w-0 grid-cols-[112px_minmax(0,1fr)] gap-x-4">
                              <dt className="min-w-0 break-words text-xs leading-6 text-text-tertiary">{formatMetadataLabel(key, t)}</dt>
                              <dd className="min-w-0 whitespace-pre-wrap break-words leading-6 text-text-secondary">{formatLocalizedMetadataValue(key, value, t)}</dd>
                            </div>
                          ))}
                        </dl>
                      ) : null}
                      {markdownDocument.body ? <MarkdownText features="basic" className="[&_h1]:mt-7 [&_h1:first-child]:mt-0 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:leading-8 [&_h1]:tracking-normal [&_h2]:mt-6 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:tracking-normal [&_h3]:mt-5 [&_h3]:text-base [&_h3]:font-semibold [&_h3]:tracking-normal">{markdownDocument.body}</MarkdownText> : null}
                    </>
                  ) : fileContent ? (
                    <>
                      {fileTruncated ? <p className="mb-4 rounded-[8px] bg-surface-secondary px-3 py-2 text-xs text-text-secondary">{t("settings.skills.center.truncated")}</p> : null}
                      <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-6 text-text-primary">{fileContent}</pre>
                    </>
                  ) : (
                    <Result size="sm" title={t("settings.skills.center.noPreview")} description={t("settings.skills.center.noPreviewHint")} />
                  )}
                </div>
              </div>
            </>
          )}
        </main>
      </div>
    </ModalShell>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block space-y-2"><span className="text-xs font-medium text-text-secondary">{label}</span>{children}</label>;
}

function FileTreeRow({ file, label, selected, onClick }: { file: SkillFileDescriptor; label?: string; selected: boolean; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <Button type="button" size="xs" variant={selected ? "secondary" : "ghost"} onClick={onClick} className="w-full !justify-start text-left">
      <File size={14} className="shrink-0 text-text-tertiary" />
      <span className="min-w-0 flex-1 truncate">{label || file.name}</span>
      {file.declaredOnly ? <span className="text-[10px] text-text-tertiary">{t("settings.skills.center.declared")}</span> : null}
    </Button>
  );
}
