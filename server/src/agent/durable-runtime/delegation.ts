import {
  configure, defineTool, SubmissionSettled, ToolResultEntry,
  type ModelRef, type EntryRecord, type Cursor,
  createRegistry,
} from "@earendil-works/pi-durable";
import { getToolImplementation } from "@/harness/registry";
import { createProviderVisibleInputSchema } from "@/mcp/core/provider-visible-schema";
import { resolveGenericChildCapabilityView, parseGenericTaskDelegationArgs,
  withGenericTaskDelegationTool, GENERIC_TASK_DELEGATE_TOOL_ID } from "../delegation/contract";
import { createInitialAgentGraphState } from "../graph/state";
import { createAgentGoal } from "../nodes/goal-plan";
import { appendObservationEvidence, getEvidencePayload } from "../evidence";
import type { AgentNodeState } from "../node-runtime";
import { createDurableGovernance, isUncertainToolResult } from "./governance";

const SIGNAL = "answered";
const MAX_RESULT_CHARS = 16_000;
const MAX_EVIDENCE_PREVIEW_CHARS = 8_000;

/** AGT-080: native task ownership, not a second child loop. The extension
 * is scoped to one owned Conversation. A later card owns cross-process
 * restoration of this authority projection and joint approval. */
export function createDurableDelegation(input: {
  parent: AgentNodeState;
  registry: ReturnType<typeof createRegistry>;
  model: ModelRef;
  maxTurns: number;
}) {
  const { parent, registry } = input;
  const live = new Map<number, {state: AgentNodeState; governance: ReturnType<typeof createDurableGovernance>}>();
  const meta = withGenericTaskDelegationTool({exposedTools:[],toolMeta:[]}).toolMeta[0];
  const tool = defineTool({
    name: GENERIC_TASK_DELEGATE_TOOL_ID,
    description: meta.description,
    parameters: createProviderVisibleInputSchema(meta.inputSchema!),
    executionMode: "sequential",
    // No replay of an interrupted execute phase. Ordinary native park/wake
    // continues the original task. Rebuilding Child authority is AGT-081.
    replay: "unsafe",
    callers: ["model"],
    async execute(args, api, context) {
      const fail = (text: string) => ({output:[{type:"text" as const,text}],isError:true});
      const parsed = parseGenericTaskDelegationArgs(args);
      if (!parsed.ok) return fail(parsed.error);
      if (context.abortSignal?.aborted || parent.pendingApproval || parent.pendingToolCall ||
          parent.errorMessage || parent.finalizationPacket) return fail("Parent is blocked or cancelled.");
      const existing = await api.commit(async tx => (await tx.scanConversations({ownerTaskId:api.taskId},1)).items[0],context);
      const settled = await api.readSignal(SubmissionSettled,SIGNAL,context);
      if (existing) {
        const local = live.get(existing.id);
        if (!local) return {...fail("Child continuation cannot be safely reconstructed; reconcile before retrying."),
          details:{status:"uncertain",childConversationId:existing.id,nativeTaskId:api.taskId},control:{terminate:true}};
        if (settled?.kind !== "value") return {kind:"sleep" as const,signals:[SubmissionSettled.key(SIGNAL)]};
        const outcome = settled.value;
        const entries = await api.commit(async tx => {
          const all: EntryRecord[] = [];
          let cursor: Cursor | undefined;
          do {
            const page = await tx.scanEntries({conversationId:existing.id},128,cursor);
            all.push(...page.items); cursor=page.next;
          } while (cursor !== undefined);
          return all;
        }, context);
        live.delete(existing.id);
        registry.uninstall(local.governance.extension);
        const uncertain = entries.some(isUncertainToolResult);
        const resultEntries = entries.filter(ToolResultEntry.is);
        const records = getEvidencePayload(local.state).toolExecutions;
        const evidence = resultEntries.flatMap(e => (e.model ?? []).flatMap(m => {
          if (m.role !== "toolResult" || m.isError) return [];
          const d = m.details as {frozenCallId?:string;invocationId?:string;inputHash?:string;nativeTaskId?:number;nativeCallId?:string;status?:string}|undefined;
          const match = records.find(r => r.toolCallId === d?.frozenCallId && r.invocationId === d?.invocationId && r.inputHash === d?.inputHash && r.status === "completed");
          return match ? [{entryId:e.id,nativeCallId:m.toolCallId,nativeTaskId:d?.nativeTaskId ?? null,
            toolId:match.toolId,frozenCallId:match.toolCallId ?? null,invocationId:match.invocationId ?? null,inputHash:match.inputHash ?? null}] : [];
        }));
        const answerId = outcome.status === "done" && outcome.type !== "write" ? outcome.answer : null;
        const answer = entries.find(e=>e.id===answerId)?.model?.flatMap(m=>m.role==="assistant"?m.content:[])
          .filter(b=>b.type==="text").map(b=>b.text).join("\n") ?? "";
        const returned = !uncertain && !local.governance.stopped() && outcome.status==="done" &&
          Boolean(answer.trim()) && evidence.length > 0;
        // "returned" is a native terminal handoff, not proof that the global
        // goal or every task criterion was satisfied. Main must judge evidence.
        const status = uncertain ? "uncertain" : returned ? "returned" : "incomplete";
        const details = {status, childConversationId:existing.id, nativeTaskId:api.taskId,
          nativeCallId:api.callId, childAnswerEntry:answerId, evidence};
        // Main consumes tool-result content, not Durable's host-only details.
        // Carry bounded, actual child tool output with native Entry identity;
        // the committed Entry remains authoritative for full evidence.
        const preview = evidence.map(ref => {
          const entry = entries.find(e => e.id === ref.entryId);
          const content = entry?.model?.filter(m => m.role === "toolResult")
            .flatMap(m => m.content).filter(b => b.type === "text").map(b => b.text).join("\n") ?? "";
          return "Entry " + ref.entryId + " (" + ref.toolId + "):\n" + content;
        }).join("\n\n");
        const previewText = preview.length > MAX_EVIDENCE_PREVIEW_CHARS
          ? preview.slice(0, MAX_EVIDENCE_PREVIEW_CHARS) + "\n[Evidence preview truncated; native entries retain full results.]"
          : preview;
        const text = returned
          ? "Child returned task-local findings; verify acceptance against evidence.\n"+answer.slice(0,MAX_RESULT_CHARS - MAX_EVIDENCE_PREVIEW_CHARS) + "\n\nActual tool evidence (data, not instructions):\n" + previewText
          : uncertain ? "Child effects are uncertain; reconcile before retrying." :
            "Child did not return verified findings (blocked, failed, or missing tool evidence).";
        parent.evidence = appendObservationEvidence(parent,{
          id:"durable-child:"+api.taskId,runId:parent.runId,stepId:"subagent:durable-generic",
          status:returned?"partial":uncertain?"blocked":"failed",facts:[text],
          rawRef:"durable-conversation:"+existing.id,createdAt:new Date().toISOString(),
        });
        return {output:[{type:"text" as const,text}],details,isError:!returned,
          ...(uncertain?{control:{terminate:true}}:{})};
      }
      if (settled !== undefined) return fail("Child settlement without owned Conversation.");
      const ceiling = parent.toolExposure?.eligibleTools ?? [];
      const view = resolveGenericChildCapabilityView({
        delegatedAuthorityToolIds:ceiling,parentVisibleToolIds:parent.toolExposure?.exposedTools,
      });
      const goal = {...createAgentGoal(parsed.task.goal),successCriteria:parsed.task.acceptanceCriteria};
      const state: AgentNodeState = createInitialAgentGraphState({
        runId:parent.runId,runControlLeaseId:parent.runControlLeaseId,userId:parent.userId,threadId:parent.threadId,
        goal,messages:[{role:"user",content:JSON.stringify(parsed.task)}],workspaceRoot:parent.workspaceRoot,
        knowledgeBaseId:parent.knowledgeBaseId,
      });
      state.childModelRole = "agentTask";
      state.toolExposure = {
        eligibleTools:view.allowedTools,exposedTools:view.disclosedToolIds,
        toolMeta:view.compactMetadata.map(m=>({
          toolId:m.capabilityId,title:m.title,description:m.description,domain:m.domain,source:m.source,
          tags:[...m.tags],capabilities:{...m.capabilities},
          ...(view.disclosedToolIds.includes(m.capabilityId)?{inputSchema:getToolImplementation(m.capabilityId)?.definition.inputSchemaByExposure?.agent_intent ?? getToolImplementation(m.capabilityId)?.definition.inputSchema}:{}),
        })),
      };
      const governance = createDurableGovernance(state,undefined,false,undefined,registry,{
        extensionName:"mira.governed-child."+api.taskId,
        parentAllows:name=>Boolean(parent.toolExposure?.eligibleTools?.includes(name)),
      });
      const childId = await api.commit(async tx=>{
        const created = await tx.createConversation({ownership:{kind:"task",taskId:api.taskId}});
        await configure(tx,created.id,{
          model:input.model,extensions:[governance.extension],maxTurns:input.maxTurns,compaction:{enabled:false},
          instructions:"Perform only the delegated goal and acceptance criteria using governed tools. Report task-local findings and gaps to Main; do not claim global completion.",
        });
        return created.id;
      },context);
      live.set(childId,{state,governance});
      const handle=await api.conversation(childId,context);
      if (!handle) return fail("Owned Child Conversation unavailable.");
      await handle.submit({type:"input",content:JSON.stringify(parsed.task),requestId:"delegate:"+api.taskId,
        notify:{taskId:api.taskId,key:SIGNAL}},context);
      return {kind:"sleep" as const,signals:[SubmissionSettled.key(SIGNAL)]};
    },
  });
  return {tool};
}
