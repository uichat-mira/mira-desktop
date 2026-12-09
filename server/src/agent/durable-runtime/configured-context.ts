import fs from "node:fs/promises";
import path from "node:path";
import { validateNativeImages } from "./native-images";
import type { ImageContent, TextContent, UserMessage, Message, Model } from "pi-ai-durable";
import { projectConfiguredContextWindow, messageText, type ConfiguredContextInput } from "../configured-context-window";
import type { NormalizedChatMessage, NormalizedChatMessagePart } from "@/services/provider-proxy.message-protocol";
import { getNormalizedMessageText } from "@/services/provider-proxy.message-protocol";
import { attachmentStorageService, MAX_CHAT_ATTACHMENT_BYTES } from "@/services/attachment-storage.service";
import { providerAttachmentResolver } from "@/services/provider-proxy.service/attachment-resolver";
import { trimHistoricalAttachmentsForProvider } from "@/services/provider-proxy.service/chat-adapters";

type ContextModel=Model<"openai-completions">;
type ImagePart=Extract<NormalizedChatMessagePart,{type:"image"}>;
const maxBytes=MAX_CHAT_ATTACHMENT_BYTES;
const uuidAttachment=/^\/attachments\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(?:png|jpg|jpeg|webp|gif)$/i;
const dataImage=/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/;
function parseImage(value:string):ImageContent{
  const match=dataImage.exec(value);
  if(!match||match[2].length>Math.ceil(maxBytes/3)*4)throw Error("Invalid or oversized Durable image attachment.");
  const data=Buffer.from(match[2],"base64");
  if(!data.length||data.length>maxBytes||data.toString("base64")!==match[2])throw Error("Invalid Durable image encoding.");
  return {type:"image",mimeType:match[1],data:match[2]};
}
async function resolveImage(part:ImagePart){
  let value=part.image;
  if(!value.startsWith("data:")){
    const match=uuidAttachment.exec(value);
    if(!match||(part.fileId&&part.fileId!==match[1]))throw Error("Durable images require an uploaded attachment or inline image; remote URLs are not fetched.");
    const file=path.join(attachmentStorageService.root,value.slice("/attachments/".length));
    const stat=await fs.lstat(file);
    if(!stat.isFile()||stat.size>maxBytes)throw Error("Invalid or oversized uploaded image.");
    value=await providerAttachmentResolver.resolveImage(value);
  }
  const image=parseImage(value);
  await validateNativeImages([image]).catch(()=>{throw Error("Durable image data does not match its declared MIME type or image limits.");});
  return {...part,image:value,mediaType:image.mimeType};
}

/** Resolve only the current user turn under the existing authenticated local
 * upload contract. The Run gets a byte snapshot; the visible thread keeps its
 * original attachment reference. No remote fetch or path supplied by a model. */
export async function prepareDurableImageMessages(messages:NormalizedChatMessage[],model:ContextModel){
  if(messages.some(m=>m.parts?.some(p=>p.type==="file")))throw Error("Durable document attachments are not supported.");
  const latest=messages.at(-1);
  if(!latest||latest.role!=="user"||!latest.parts?.some(p=>p.type==="image"))return messages;
  if(!model.input.includes("image"))throw Error("Configured Main model does not declare image input support.");
  const parts=await Promise.all(latest.parts.map(p=>p.type==="image"?resolveImage(p):p));
  return [...messages.slice(0,-1),{...latest,parts}];
}

/** The existing chat policy retains only current-turn attachments; historical
 * text is passive context. Pi owns multimodal submission and wire encoding. */
export function projectDurableContext(state:ConfiguredContextInput,model:ContextModel){
  if(state.messages.some(m=>m.parts?.some(p=>p.type==="file")))throw Error("Durable document attachments are not supported.");
  const messages=trimHistoricalAttachmentsForProvider(state.messages);
  const {systemPrompt,latest,history}=projectConfiguredContextWindow({...state,messages},model,true);
  let prompt:UserMessage["content"]=getNormalizedMessageText(latest)||latest.content;
  if(latest.parts?.some(p=>p.type==="image")){
    if(!model.input.includes("image"))throw Error("Configured Main model does not declare image input support.");
    prompt=latest.parts.map((p):TextContent|ImageContent=>{
      if(p.type==="image")return parseImage(p.image);
      if(p.type==="text")return {type:"text",text:p.text};
      throw Error("Unsupported Durable input part.");
    });
  }
  const nativeHistory = history.map((m): Message => {
    if (m.role === "user") return {role:"user",content:messageText(m),timestamp:0};
    if (m.role !== "assistant") throw Error("Unsupported historical role.");
    return {role:"assistant",content:[{type:"text",text:messageText(m)}],api:model.api,provider:model.provider,model:model.id,timestamp:0,stopReason:"stop",usage:{input:0,output:0,cacheRead:0,cacheWrite:0,totalTokens:0,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}}};
  });
  return {systemPrompt,prompt,history:nativeHistory};
}
