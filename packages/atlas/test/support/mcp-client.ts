import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

/** Test-only independent process using the production stdio implementation. */
export async function connectAtlasForTest(dbPath: string, withTestProvider = true) {
  const env: Record<string,string> = {};
  for (const key of ['PATH','HOME','USER','TMPDIR','SystemRoot','TEMP','TMP']) {
    if (process.env[key]) env[key] = process.env[key]!;
  }
  const client = new Client({name:'desktop-atlas-test',version:'1.0.0'});
  const server = path.resolve(import.meta.dirname, withTestProvider ? 'mcp-test-server.ts' : '../../src/mcp-bin.ts');
  const transport = new StdioClientTransport({command:process.execPath,args:[server,'--db',dbPath],env,stderr:'pipe'});
  await client.connect(transport);
  return {
    list: () => client.listTools(),
    async call(name:string, args:Record<string,unknown> = {}) {
      const result = await client.callTool({name,arguments:args}) as {isError?:boolean,content:Array<{type:string,text?:string}>};
      return {isError:result.isError === true, payload: JSON.parse(result.content.find(c=>c.type==='text')!.text!)};
    },
    close: () => client.close(),
  };
}
