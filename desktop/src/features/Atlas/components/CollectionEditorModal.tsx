import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/Button";
import { TextArea, TextInput } from "@/shared/ui/Input";
import { ModalShell } from "@/shared/ui/Modal";
import {
  createAtlasCollection,
  updateAtlasCollection,
  type AtlasCollection,
} from "@/shared/api/atlas";
import { ApiError } from "@/shared/lib/request";

export default function CollectionEditorModal({
  open,
  collection,
  onClose,
  onSaved,
}: {
  open: boolean;
  collection: AtlasCollection | null;
  onClose: () => void;
  onSaved: (collection: AtlasCollection) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const isSystem = collection?.isSystem ?? false;

  useEffect(() => {
    if (!open) return;
    setName(collection?.name ?? "");
    setDescription(collection?.description ?? "");
    setTags(collection?.tags?.join(", ") ?? "");
    setError("");
    setSaving(false);
  }, [collection, open]);

  const save = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(t("atlas.library.collection.nameRequired"));
      return;
    }
    setSaving(true);
    setError("");
    try {
      const parsedTags = tags
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean);
      const saved = collection
        ? await updateAtlasCollection(collection.id, {
            ...(isSystem ? {} : { name: trimmedName }),
            description: description.trim(),
            tags: parsedTags,
          })
        : await createAtlasCollection({
            name: trimmedName,
            description: description.trim(),
            tags: parsedTags,
          });
      onSaved(saved);
      onClose();
    } catch (saveError) {
      setError(
        saveError instanceof ApiError
          ? `${saveError.code ?? "ERROR"} · ${saveError.message}`
          : saveError instanceof Error
            ? saveError.message
            : t("atlas.library.collection.saveFailed"),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      open={open}
      title={
        collection
          ? t("atlas.library.collection.editTitle")
          : t("atlas.library.collection.createTitle")
      }
      width={560}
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
        {isSystem ? (
          <p className="rounded-ui-control border border-info-border bg-info-soft px-3 py-2 text-xs leading-5 text-info-text">
            {t("atlas.library.collection.systemHint")}
          </p>
        ) : null}
        <TextInput
          label={t("atlas.library.collection.name")}
          value={name}
          onChange={setName}
          disabled={isSystem}
          autoFocus
        />
        <TextArea
          label={t("atlas.library.collection.description")}
          value={description}
          onChange={setDescription}
          rows={3}
        />
        <TextInput
          label={t("atlas.library.collection.tags")}
          value={tags}
          onChange={setTags}
          placeholder={t("atlas.library.collection.tagsPlaceholder")}
        />
        {error ? (
          <p className="text-sm text-danger-text" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </ModalShell>
  );
}
