import { describe, expect, it } from "vitest";
import path from "node:path";
import { McpClient, StdioTransport } from "@earendil-works/pi-mcp";
describe("Pi stdio session",()=>{
  it("initializes, discovers, invokes and closes a real subprocess",async()=>{
    const transport=new StdioTransport({command:process.execPath,args:[path.resolve("src/test-support/mcp-stdio-fixture.cjs")]});
    const client=new McpClient({name:"test",version:"1",protocolVersion:"2025-06-18",requestTimeoutMs:3000});
    try{
      await client.connect(transport);
      expect(client.protocolVersion).toBe("2025-06-18");
      expect((await client.listTools()).map(t=>t.name)).toEqual(["health_check"]);
      expect(await client.callTool("health_check",{})).toMatchObject({content:[{type:"text",text:"healthy"}]});
    }finally{await client.close();}
    expect(client.connectionState).toBe("closed");
  });
});
