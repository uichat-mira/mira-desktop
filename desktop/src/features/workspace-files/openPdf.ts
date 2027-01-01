import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

export function openPdf(data: ArrayBuffer) {
  const base = new URL(import.meta.env.DEV ? "/node_modules/pdfjs-dist/" : "./pdfjs/", document.baseURI).href;
  return getDocument({
    data, cMapUrl: base + "cmaps/", cMapPacked: true,
    standardFontDataUrl: base + "standard_fonts/", wasmUrl: base + "wasm/",
    iccUrl: base + "iccs/",
  });
}
