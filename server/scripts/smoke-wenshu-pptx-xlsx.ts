/** Disposable domain smoke; exercises actual managed scripts through existing Harness. */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import AdmZip from "adm-zip";
import { executeHarnessInvocation } from "../src/harness/invocations";
import { reconcileWenshuOfficeHarnessCapabilities } from "../src/harness/wenshu-office-capability";
import { createHarnessEnvironmentSnapshot } from "../src/harness/environment";
import { createInvocationInputHash } from "../src/agent/approval-fingerprint";
import { createTimestampedTestArtifactPath } from "../src/test-support/artifacts";
import { getWenshuCapabilityPackStatus } from "../src/microapps/office-suite/capability-pack";
async function main(){
  const pack=await getWenshuCapabilityPackStatus();
  assert.ok(pack.installed);
  const workspace=createTimestampedTestArtifactPath("workspace","wenshu-pptx-xlsx");
  fs.mkdirSync(workspace,{recursive:true});
  process.env.MIRA_SKILLS_ROOT=path.resolve("src/skills");
  reconcileWenshuOfficeHarnessCapabilities();
  const environment=createHarnessEnvironmentSnapshot({workspace:{rootPath:workspace,source:"managed"}});
  const evidence:unknown[]=[];
  async function call(toolId:string,args:Record<string,unknown>,approved=true){
    const result=await executeHarnessInvocation({toolId,args,environment,
      approvedInvocations:approved?[{toolId,inputHash:createInvocationInputHash(args)}]:[]});
    evidence.push({toolId,operation:args.operation,status:result.status,result:result.result,error:result.error});
    return result;
  }
  const completed=async(id:string,args:Record<string,unknown>)=>{
    const r=await call(id,args);
    assert.equal(r.status,"completed",JSON.stringify(r.error??r.result));
    return r;
  };
  const hash=(p:string)=>createHash("sha256").update(fs.readFileSync(path.join(workspace,p))).digest("hex");
  const deck=JSON.parse(fs.readFileSync("src/skills/pptx/references/minimal-deck.json","utf8"));
  deck.entry.title="C native verification";
  deck.pageFiles["pages/01.page"].elements[1].content.text="Editable native PPTD ALPHA-0912";
  const pa={operation:"create",outputPath:"deck.pptx",spec:deck};
  assert.equal((await call("office_presentation",pa,false)).status,"awaiting_approval");
  assert.ok(!fs.existsSync(path.join(workspace,"deck.pptx")));
  const valid=await completed("office_presentation",{operation:"validate",spec:deck});
  assert.match(JSON.stringify(valid.result),/"errors":0/);
  await completed("office_presentation",pa);
  const ppt=new AdmZip(path.join(workspace,"deck.pptx"));
  assert.match(ppt.readAsText("ppt/slides/slide1.xml"),/Editable native PPTD ALPHA-0912/);
  await completed("office_presentation",{operation:"inspect",inputPath:"deck.pptx"});
  const invalid=structuredClone(deck);
  invalid.entry.pages=["../escape.page"];
  assert.equal((await call("office_presentation",{operation:"create",outputPath:"invalid.pptx",spec:invalid})).status,"failed");
  assert.ok(!fs.existsSync(path.join(workspace,"invalid.pptx")));
  const batch=await completed("office_presentation",{operation:"create_batch",presentations:[{outputPath:"a.pptx",spec:deck},{outputPath:"b.pptx",spec:deck}]});
  assert.equal(batch.artifacts.length,2);
  const ns="http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const sheet=(value:number,formula="SUM(B2:B3)")=>'<worksheet xmlns="'+ns+'"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Revenue ALPHA-0912</t></is></c></row><row r="2"><c r="B2"><v>'+value+'</v></c></row><row r="3"><c r="B3"><v>20</v></c></row><row r="4"><c r="B4"><f>'+formula+'</f><v/></c></row></sheetData></worksheet>';
  const xa={operation:"create",outputPath:"source.xlsx",parts:{"xl/worksheets/sheet1.xml":sheet(10)}};
  assert.equal((await call("office_spreadsheet",xa,false)).status,"awaiting_approval");
  assert.ok(!fs.existsSync(path.join(workspace,"source.xlsx")));
  await completed("office_spreadsheet",{operation:"template"});
  await completed("office_spreadsheet",xa);
  const fixture=new AdmZip(path.join(workspace,"source.xlsx"));
  fixture.addFile("customXml/opaque.bin",Buffer.from([0,19,255,43,7]));
  const types=fixture.readAsText("[Content_Types].xml").replace("</Types>",'<Default Extension="bin" ContentType="application/octet-stream"/></Types>');
  fixture.updateFile("[Content_Types].xml",Buffer.from(types));
  fixture.writeZip(path.join(workspace,"source.xlsx"));
  const before=hash("source.xlsx");
  const original=new AdmZip(path.join(workspace,"source.xlsx"));
  assert.match(original.readAsText("xl/worksheets/sheet1.xml"),/<f>SUM\(B2:B3\)<\/f>/);
  await completed("office_spreadsheet",{operation:"inspect",inputPath:"source.xlsx"});
  const read=await completed("office_spreadsheet",{operation:"read_part",inputPath:"source.xlsx",part:"xl/worksheets/sheet1.xml"});
  assert.match(JSON.stringify(read.result),/ALPHA-0912/);
  await completed("office_spreadsheet",{operation:"modify",inputPath:"source.xlsx",outputPath:"edited.xlsx",parts:{"xl/worksheets/sheet1.xml":sheet(15)}});
  assert.equal(hash("source.xlsx"),before);
  const modified=new AdmZip(path.join(workspace,"edited.xlsx"));
  for(const entry of original.getEntries())if(entry.entryName!=="xl/worksheets/sheet1.xml")
    assert.deepEqual(modified.readFile(entry.entryName),entry.getData(),entry.entryName);
  assert.match(modified.readAsText("xl/worksheets/sheet1.xml"),/<v>15<\/v>/);
  assert.match(modified.readAsText("xl/worksheets/sheet1.xml"),/<f>SUM\(B2:B3\)<\/f>/);
  const verified=await completed("office_spreadsheet",{operation:"verify",inputPath:"edited.xlsx"});
  assert.match(JSON.stringify(verified.result),/"error_count":0/);
  for(const [name,parts] of Object.entries({
    "bad.xlsx":{"xl/worksheets/sheet1.xml":sheet(15,"MissingSheet!A1")},
    "escape.xlsx":{"../outside.xml":"<root/>"},
    "malformed.xlsx":{"xl/worksheets/sheet1.xml":"<broken>"},
    "invalid-root.xlsx":{"xl/worksheets/sheet1.xml":"<other/>"},
  })){
    assert.equal((await call("office_spreadsheet",{operation:"modify",inputPath:"source.xlsx",outputPath:name,parts})).status,"failed");
    assert.ok(!fs.existsSync(path.join(workspace,name)));
  }
  const same=await call("office_spreadsheet",{operation:"modify",inputPath:"source.xlsx",outputPath:"source.xlsx",parts:{"xl/worksheets/sheet1.xml":sheet(99)}});
  assert.equal(same.status,"failed");assert.equal(hash("source.xlsx"),before);
  const recalc=await call("office_spreadsheet",{operation:"recalc",inputPath:"edited.xlsx",outputPath:"recalc.xlsx"});
  if(recalc.status!=="completed") assert.ok(!fs.existsSync(path.join(workspace,"recalc.xlsx")));
  fs.writeFileSync(path.join(workspace,"evidence.json"),JSON.stringify(evidence,null,2));
  console.log(JSON.stringify({pass:true,workspace,pack:pack.version,operations:evidence.length,recalc:recalc.status,recalcError:recalc.error?.message}));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
