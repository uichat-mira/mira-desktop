import fetch from "node-fetch";
import { Readable } from "node:stream";
import { SocksProxyAgent } from "socks-proxy-agent";
import { generalSettingsRepository, type GeneralSettingsRecord } from "@/db/repositories/general-settings.repository.js";
import { buildSocks5ProxyUrl } from "./socks5-proxy-config.js";

const getStoredProxySettings = (): GeneralSettingsRecord => {
  try {
    return generalSettingsRepository.get();
  } catch {
    return {
      socks5Host: "",
      socks5Port: 0,
      socks5Username: "",
      socks5Password: "",
    };
  }
};

const toWebResponse = async (response: Awaited<ReturnType<typeof fetch>>) => {
  const arrayBuffer = await response.arrayBuffer();
  return new Response(arrayBuffer, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers as unknown as HeadersInit,
  });
};

export const createProxyAwareFetch = (options?: {streamResponse?: boolean; strictSettings?: boolean}): typeof globalThis.fetch => {
  // Send provider hostnames to the configured proxy without a local DNS lookup.
  const proxyUrl = buildSocks5ProxyUrl(
    options?.strictSettings ? generalSettingsRepository.get() : getStoredProxySettings(),
    "socks5h",
  );
  if (!proxyUrl) {
    return globalThis.fetch.bind(globalThis);
  }

  const agent = new SocksProxyAgent(proxyUrl);

  return (async (input, init) => {
    const response = await fetch(input as Parameters<typeof fetch>[0], {
      ...(init as Parameters<typeof fetch>[1]),
      agent,
    });

    if (options?.streamResponse) {
      // Native Pi AI consumes SSE incrementally. Do not buffer the response
      // until EOF merely to adapt node-fetch's Node stream to a Web Response.
      const body = response.body && ![204,205,304].includes(response.status)
        ? Readable.toWeb(response.body as Readable) as ReadableStream<Uint8Array>
        : null;
      return new Response(body, {
        status: response.status, statusText: response.statusText,
        headers: Object.fromEntries(response.headers.entries()),
      });
    }
    return toWebResponse(response);
  }) as typeof globalThis.fetch;
};


// Pi AI's OpenAI SDK bounds response-header acquisition, not an open
// response body. Bound only outstanding body reads at the transport boundary.
// Use the SDK's 10-minute default unless a native caller supplies a timeout;
// every successful read starts a fresh idle interval, not a Run deadline.
const MODEL_RESPONSE_IDLE_MS = 600_000;
export function withModelBodyIdleTimeout(fetcher:typeof globalThis.fetch, idleMs=MODEL_RESPONSE_IDLE_MS):typeof globalThis.fetch {
  if(!Number.isSafeInteger(idleMs)||idleMs<1)throw Error("Invalid model response timeout.");
  return async(input,init)=>{
    const transport=new AbortController();
    const caller=init?.signal??(input instanceof Request?input.signal:undefined);
    const signal=caller?AbortSignal.any([caller,transport.signal]):transport.signal;
    const response=await fetcher(input,{...init,signal});
    if(!response.body)return response;
    const reader=response.body.getReader();
    let cancelled=false;
    const body=new ReadableStream<Uint8Array>({
      async pull(output){
        let timer:ReturnType<typeof setTimeout>|undefined;
        try{
          const read=await Promise.race([reader.read(),new Promise<never>((_,reject)=>{
            timer=setTimeout(()=>reject(Error("Model response idle timeout after "+idleMs+"ms")),idleMs);
            timer.unref?.();
          })]);
          if(cancelled)return;
          if(read.done)output.close();else output.enqueue(read.value);
        }catch(error){
          if(cancelled)return;
          output.error(error);
          transport.abort(error);
          void reader.cancel(error).catch(()=>{});
        }finally{if(timer)clearTimeout(timer);}
      },
      cancel(reason){
        cancelled=true;
        transport.abort(reason);
        return reader.cancel(reason).catch(()=>{});
      },
    });
    return new Response(body,{status:response.status,statusText:response.statusText,headers:response.headers});
  };
}
