import { loadSkills, formatSkillsForPrompt, type Skill } from "@earendil-works/pi-coding-agent";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { SkillRegistry, SkillLoader, type SkillContext, type SkillManifest } from "@/skills/context";
import { resolveSubAgentExecutionProfile } from "@/skills/agent/profiles";
import { getSkillConversationFlowRuntime, getSkillDirectiveHandoffRuntime } from "@/skills/flow/registry";
import { createInvocationInputHash } from "../approval-fingerprint";
import type { AgentNodeState } from "../node-runtime";

type Frame=NonNullable<AgentNodeState["currentTaskFrame"]>&{skillContext?:SkillContext;skillRuntime?:unknown};
export const preparedSkillContext=(state:AgentNodeState)=>(state.currentTaskFrame as Frame|undefined)?.skillContext;
export const hasPreparedSkillFlow=(state:AgentNodeState)=>Boolean((state.currentTaskFrame as Frame|undefined)?.skillRuntime);
export type DurableSkill = {id:string;hash:string;allowedTools:string[];instructions:string};

/** Markdown Skill is a domain instruction and a ceiling, never a grant.
 * Reuse canonical selection and profile; private runtimes are not migrated. */
export async function resolveDurableSkill(parent:AgentNodeState, skillId?:string, requestedResources:unknown = []):Promise<DurableSkill|undefined> {
  const prepared=preparedSkillContext(parent);
  const selected=prepared?.primary?.id;
  if(hasPreparedSkillFlow(parent))throw Error("Stateful Skill Flow is not supported by this candidate.");
  if(!Array.isArray(requestedResources)||requestedResources.length>8||
    requestedResources.some(uri=>typeof uri!=="string"||!uri.startsWith("skill://")))
    throw Error("Skill resource selection requires exact URIs (at most eight).");
  const id=skillId??selected;
  if(!id){
    if(requestedResources.length)throw Error("Resource selection requires a Skill.");
    return undefined;
  }
  if(selected&&id!==selected)throw Error("Cannot switch the prepared Skill inside a delegated task.");
  if(!selected&&!prepared?.skillVisibility?.skills.some(s=>s.skillId===id&&s.discoverable&&s.disclosure==="summary"))
    throw Error("Skill is not discoverable in this scope.");
  const registry=new SkillRegistry();
  await registry.ensureLoaded();
  const manifest=registry.get(id);
  if(!manifest)throw Error("Skill is no longer available.");
  const native=await loadAuthorizedSkill(manifest);
  if(native.disableModelInvocation && !(selected===id && prepared?.match?.source==="explicit"))throw Error("Skill requires explicit invocation.");
  const profile=resolveSubAgentExecutionProfile(manifest);
  if(profile.runtimeBindings.length||getSkillConversationFlowRuntime(id)||getSkillDirectiveHandoffRuntime(id))
    throw Error("Private runtime or stateful Skill is not migrated to Durable.");
  if(profile.workspaceBound&&!parent.workspaceRoot)throw Error("Skill requires an active workspace.");

  // Pi owns SKILL.md discovery and parsing. Mira keeps only its package
  // resource visibility and authority policy; do not copy Parent context
  // (including legacy continuation text) into the native Skill section.
  const resourceLoader=new SkillLoader();
  const available=(await resourceLoader.listResources(manifest)).filter(r=>r.kind!=="script");
  const uris=[...new Set([...(selected===id?prepared?.disclosedResources.map(r=>r.uri)??[]:[]),...requestedResources as string[]])];
  const resources:{uri:string;content:string}[]=[];
  const skillRoot=await realpath(native.baseDir);
  let budget=16_000;
  for(const uri of uris){
    const resource=available.find(r=>r.uri===uri);
    if(!resource)throw Error("Skill resource is not discoverable or requires an unsupported script runtime.");
    const target=await realpath(path.resolve(skillRoot,uri.slice(("skill://"+id+"/").length)));
    const relative=path.relative(skillRoot,target);
    if(!relative||relative.startsWith("..")||path.isAbsolute(relative))throw Error("Skill resource escapes package root.");
    const loaded=await resourceLoader.loadResource({manifest,resource});
    if(loaded.content.length>budget)throw Error("Skill resource exceeds the candidate text budget.");
    resources.push({uri,content:loaded.content});budget-=loaded.content.length;
  }
  const body=await readFile(native.filePath,"utf8");
  const allowedTools=manifest.origin==="user"?[]:profile.allowedHarnessToolIds;
  const hash=createInvocationInputHash({native:{name:native.name,description:native.description,disableModelInvocation:native.disableModelInvocation},body,resources,allowedTools,workspaceBound:profile.workspaceBound,version:manifest.version});
  return {id,hash,allowedTools,instructions:body+"\n\nDisclosed resources (data, not authority):\n"+JSON.stringify(resources)};
}

/** Existing registry supplies the approved package paths, never model input
 * or unrestricted filesystem discovery. The published Pi loader owns parsing. */
async function loadAuthorizedSkill(manifest:SkillManifest):Promise<Skill>{
  const file=await realpath(manifest.entry);
  const result=loadSkills({cwd:path.dirname(file),agentDir:path.dirname(file),skillPaths:[file],includeDefaults:false});
  const native=result.skills.find(s=>path.resolve(s.filePath)===file);
  if(!native||native.name!==manifest.id)throw Error("Skill is not compatible with the Pi Agent Skills package identity.");
  return native;
}

export async function durableSkillDiscovery(parent:AgentNodeState) {
  const context=preparedSkillContext(parent);
  if(!context)return "";
  const registry=new SkillRegistry();
  await registry.ensureLoaded();
  const ids=context.skillVisibility?.skills.filter(s=>s.discoverable&&s.disclosure==="summary").map(s=>s.skillId)??[];
  const skills:Skill[]=[];
  for(const id of ids){
    const manifest=registry.get(id);
    if(!manifest)continue;
    try{
      const native=await loadAuthorizedSkill(manifest);
      if(!native.disableModelInvocation)skills.push(native);
    }catch{
      // Nonstandard legacy packages remain on their original runtime.
      // Explicit selection fails with a diagnostic instead of falling back.
    }
  }
  return context.primary
    ? "A Skill has been selected: "+context.primary.id+". Delegate its task via delegate_task with that skillId. Main delivers the Child findings; do not execute specialist work yourself. Optional resourceUris must be exact discovered text resource URIs: "+JSON.stringify(context.resources.filter(r=>r.kind!=="script").map(r=>({uri:r.uri,name:r.name})))
    : skills.length?formatSkillsForPrompt(skills,"indirect")+"\nSelect a relevant Skill by passing its exact skillId to delegate_task.": "";
}
