import type { MessageResponse } from "@/services/thread.service";
import {
  isErrorMessage,
  THREAD_ACCESS_ERROR_MESSAGE,
} from "@/utils/index.js";

/** True when a service error should be hidden as a not-found response. */
export const isThreadAccessError = (error: unknown): boolean =>
  isErrorMessage(error, THREAD_ACCESS_ERROR_MESSAGE);


export function remoteMessage(message:MessageResponse){
  return {...message,parts:message.parts.filter(part=>!(part.type==="data"&&part.name==="durable-activity"&&
    (part.value as {kind?:string}|null)?.kind==="model_thinking"))};
}
