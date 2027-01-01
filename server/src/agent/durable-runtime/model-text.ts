import type { AssistantMessage } from "pi-ai-durable";
import { redactSensitiveValue } from "@/tools/core/redaction";

export function sanitizeModelText(joined:string,committed:boolean){
  // A trailing fragment can become a credential prefix in the next native
  // revision. Hold the unfinished lexical fragment BEFORE sanitizing. The
  // committed Entry will release ordinary trailing prose. Never rely on
  // retroactive redaction of text already sent to a client.
  let end = joined.length;
  if (!committed) {
    while (end > 0) {
      const code = joined.charCodeAt(end - 1);
      if (code < 0x21 || code > 0x7e) break;
      end--;
    }
  }
  const publishable = joined.slice(0, end);
  const text=String(redactSensitiveValue(publishable
    .replace(/(["']?(?:api[-_]?key|authorization|password|secret|access[-_]?token|refresh[-_]?token)["']?\s*:\s*)["'][^"']*(?:["']|$)/giu,"$1[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/giu,"Bearer [REDACTED]")
    .replace(/\b(?:sk-(?:proj-)?[A-Za-z0-9_-]+|gh[pousr]_[A-Za-z0-9_]+)\b/gu,"[REDACTED]")));
  return {text,publishable};
}

// Read only the provider's displayable text. Never serialize a signature or tool payload.
export function modelThinking(message:Pick<AssistantMessage,"content">,committed:boolean){
  const chunks:string[]=[];
  let pending="";
  let inside=false;
  for(const part of message.content){
    if(part.type==="thinking"){
      if(!part.redacted && part.thinking)chunks.push(part.thinking);
      continue;
    }
    if(part.type!=="text")continue;
    pending+=part.text;
    while(pending){
      const tag=inside?/<\/think\s*>/i.exec(pending):/<think\b[^>]*>/i.exec(pending);
      if(!tag){
        const last=pending.lastIndexOf("<");
        const suffix=last<0?"":pending.slice(last).toLowerCase();
        const hold=last>=0 && (inside
          ? "</think".startsWith(suffix)||/^<\/think\s*$/.test(suffix)
          : "<think".startsWith(suffix)||/^<think\b[^>]*$/.test(suffix));
        if(inside)chunks.push(hold?pending.slice(0,last):pending);
        pending=hold?suffix:"";
        break;
      }
      if(inside)chunks.push(pending.slice(0,tag.index));
      pending=pending.slice(tag.index+tag[0].length);
      inside=!inside;
    }
  }
  return sanitizeModelText(chunks.join(""),committed).text;
}
