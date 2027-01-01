import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import type { Api, Model, ImageContent, TextContent } from "pi-ai-durable";
import { estimateTextAndImageContentTokens } from "pi-ai-durable/utils/estimate";
import { createPiImages } from "@earendil-works/pi-durable/images/pi-images";
import { fitImage } from "@earendil-works/pi-durable/images/fit";
import { imageLimits } from "@earendil-works/pi-durable/tools";
import { MAX_CHAT_ATTACHMENT_BYTES } from "@/services/attachment-storage.service";

export type NativeResultContent = (TextContent | ImageContent)[];
// The app bounds the total incoming tool payload; Pi owns image decoding,
// format recognition, orientation and model-specific fitting.
export const MAX_NATIVE_RESULT_IMAGES = 4;
export const MAX_NATIVE_RESULT_IMAGE_BYTES = MAX_CHAT_ATTACHMENT_BYTES;

let processor: ReturnType<typeof createPiImages> | undefined;
function imageProcessor() {
  // The backend runs from server/ in development and the staged server
  // directory in production. Use the official explicit-module API because
  // the backend is bundled as CommonJS (the Node adapter uses import.meta.url).
  const require = createRequire(path.join(process.cwd(), "package.json"));
  return processor ??= createPiImages(
    readFile(require.resolve("@earendil-works/pi-images/pi-images.wasm"))
      .then(bytes => WebAssembly.compile(Uint8Array.from(bytes))),
  );
}

function imageBytes(block: Pick<ImageContent,"data"|"mimeType">) {
  if (typeof block.mimeType !== "string" || !block.mimeType.startsWith("image/") ||
      typeof block.data !== "string" || !block.data ||
      block.data.length > Math.ceil(MAX_NATIVE_RESULT_IMAGE_BYTES / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(block.data))
    throw Error("Invalid or oversized native image.");
  const bytes = Buffer.from(block.data, "base64");
  if (!bytes.length || bytes.length > MAX_NATIVE_RESULT_IMAGE_BYTES ||
      bytes.toString("base64") !== block.data)
    throw Error("Invalid or oversized native image encoding.");
  return bytes;
}

async function prepareImage(
  block: Pick<ImageContent,"data"|"mimeType">, bytes: Uint8Array, model?: Model<Api>, signal?: AbortSignal,
): Promise<{image:ImageContent;notes:string[]}> {
  signal?.throwIfAborted();
  const fitted = await fitImage(bytes, block.mimeType, imageLimits(model), imageProcessor());
  signal?.throwIfAborted();
  if (fitted.kind === "omitted") throw Error(fitted.note);
  const notes = [...fitted.notes];
  if (block.mimeType !== fitted.image.mimeType && !notes.some(note => note.startsWith("Converted from")))
    notes.push("Image MIME corrected from " + block.mimeType + " to " + fitted.image.mimeType + ".");
  return {image:fitted.image, notes};
}

export async function fitNativeImage(block: Pick<ImageContent,"data"|"mimeType">, model?: Model<Api>, signal?: AbortSignal) {
  return prepareImage(block,imageBytes(block),model,signal);
}

/** Keep explicit image failure semantics in the existing native receipt.
 * The upstream fitImage primitive also serves host attachments, so no second
 * fit-images hook is installed for these already prepared results. */
export async function projectNativeResult(
  text:string, images:readonly Pick<ImageContent,"data"|"mimeType">[],
  vision:boolean, signal?:AbortSignal, model?:Model<Api>, room?:number,
):Promise<{output:NativeResultContent;imageError:boolean}>{
  if(!images.length)return {output:[{type:"text",text}],imageError:false};
  if(signal?.aborted)return {output:[{type:"text",text:"Image result withheld: run cancelled."}],imageError:true};
  if(!vision)return {output:[{type:"text",text:text+"\nImage result unavailable: the configured model does not support image input. Pixels were not inspected."}],imageError:true};
  try{
    if(images.length>MAX_NATIVE_RESULT_IMAGES)throw Error("Image result exceeds the app image count limit.");
    const output:NativeResultContent=[{type:"text",text}];
    let totalBytes=0;
    for(const block of images){
      const bytes=imageBytes(block);
      totalBytes+=bytes.length;
      if(totalBytes>MAX_NATIVE_RESULT_IMAGE_BYTES)throw Error("Image result exceeds the app byte limit.");
      const {image,notes}=await prepareImage(block,bytes,model,signal);
      if(notes.length)output.push({type:"text",text:notes.join(" ")});
      output.push(image);
    }
    // Pi may add correction/scale notes. Charge the actual fitted group, or
    // withhold all pixels together so their positions cannot become ambiguous.
    if (room !== undefined && estimateTextAndImageContentTokens(output) > room) {
      const note = images.length + " image" + (images.length === 1 ? "" : "s") +
        " withheld: insufficient context. Pixels were not inspected. Do not repeat the operation.";
      const receipt = text + "\n" + note;
      return {output:[{type:"text",text:estimateTextAndImageContentTokens(receipt) <= room ? receipt : note}],imageError:true};
    }
    return {output,imageError:false};
  }catch(error){
    return {output:[{type:"text",text:text+"\nImage result withheld: "+(error instanceof Error?error.message:String(error))+" Pixels were not inspected."}],imageError:true};
  }
}
