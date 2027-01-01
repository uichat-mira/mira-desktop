import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { WorkspaceFilePreview } from "@ui-chat-mira/core";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import "./document-preview.css";

type DocumentPreview = Extract<WorkspaceFilePreview, { kind: "document" }>;
const key = "app.workbench.files.";

export function WorkspaceDocumentPreview({ preview }: { preview: DocumentPreview }) {
  const { t } = useTranslation();
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(1);

  useEffect(() => {
    const container = document.createElement("div");
    container.className = "h-full min-w-0";
    host.current!.replaceChildren(container);
    let disposed = false;
    let destroy: (() => void) | undefined;
    setStatus("loading");
    setPdf(undefined);
    setPage(1);
    async function load() {
      const binary = atob(preview.base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const data = bytes.buffer;
      switch (preview.format) {
        case "docx": {
          const { renderWord } = await import("./renderWord");
          if (!disposed) await renderWord(container, data);
          break;
        }
        case "xlsx": {
          const { XlsxViewer } = await import("@silurus/ooxml/xlsx");
          if (disposed) return;
          const viewer = new XlsxViewer(container);
          destroy = () => viewer.destroy();
          await viewer.load(data);
          break;
        }
        case "pptx": {
          const { PptxScrollViewer } = await import("@silurus/ooxml/pptx");
          if (disposed) return;
          const viewer = new PptxScrollViewer(container);
          destroy = () => viewer.destroy();
          await viewer.load(data);
          break;
        }
        case "pdf": {
          const { openPdf } = await import("./openPdf");
          if (disposed) return;
          const task = openPdf(data);
          destroy = () => { void task.destroy(); };
          const doc = await task.promise;
          if (!disposed) setPdf(doc);
          break;
        }
      }
    }
    void load().then(() => {
      if (!disposed) setStatus("ready");
    }).catch(() => {
      if (!disposed) setStatus("failed");
    });
    return () => {
      disposed = true;
      destroy?.();
      container.remove();
    };
  }, [preview]);

  useEffect(() => {
    if (!pdf) return;
    const root = host.current!;
    let cancelled = false;
    let task: ReturnType<Awaited<ReturnType<PDFDocumentProxy["getPage"]>>["render"]> | undefined;
    let generation = 0;
    root.replaceChildren();
    root.scrollTop = 0;
    async function draw(width: number, id: number) {
      const current = await pdf!.getPage(page);
      if (id !== generation || cancelled) return;
      const natural = current.getViewport({ scale: 1 });
      const scale = Math.min(width * devicePixelRatio / natural.width, 4096 / Math.max(natural.width, natural.height));
      const viewport = current.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      canvas.style.width = "100%";
      task = current.render({ canvas, viewport });
      await task.promise;
      if (!cancelled && id === generation) root.replaceChildren(canvas);
    }
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (!width) return;
      const id = ++generation;
      task?.cancel();
      void draw(width, id).catch(() => {
        if (!cancelled && generation === id) setStatus("failed");
      });
    });
    observer.observe(root);
    return () => { cancelled = true; observer.disconnect(); task?.cancel(); };
  }, [pdf, page]);

  return <div className="relative flex min-h-0 flex-1 flex-col" data-document-preview={preview.format}>
    <div ref={host} className="min-h-0 flex-1 overflow-auto" />
    {status !== "ready" && <div role="status" className="absolute inset-0 grid place-items-center bg-surface-primary text-sm text-text-secondary">
      {t(key + (status === "failed" ? "previewFailed" : "loading"))}
    </div>}
    {pdf && pdf.numPages > 1 && <div className="flex shrink-0 items-center justify-center gap-3 border-t border-border py-1 text-xs">
      <button type="button" className="p-1 disabled:opacity-30" aria-label={t(key+"previousPage")} disabled={page === 1} onClick={() => setPage(page-1)}><ChevronLeft size={16}/></button>
      <span aria-live="polite">{page} / {pdf.numPages}</span>
      <button type="button" className="p-1 disabled:opacity-30" aria-label={t(key+"nextPage")} disabled={page === pdf.numPages} onClick={() => setPage(page+1)}><ChevronRight size={16}/></button>
    </div>}
  </div>;
}
