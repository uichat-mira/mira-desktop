import sharp from "sharp";
import type { ImageContent, TextContent } from "pi-ai-durable";
import { MAX_CHAT_ATTACHMENT_BYTES } from "@/services/attachment-storage.service";

export type NativeResultContent = (TextContent | ImageContent)[];
// Use the existing chat attachment byte ceiling for an entire native
// image result, not each untrusted MCP block. Bound decode work too.
export const MAX_NATIVE_RESULT_IMAGES = 4;
export const MAX_NATIVE_RESULT_IMAGE_BYTES = MAX_CHAT_ATTACHMENT_BYTES;
const MAX_PIXELS = 25_000_000;
const MIME_FORMAT = new Map([["image/png","png"],["image/jpeg","jpeg"],["image/webp","webp"],["image/gif","gif"]]);
export async function validateNativeImages(
  blocks: readonly Pick<ImageContent,"data"|"mimeType">[],
  signal?: AbortSignal,
): Promise<ImageContent[]> {
  if(blocks.length>MAX_NATIVE_RESULT_IMAGES)throw Error("Image count exceeds native result limit.");
  let bytes=0;
  const images:ImageContent[]=[];
  for(const block of blocks){
    signal?.throwIfAborted();
    if(!MIME_FORMAT.has(block.mimeType)||typeof block.data!=="string"||
      !block.data||block.data.length>Math.ceil(MAX_NATIVE_RESULT_IMAGE_BYTES/3)*4||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(block.data))throw Error("Invalid or oversized native image.");
    const data=Buffer.from(block.data,"base64");
    bytes+=data.length;
    if(!data.length||bytes>MAX_NATIVE_RESULT_IMAGE_BYTES||data.toString("base64")!==block.data)
      throw Error("Invalid or oversized native image encoding.");
    let meta:Awaited<ReturnType<ReturnType<typeof sharp>["metadata"]>>;
    try{meta=await sharp(data,{limitInputPixels:MAX_PIXELS}).metadata();}
    catch{throw Error("Invalid native image data.");}
    if(meta.format!==MIME_FORMAT.get(block.mimeType)||!meta.width||!meta.height||
      meta.width*meta.height*Math.max(1,meta.pages??1)>MAX_PIXELS)throw Error("Native image MIME or dimensions are invalid.");
    signal?.throwIfAborted();
    images.push({type:"image",mimeType:block.mimeType,data:block.data});
  }
  return images;
}

/** Only Pi's native result contains the actual pixels. Application evidence
 * and activity remain text/metadata, never a duplicate binary store. */
export async function projectNativeResult(
  text:string, images:readonly Pick<ImageContent,"data"|"mimeType">[],
  vision:boolean, signal?:AbortSignal,
):Promise<{output:NativeResultContent;imageError:boolean}>{
  if(!images.length)return {output:[{type:"text",text}],imageError:false};
  if(signal?.aborted)return {output:[{type:"text",text:"Image result withheld: run cancelled."}],imageError:true};
  if(!vision)return {output:[{type:"text",text:text+"\nImage result unavailable: the configured model does not support image input. Pixels were not inspected."}],imageError:true};
  try{
    const validated=await validateNativeImages(images,signal);
    return {output:[{type:"text",text},...validated],imageError:false};
  }catch{
    return {output:[{type:"text",text:text+"\nImage result withheld: invalid, oversized, or cancelled image content. Pixels were not inspected."}],imageError:true};
  }
}
