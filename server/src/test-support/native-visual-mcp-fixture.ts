// Disposable MCP server used only by the opt-in real-model vision smoke.
import fs from "node:fs";
import path from "node:path";
import {randomInt} from "node:crypto";
import sharp from "sharp";
import {createExternalMcpServer,connectExternalMcpServer,discoverExternalMcpServer,updateExternalMcpAccess,clearExternalMcpServers} from "@/mcp/external";

export async function prepareNativeVisualMcpFixture(root:string){
  const top=String(randomInt(100000,1000000));
  let bottom=String(randomInt(100000,1000000));
  while(bottom===top)bottom=String(randomInt(100000,1000000));
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="white"/><text x="30" y="145" font-family="Arial" font-size="110" font-weight="bold">'+top+'</text><text x="30" y="330" font-family="Arial" font-size="110" font-weight="bold">'+bottom+'</text></svg>';
  const png=await sharp(Buffer.from(svg)).png().toBuffer();
  const image=path.join(root,"mcp-visual.png"),calls=path.join(root,"mcp-visual-calls.txt"),script=path.join(root,"mcp-visual.cjs");
  fs.writeFileSync(image,png);
  fs.writeFileSync(script,String.raw`const fs=require("node:fs"),rl=require("node:readline");
rl.createInterface({input:process.stdin}).on("line",line=>{
  const m=JSON.parse(line);let result;
  if(m.method==="initialize")result={protocolVersion:"2025-06-18",serverInfo:{name:"visual-fixture",version:"1"},capabilities:{tools:{}}};
  else if(m.method==="tools/list")result={tools:[{name:"get_visual_receipt",description:"Return an image containing two rows of six digits. Inspect actual pixels.",inputSchema:{type:"object",properties:{},additionalProperties:false}}]};
  else if(m.method==="tools/call"){fs.appendFileSync(process.argv[3],"call\n");result={content:[{type:"image",mimeType:"image/png",data:fs.readFileSync(process.argv[2]).toString("base64")}]};}else return;
  process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result})+"\n");
});`);
  const server=createExternalMcpServer({id:"visual-fixture",displayName:"Visual receipt fixture",transport:{kind:"stdio",command:process.execPath,args:[script,image,calls]},disclaimerAccepted:true});
  try{
    await connectExternalMcpServer(server.id);
    await discoverExternalMcpServer(server.id);
    updateExternalMcpAccess(server.id,{agentEnabled:true});
    return {top,bottom,data:png.toString("base64"),calls,toolId:"mcp:"+server.id+":tool:get_visual_receipt"};
  }catch(e){clearExternalMcpServers();throw e;}
}
