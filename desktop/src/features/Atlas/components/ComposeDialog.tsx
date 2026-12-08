import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { TextArea, TextInput } from "@/shared/ui/Input";
import { ModalShell } from "@/shared/ui/Modal";
import { Select } from "@/shared/ui/Select";
import {
  importAtlasDocuments,
  type AtlasCollection,
} from "@/shared/api/atlas";

export type ComposeMode = "create" | "paste";

export default function ComposeDialog({
  open,
  mode,
  collections,
  defaultCollectionId,
  modelActive,
  onClose,
  onSaved,
}: {
  open: boolean;
  mode: ComposeMode;
  collections: AtlasCollection[];
  defaultCollectionId: string;
  modelActive: boolean;
  onClose: () => void;
  onSaved: (documentId: string) => void;
}) {
  const { t } = useTranslation();
  const activeCollections = useMemo(
    () => collections.filter((collection) => collection.status === "active"),
    [collections],
  );
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [mediaType, setMediaType] = useState<"text/markdown" | "text/plain">("text/markdown");
  const [collectionId, setCollectionId] = useState(defaultCollectionId);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const wasOpen = useRef(false);
  useEffect(() => {
    const opening = open && !wasOpen.current;
    wasOpen.current = open;
    if (!opening) return;
    setTitle("");
    setContent("");
    setMediaType("text/markdown");
    const availableDefault = activeCollections.some(
      (collection) => collection.id === defaultCollectionId,
    )
      ? defaultCollectionId
      : activeCollections.find((collection) => collection.isSystem)?.id ??
        "";
    setCollectionId(availableDefault);
    setError("");
    setSaving(false);
  }, [activeCollections, defaultCollectionId, open]);

  const save = async () => {
    if (!activeCollections.some(collection => collection.id === collectionId)) {
      setError(t("atlas.library.collection.unavailableTarget"));
      return;
    }
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError(t("atlas.library.compose.titleRequired"));
      return;
    }
    if (mode === "paste" && !content.trim()) {
      setError(t("atlas.library.compose.contentRequired"));
      return;
    }
    setSaving(true);
    setError("");
    try {
      const response = await importAtlasDocuments([
        {
          origin: mode,
          title: trimmedTitle,
          content,
          mediaType,
          ...(collectionId ? { collectionId } : {}),
        },
      ]);
      const result = response.results[0];
      if (!result?.ok || !result.document) {
        setError(
          result?.error
            ? `${result.error.code} · ${result.error.message}`
            : t("atlas.library.compose.saveFailed"),
        );
        return;
      }
      onSaved(result.document.id);
      onClose();
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : t("atlas.library.compose.saveFailed"),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      open={open}
      title={
        mode === "paste"
          ? t("atlas.library.compose.pasteTitle")
          : t("atlas.library.compose.createTitle")
      }
      width={680}
      onClose={onClose}
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            {t("atlas.common.cancel")}
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={saving}>
            {saving ? t("atlas.common.saving") : t("atlas.common.save")}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <TextInput
          label={t("atlas.library.compose.title")}
          value={title}
          onChange={setTitle}
          autoFocus
        />
        <TextArea
          label={t("atlas.library.compose.content")}
          value={content}
          onChange={setContent}
          rows={12}
          placeholder={
            mode === "paste"
              ? t("atlas.library.compose.pastePlaceholder")
              : t("atlas.library.compose.createPlaceholder")
          }
        />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Select
            label={t("atlas.library.compose.mediaType")}
            value={mediaType}
            onChange={(value) => setMediaType(value as "text/markdown" | "text/plain")}
            options={[
              { value: "text/markdown", label: t("atlas.library.media.markdown") },
              { value: "text/plain", label: t("atlas.library.media.plain") },
            ]}
          />
          <Select
            label={t("atlas.library.compose.collection")}
            value={collectionId}
            onChange={setCollectionId}
            options={activeCollections.map((collection) => ({
              value: collection.id,
              label: collection.name,
            }))}
          />
        </div>
        <p className="text-xs leading-5 text-text-tertiary">
          {modelActive
            ? t("atlas.library.compose.indexHint")
            : t("atlas.library.compose.noModelHint")}
        </p>
        {error ? (
          <p className="text-sm text-danger-text" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </ModalShell>
  );
}
