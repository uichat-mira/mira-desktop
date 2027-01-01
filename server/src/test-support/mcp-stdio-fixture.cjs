const readline = require("node:readline");
const fs = require("node:fs");
const mode = process.argv[2] || "normal";
const marker = process.argv[3];
const send = (id, result) => process.stdout.write(JSON.stringify({jsonrpc:"2.0",id,result})+"\n");
readline.createInterface({input:process.stdin}).on("line",line=>{
  const m=JSON.parse(line);
  if(m.method==="initialize")send(m.id,{protocolVersion:"2025-06-18",serverInfo:{name:"mira-test",version:"1.0.0"},capabilities:{tools:{}}});
  if(m.method==="tools/list")send(m.id,{tools:[{name:mode==="routes"?"read_local_docs":"health_check",title:mode==="routes"?"Read Local Docs":"Health Check",description:"Read isolated fixture",inputSchema:mode==="routes"?{type:"object",properties:{path:{type:"string"}},required:["path"]}:{type:"object",properties:{},additionalProperties:false}}]});
  if(m.method==="tools/call"){
    if(marker)fs.appendFileSync(marker,"call\n");
    if(mode==="exit"){process.exit(1);return;}
    send(m.id,{content:[{type:"text",text:mode==="routes"?"stdio:"+m.params.name+":"+m.params.arguments.path:"healthy"}]});
  }
});
