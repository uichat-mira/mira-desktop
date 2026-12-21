import DOMPurify from "dompurify";
import mammoth from "mammoth/mammoth.browser.min.js";

export async function renderWord(host: HTMLElement, arrayBuffer: ArrayBuffer) {
  const { value } = await mammoth.convertToHtml({ arrayBuffer }, {
    externalFileAccess: false,
    includeEmbeddedStyleMap: false,
    styleMap: ["p[style-name='Title'] => h1:fresh"],
  });
  const fragment = DOMPurify.sanitize(value, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ["p","h1","h2","h3","h4","h5","h6","ul","ol","li","strong","em","s","sub","sup","br","table","tr","th","td","tbody","thead","img","blockquote","pre","code","hr"],
    ALLOWED_ATTR: ["src","alt","colspan","rowspan"],
    ALLOWED_URI_REGEXP: /^data:image\/(?:png|jpeg|gif|webp);base64,/i,
  });
  if (!fragment) throw new Error("Word preview sanitization failed");
  for (const img of fragment.querySelectorAll("img")) {
    if (!/^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(img.src)) img.remove();
  }
  host.className = "workspace-word";
  host.replaceChildren(fragment);
}
