import fs from "node:fs";
import path from "node:path";
import type { ToolImplementation } from "../core/definitions.js";
import { mcpBadRequest } from "../core/errors.js";
import { ensureParentDir, resolveWorkspaceFilePath } from "../workspace.js";
import { resolveOfficeOutputPath } from "./office-output-path.js";
import { executeXmlSpreadsheetRuntime } from "@/microapps/office-suite/skill-runtime.js";
import { withWenshuTempDir } from "@/microapps/office-suite/python-runtime.js";

const required = (value: unknown, label: string) => {
  if (typeof value !== "string" || !value.trim()) throw mcpBadRequest(label + " is required");
  return value.trim();
};
const extension = (value: string) => {
  const ext = path.extname(value).toLowerCase();
  if (![".xlsx", ".xlsm"].includes(ext)) throw mcpBadRequest("Expected .xlsx or .xlsm workbook");
  return ext;
};
const operations = ["template","inspect","read_part","create","modify","verify","recalc"] as const;

export const officeSpreadsheetTool: ToolImplementation = {
  definition: {
    id:"office_spreadsheet",title:"Office Spreadsheet",
    description:"XML-first workbook creation and editing from the bundled MiniMax template or existing OOXML package. Inspect package, read XML parts, replace selected XML parts, verify live formulas, or explicitly recalculate a separate verification copy.",
    domain:"edit",source:"internal",mode:"sync",
    inputSchema:{type:"object",required:["operation"],properties:{
      operation:{type:"string",enum:[...operations]},
      inputPath:{type:"string",description:"Existing workspace-relative workbook."},
      outputPath:{type:"string",description:"Workspace-relative output workbook; must preserve source extension for modify."},
      part:{type:"string",description:"For read_part: exact XML package path. Omit inputPath to read bundled template."},
      parts:{type:"object",description:"For create/modify: map OOXML part paths to complete replacement XML strings. Unlisted parts are preserved byte-for-byte."},
    }},
    tags:["office","excel","xlsx","spreadsheet","xml","formula"],
    capabilities:{sideEffect:"local-write",requiresApproval:true,workspaceBound:true,workspaceBoundary:{argKeys:["inputPath","outputPath"]}},
  },
  execute:async context => {
    const op=required(context.args.operation,"operation");
    if (!operations.includes(op as typeof operations[number])) throw mcpBadRequest("Unsupported workbook operation");
    if (op === "template") return {structuredContent:{operation:op,data:await executeXmlSpreadsheetRuntime({operation:op})}};
    const inputPath=op==="create" || op==="read_part" && context.args.inputPath===undefined ? undefined :required(context.args.inputPath,"inputPath");
    const inputExt=inputPath?extension(inputPath):undefined;
    const input=inputPath?resolveWorkspaceFilePath(inputPath):undefined;
    if(input&&!fs.statSync(input).isFile()) throw mcpBadRequest("Workbook input must be a file");
    if(op==="inspect"||op==="verify"||op==="read_part"){
      const data=await executeXmlSpreadsheetRuntime({operation:op,inputPath:input,...(op==="read_part"?{part:required(context.args.part,"part")}:{})});
      return {structuredContent:{operation:op,inputPath,data}};
    }
    const outputPath=required(context.args.outputPath,"outputPath");
    const outputExt=extension(outputPath);
    if((op==="create"||op==="recalc")&&outputExt!==".xlsx" || op==="modify"&&outputExt!==inputExt || op==="recalc"&&inputExt!==".xlsx")
      throw mcpBadRequest("CREATE/RECALC require XLSX; MODIFY must preserve workbook extension");
    const output=resolveOfficeOutputPath(outputPath);
    if(input&&path.resolve(input)===path.resolve(output)) throw mcpBadRequest("outputPath must not overwrite source workbook");
    const raw=context.args.parts;
    if((op==="create"||op==="modify")&&(!raw||typeof raw!=="object"||Array.isArray(raw)||!Object.keys(raw).length))
      throw mcpBadRequest("parts must be a non-empty OOXML replacement map");
    const operation=op as "create"|"modify"|"recalc";
    const data=await withWenshuTempDir("xlsx-verified",async dir=>{
      const staged=path.join(dir,"verified"+outputExt);
      const result=await executeXmlSpreadsheetRuntime({operation,inputPath:input,outputPath:staged,parts:raw as Record<string,unknown>|undefined});
      if(context.signal.aborted)throw mcpBadRequest("Workbook invocation cancelled before publication");
      resolveOfficeOutputPath(outputPath);
      ensureParentDir(output);
      fs.copyFileSync(staged,output);
      return result;
    });
    context.addArtifact({kind:"table",title:path.basename(outputPath),mimeType:outputExt===".xlsm"?"application/vnd.ms-excel.sheet.macroEnabled.12":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",metadata:{path:outputPath,officeOperation:op,...(inputPath?{sourcePath:inputPath}:{})}});
    return {structuredContent:{operation:op,inputPath,outputPath,data}};
  },
};
