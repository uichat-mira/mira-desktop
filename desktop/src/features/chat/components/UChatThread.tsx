import { isToolApprovalThreshold, type ToolApprovalThreshold } from "@ui-chat-mira/core/tool-risk";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useRoleModelConfigs } from "@/app/providers/RoleModelConfigProvider";
import {
  useChatRuntime,
  useChatRuntimeSelector,
  useChatThreadDraftState,
} from "@/features/chat/core/runtime";
import { useUChatComposerState } from "@/features/chat/core/composerPolicy";
import { resolveAttachmentSource } from "@/features/chat/core/protocol";
import { listRoles, type RoleSummary } from "@/shared/api/roles";
import {
  approveAgentRun,
  rejectAgentRun,
  createChatWorkspace,
  updateThread,
  type ChatWorkspace,
} from "@/shared/api/thread";
import { getBuiltinAvatarPack16Options } from "@/shared/avatars";
import { getDesktopRuntime } from "@/shared/platform/desktopRuntime";
import {
  UChatThreadView,
  type UChatThreadSlots,
} from "@/shared/uchat/ui";
import { getThreadRunStatus } from "@/shared/uchat/core";
import type { ChatComposerAction, ChatThreadContextTag } from "@/shared/uchat/core";
import { WorkbenchWindowToggle } from "@/app/workbench/WorkbenchWindowToggle";
import { Modal, SearchSelectModal, message, TextInput, Button } from "@/shared/ui";
import {
  buildThreadContextTags,
  formatRoleReplyingLabel,
  resolveActiveRoleId,
  resolveRoleAvatarSrc,
  upsertRoleSummary,
} from "./roleChatState";
import { isValidWorkspaceRootPath } from "../core/runtimePolicies";
import ThreadContextSummaryModalContent from "./ThreadContextSummaryModalContent";
import {
  synthesizeChatMessageTts,
} from "../adapters/chatMediaOrchestration";
import {
  DesktopChatMessageExtensions,
  DesktopChatMessageExtensionsProvider,
} from "./DesktopChatMessageExtensions";
import {
  AgentSkillComposerEditor,
  AgentSkillComposerSuggestion,
  AgentToolkitComposerSuggestion,
  getExplicitToolkitIds,
  insertExplicitSkill,
  insertExplicitToolkit,
  resolveExplicitSkillsForSubmission,
} from "./AgentSkillComposerSuggestion";

import { setAgentLanguageModelBinding } from "@/shared/api/languageModels";
import { ComposerDictation } from "./ComposerDictation";
import { AgentExecutionComposerContext, AgentExecutionComposerControl } from "./AgentExecutionComposerControl";
import { isAgentExecutionStrength, type AgentExecutionStrength } from "@/shared/api/agentExecution";
import { TrajectoryActivityAction, useTrajectoryNavigation } from "@/features/trajectory/navigation";
import { messageBinding, sameBinding } from "@/features/trajectory/identity";
import { WorkspaceReferenceLink } from "./WorkspaceReferenceLink";

const desktopChatThreadSlots = {
  WorkspaceReferenceLink,
  DurableActivityAction: TrajectoryActivityAction,
  ComposerTools: ({ inputRef, disabled, threadId }) => <>
    <AgentExecutionComposerControl />
    {!disabled && <ComposerDictation key={threadId} inputRef={inputRef} />}
  </>,
  MessageExtensions: DesktopChatMessageExtensions,
  HeaderCorner: WorkbenchWindowToggle,
} satisfies UChatThreadSlots;

export default function UChatThread() {
  const { t } = useTranslation();
  const runtime = useChatRuntime();
  const activeThreadId = useChatRuntimeSelector((state) => state.activeThreadId);
  const activeThread = useChatRuntimeSelector(state => state.threads.find(thread => thread.id === state.activeThreadId) ?? null);
  const composer = useChatRuntimeSelector((state) => state.composer);
  const currentThreadRunStatus = useChatRuntimeSelector((state) => getThreadRunStatus(state, state.activeThreadId));
  const threadStatus = useChatRuntimeSelector((state) => state.threadStatus);
  const capabilities = useChatRuntimeSelector((state) => state.capabilities);
  const messages = activeThread?.messages ?? [];
  const navigation = useTrajectoryNavigation();
  const intent = navigation?.focus;
  const owner = intent && messages.find(item => item.id === intent.assistantMessageId);
  const binding = owner && messageBinding(owner);
  const focus = intent && binding && sameBinding(intent,binding) ? intent : undefined;
  const isRunning = currentThreadRunStatus.type === "running";
  const latestAssistantMessage =
    [...messages].reverse().find((message) => message.role === "assistant") ?? null;
  const latestAssistantAgentMetadata =
    latestAssistantMessage?.metadata?.agent &&
    typeof latestAssistantMessage.metadata.agent === "object" &&
    !Array.isArray(latestAssistantMessage.metadata.agent)
      ? (latestAssistantMessage.metadata.agent as {
          status?: "waiting_approval" | "blocked" | "completed" | "failed";
        })
      : null;
  const { hasDefaultLlm, mainModel, languageProviders = [], loading: modelsLoading, errorMessage: modelError } =
    useRoleModelConfigs();
  const {
    draftRoleId,
    draftAgentEnabled,
    draftAgentExecutionStrength,
    draftToolApprovalThreshold,
    setDraftToolApprovalThreshold,
    setDraftAgentExecutionStrength,
    setDraftRoleId,
    setDraftAgentEnabled,
    setDraftWorkspaceId,
    draftImageEnabled,
    setDraftImageEnabled,
  } = useChatThreadDraftState();
  const [isRolePickerOpen, setRolePickerOpen] = useState(false);
  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false);
  const [workspaceCreateOpen, setWorkspaceCreateOpen] = useState(false);
  const [workspaceName, setWorkspaceName] = useState("");
  const [workspaceNameError, setWorkspaceNameError] = useState("");
  const [workspaceRootPath, setWorkspaceRootPath] = useState("");
  const [workspaceRootPathError, setWorkspaceRootPathError] = useState("");
  const [workspaceTargetThreadId, setWorkspaceTargetThreadId] = useState<string | null>(null);
  const avatarOptions = useMemo(() => getBuiltinAvatarPack16Options(), []);

  const activeThreadWorkspaceId =
    activeThread?.workspaceId ?? null;
  const isThreadAgentEnabled =
    typeof activeThread?.metadata?.agentEnabled === "boolean"
      ? activeThread.metadata.agentEnabled
      : false;
  const isAgentEnabled = activeThreadId ? isThreadAgentEnabled : draftAgentEnabled;
  const persistedStrength = activeThread?.metadata?.agentExecutionStrength;
  const strength = activeThreadId ? (isAgentExecutionStrength(persistedStrength) ? persistedStrength : null) : draftAgentExecutionStrength ?? null;
  const persistedApproval = activeThread?.metadata?.toolApprovalThreshold;
  const approval = activeThreadId ? (isToolApprovalThreshold(persistedApproval) ? persistedApproval : null) : draftToolApprovalThreshold ?? null;
  const savingStrength = useRef(new Set<string | null>());
  const [savingStrengthIds, setSavingStrengthIds] = useState<Set<string | null>>(new Set());
  const strengthSaving = savingStrengthIds.has(activeThreadId);
  const handleStrength = async (value: AgentExecutionStrength | null) => {
    if (savingStrength.current.has(activeThreadId) || isRunning || value === strength) return;
    if (!activeThreadId) { setDraftAgentExecutionStrength(value); return; }
    savingStrength.current.add(activeThreadId); setSavingStrengthIds(new Set(savingStrength.current));
    try {
      await runtime.updateThread(activeThreadId, { metadata: { agentExecutionStrength: value } });
    } catch (error) {
      message.error(error instanceof Error ? error.message : t("settings.agentExecution.saveFailed"));
    } finally { savingStrength.current.delete(activeThreadId); setSavingStrengthIds(new Set(savingStrength.current)); }
  };
  const handleApproval = async (value: ToolApprovalThreshold | null) => {
    if (savingStrength.current.has(activeThreadId) || isRunning || value === approval) return;
    if (!activeThreadId) { setDraftToolApprovalThreshold(value); return; }
    savingStrength.current.add(activeThreadId); setSavingStrengthIds(new Set(savingStrength.current));
    try { await runtime.updateThread(activeThreadId, { metadata: { toolApprovalThreshold: value } }); }
    catch (error) { message.error(error instanceof Error ? error.message : t("settings.agentApproval.saveFailed")); }
    finally { savingStrength.current.delete(activeThreadId); setSavingStrengthIds(new Set(savingStrength.current)); }
  };
  const [modelSaving, setModelSaving] = useState(false);
  const modelGroups = useMemo(() => languageProviders.map(provider => ({
    id: provider.id, label: provider.name,
    options: provider.models.map(model => {
      const info = provider.resolved?.[model.id];
      const label = [model.name, info?.vision && t("settings.providers.vision"),
        ...(info?.levels ?? []).map(level=>t("settings.agentExecution."+level))].filter(Boolean).join(" · ");
      return {value: JSON.stringify([provider.id, model.id]), label, keywords: [model.id]};
    }),
  })), [languageProviders,t]);
  const currentVision = mainModel && languageProviders.find(p=>p.id===mainModel.binding.providerId)?.resolved?.[mainModel.binding.modelId]?.vision;
  const changeMainModel = async (value: string) => {
    if (isRunning || modelSaving || modelsLoading) return;
    const [providerId, modelId] = JSON.parse(value) as [string, string];
    setModelSaving(true);
    try {
      await setAgentLanguageModelBinding("main", { providerId, modelId });
      message.success(t("settings.agentModels.saved"));
    } catch (error) {
      message.error(error instanceof Error ? error.message : t("settings.agentModels.saveFailed"));
    } finally {
      setModelSaving(false);
    }
  };
  const canRunAgent = isAgentEnabled && !strengthSaving;
  const isAgentRunning =
    isRunning &&
    Boolean(
      latestAssistantAgentMetadata?.status
        ? latestAssistantAgentMetadata.status !== "waiting_approval" &&
          latestAssistantAgentMetadata.status !== "blocked" &&
          latestAssistantAgentMetadata.status !== "failed"
        : isThreadAgentEnabled,
    );
  const historicalKnowledgeThread = Boolean(activeThread?.metadata?.knowledgeBaseId);
  const persistedRoleId =
    typeof activeThread?.metadata?.roleId === "string" ||
    activeThread?.metadata?.roleId === null
      ? activeThread.metadata.roleId
      : undefined;

  const { isComposerDisabled, isSendDisabled, placeholder } =
    useUChatComposerState({
      isCurrentThreadRunning: isRunning,
      hasDefaultLlm,
    });

  useEffect(() => {
    let disposed = false;

    const loadRoleList = async () => {
      try {
        const nextRoles = await listRoles({
          status: "active",
          sortBy: "updatedAt",
          sortOrder: "desc",
        });
        if (!disposed) {
          setRoles(nextRoles);
        }
      } catch (error) {
        if (!disposed) {
          message.error(error instanceof Error ? error.message : t("chat.thread.roles.loadFailed"));
        }
      }
    };

    void loadRoleList();
    return () => {
      disposed = true;
    };
  }, [t]);

  useEffect(() => {
    const handleMediaUpdated = (event: Event) => {
      const threadId = (event as CustomEvent<{ threadId?: string }>).detail?.threadId;
      if (threadId && threadId === activeThreadId) void runtime.refreshThread(threadId);
    };
    window.addEventListener("uichat:chat-media-updated", handleMediaUpdated);
    return () => window.removeEventListener("uichat:chat-media-updated", handleMediaUpdated);
  }, [activeThreadId, runtime]);

  const activeRoleId = resolveActiveRoleId({
    hasPersistedThread: Boolean(activeThreadId),
    persistedRoleId,
    welcomeRoleId: draftRoleId,
  });
  const activeRole = useMemo(
    () => roles.find((item) => item.id === activeRoleId) ?? null,
    [activeRoleId, roles],
  );
  const activeRoleAvatarSrc = useMemo(
    () => resolveRoleAvatarSrc(activeRole?.avatarId ?? null, avatarOptions),
    [activeRole?.avatarId, avatarOptions],
  );
  const assistantTypingLabel = formatRoleReplyingLabel(
    activeRole?.name ?? null,
    t("chat.thread.assistantTyping"),
    t("chat.thread.roles.replyingSuffix"),
  );

  const threadContextTags = useMemo<ChatThreadContextTag[]>(
    () =>
      buildThreadContextTags({
        role: activeRole,
        roleAvatarSrc: activeRoleAvatarSrc,
      }),
    [activeRole, activeRoleAvatarSrc],
  );

  const openWorkspacePicker = (threadId: string | null) => {
    setWorkspaceTargetThreadId(threadId);
    setWorkspacePickerOpen(true);
  };

  const handleComposerAction = async (action: ChatComposerAction) => {
    if (action.id === "role-picker") {
      setRolePickerOpen(true);
      return;
    }

    if (action.id === "workspace-add-thread") {
      openWorkspacePicker(activeThreadId);
      return;
    }

    if (action.id === "workspace-create") {
      setWorkspaceName("");
      setWorkspaceNameError("");
      setWorkspaceRootPath("");
      setWorkspaceRootPathError("");
      setWorkspaceCreateOpen(true);
      return;
    }

    if (action.id === "context-summary") {
      if (!activeThreadId || !activeThread) {
        message.error(t("chat.thread.contextSummary.requiresThread"));
        return;
      }

      let modalKey = "";
      modalKey = Modal.show({
        title: t("chat.thread.contextSummary.modalTitle"),
        width: 720,
        content: (
          <ThreadContextSummaryModalContent
            threadId={activeThreadId}
            initialSummary={
              typeof activeThread.metadata?.contextSummary === "string"
                ? activeThread.metadata.contextSummary
                : null
            }
            initialUpdatedAt={
              typeof activeThread.metadata?.contextSummaryUpdatedAt === "string"
                ? activeThread.metadata.contextSummaryUpdatedAt
                : null
            }
            onSaved={({ contextSummary, contextSummaryUpdatedAt }) => {
              void runtime.updateThread(activeThreadId, {
                metadata: {

                  contextSummary,
                  contextSummaryUpdatedAt,
                },
              });
            }}
            onClose={() => Modal.close(modalKey)}
          />
        ),
        footer: null,
      });
    }
  };

  const handleSelectRole = async (roleId: string) => {
    const selectedRole = roles.find((item) => item.id === roleId) ?? null;
    if (selectedRole) {
      setRoles((currentRoles) => upsertRoleSummary(currentRoles, selectedRole));
    }
    if (activeThreadId) {
      await runtime.updateThread(activeThreadId, {
        metadata: {

          roleId,
          imageEnabled: false,
        },
      });
      await runtime.refreshThread(activeThreadId);
      setDraftRoleId(null);
    } else {
      setDraftRoleId(roleId);
      setDraftImageEnabled(false);
    }
    return true;
  };

  const handleRemoveThreadContextTag = async (tag: ChatThreadContextTag) => {
    if (tag.kind === "role") {
      if (activeThreadId) {
        await runtime.updateThread(activeThreadId, {
          metadata: {

            roleId: null,
            imageEnabled: false,
          },
        });
        await runtime.refreshThread(activeThreadId);
        setDraftRoleId(null);
      } else {
        setDraftRoleId(null);
        setDraftImageEnabled(false);
      }
      return;
    }

  };

  const handleCreateWorkspace = async () => {
    setWorkspaceNameError("");
    setWorkspaceRootPathError("");
    const name = workspaceName.trim();
    if (!name) {
      setWorkspaceNameError(t("chat.sidebar.workspaceNameRequired"));
      return;
    }
    const rootPath = workspaceRootPath.trim();
    if (!rootPath) {
      setWorkspaceRootPathError(t("chat.sidebar.workspaceRootPathRequired"));
      return;
    }
    if (!isValidWorkspaceRootPath(rootPath, getDesktopRuntime().platform)) {
      setWorkspaceRootPathError(t("chat.sidebar.workspaceRootPathInvalid"));
      return;
    }
    try {
      await createChatWorkspace({ name, rootPath });
      setWorkspaceCreateOpen(false);
    } catch (error) {
      setWorkspaceRootPathError(t("chat.sidebar.workspaceRootPathInvalid"));
    }
  };

  const handleAssignWorkspace = async (workspaceId: string) => {
    const targetThreadId = workspaceTargetThreadId ?? activeThreadId;
    if (!targetThreadId) {
      const createdThread = await runtime.ensureThread(null, {
        metadata: {
          workspaceId,
        },
      });
      if (!createdThread) {
        throw new Error("Failed to create thread for workspace binding");
      }
      await runtime.refreshThread(createdThread.id);
      setWorkspacePickerOpen(false);
      setWorkspaceTargetThreadId(null);
      setDraftWorkspaceId(null);
      return;
    }
    await updateThread(targetThreadId, { workspaceId });
    await runtime.refreshThread(targetThreadId);
    setWorkspacePickerOpen(false);
    setWorkspaceTargetThreadId(null);
  };

  const handleAgentSend = async () => {
    if (savingStrength.current.has(activeThreadId)) return;
    if (!isAgentEnabled) {
      message.error(t("chat.thread.agent.enableFirst"));
      return;
    }

    const requestedToolGroupIds = getExplicitToolkitIds(composer.text);
    const submissionText = resolveExplicitSkillsForSubmission(composer.text);
    if (submissionText !== composer.text) {
      runtime.setComposerText(submissionText);
    }
    await runtime.send({
      agentEnabled: true,
      ...(requestedToolGroupIds.length > 0 ? { requestedToolGroupIds } : {}),
    });
  };

  const handleToggleAgentEnabled = async () => {
    const nextEnabled = !isAgentEnabled;
    if (!nextEnabled) {
      const plainText = resolveExplicitSkillsForSubmission(composer.text);
      if (plainText !== composer.text) {
        runtime.setComposerText(plainText);
      }
    }
    if (activeThreadId && activeThread) {
      await runtime.updateThread(activeThreadId, {
        metadata: {

          agentEnabled: nextEnabled,
        },
      });
      await runtime.refreshThread(activeThreadId);
      return;
    }

    setDraftAgentEnabled(nextEnabled);
  };

  const handleApproveAgentRun = async (runId: string, approvalId?: string) => {
    try {
      await approveAgentRun(runId, approvalId);
      if (activeThreadId) {
        await runtime.refreshThread(activeThreadId);
      }
      message.success(t("chat.thread.agent.approveSuccess"));
    } catch (error) {
      message.error(
        error instanceof Error
          ? `${t("chat.thread.agent.approveFailed")}: ${error.message}`
          : t("chat.thread.agent.approveFailed"),
      );
      throw error;
    }
  };

  const handleRejectAgentRun = async (runId: string, approvalId?: string) => {
    try {
      await rejectAgentRun(runId, approvalId);
      if (activeThreadId) {
        await runtime.refreshThread(activeThreadId);
      }
      message.success(t("chat.thread.agent.rejectSuccess"));
    } catch (error) {
      message.error(
        error instanceof Error
          ? `${t("chat.thread.agent.rejectFailed")}: ${error.message}`
          : t("chat.thread.agent.rejectFailed"),
      );
      throw error;
    }
  };

  const handleRequestTts = useCallback(async (assistantMessage: (typeof messages)[number]) => {
    if (!activeThread || assistantMessage.threadId !== activeThread.id) {
      throw new Error("The active thread changed.");
    }
    return synthesizeChatMessageTts(activeThread, assistantMessage);
  }, [activeThread]);

  const regenerateMessage = useCallback((messageId: string) =>
    savingStrength.current.has(activeThreadId) ? undefined : runtime.regenerate(messageId),
    [runtime, activeThreadId]);
  const editMessage = useCallback<NonNullable<React.ComponentProps<typeof UChatThreadView>["onEditUserMessage"]>>(
    (messageId, text, parts) => savingStrength.current.has(activeThreadId) ? undefined : runtime.editUserMessage(messageId, text, parts),
    [runtime, activeThreadId]);
  const imageEnabled = activeThreadId ? activeThread?.metadata?.imageEnabled === true : draftImageEnabled;
  const toggleImage = async () => {
    if (isRunning || savingStrength.current.has(activeThreadId)) return;
    if (!activeThreadId) { setDraftImageEnabled(!imageEnabled); return; }
    savingStrength.current.add(activeThreadId);
    setSavingStrengthIds(new Set(savingStrength.current));
    try { await runtime.updateThread(activeThreadId, {metadata:{imageEnabled:!imageEnabled}}); }
    catch (e) { message.error(String(e)); }
    finally { savingStrength.current.delete(activeThreadId); setSavingStrengthIds(new Set(savingStrength.current)); }
  };

  return (
    <>
      <AgentExecutionComposerContext.Provider value={{
        image: activeRoleId ? undefined : { enabled: imageEnabled, toggle: () => void toggleImage() },
        enabled:isAgentEnabled && !historicalKnowledgeThread, disabled:isRunning || strengthSaving, value:strength, approvalValue:approval, onApprovalSelect:value=>void handleApproval(value), modelPicker: historicalKnowledgeThread ? undefined : {
        ariaLabel: t("settings.agentModels.defaultMain"),
        value: mainModel ? JSON.stringify([mainModel.binding.providerId, mainModel.binding.modelId]) : "",
        selectedLabel: mainModel ? mainModel.name + (currentVision ? " · "+t("settings.providers.vision") : "") : t("settings.agentModels.chooseMain"),
        groups: modelGroups, searchPlaceholder: t("settings.agentModels.search"),
        emptyText: modelError || t(modelGroups.some(group => group.options.length) ? "settings.agentModels.noMatches" : "settings.agentModels.emptyCatalog"),
        disabled: isRunning || modelSaving || modelsLoading, onChange: value => void changeMainModel(value),
      }, modelKey:mainModel?.key??"", onSelect:value=>void handleStrength(value)}}>
      <DesktopChatMessageExtensionsProvider
        threadId={activeThreadId}
        onRequestTts={handleRequestTts}
      >
        <UChatThreadView
          activeThreadId={activeThreadId}
          focus={focus}
          title={
            activeThread?.title ||
            (messages.length === 0
              ? t("chat.thread.header.newConversation")
              : t("chat.thread.header.untitledConversation"))
          }
          messages={messages}
          composer={composer}
          runStatus={currentThreadRunStatus}
          threadStatus={threadStatus}
          capabilities={capabilities}
          placeholder={historicalKnowledgeThread ? t("chat.thread.legacyKnowledgeReadOnly", { defaultValue: "Legacy knowledge-base conversation · read only" }) : placeholder}
          isComposerDisabled={isComposerDisabled || historicalKnowledgeThread}
          isSendDisabled={isSendDisabled || historicalKnowledgeThread || strengthSaving || modelSaving || modelsLoading}
          onComposerTextChange={(value) => runtime.setComposerText(value)}
          onComposerAttachmentsChange={(files) =>
            runtime.setComposerAttachments(files)
          }
          onComposerAttachmentsAppend={(files) =>
            runtime.appendComposerAttachments(files)
          }
          onComposerAttachmentRemove={(attachmentId) =>
            runtime.removeComposerAttachment(attachmentId)
          }
          onSend={() => {
            if (savingStrength.current.has(activeThreadId)) return;
            if (isAgentEnabled) {
              return handleAgentSend();
            }
            const requestedToolGroupIds = getExplicitToolkitIds(composer.text);
            const submissionText = resolveExplicitSkillsForSubmission(composer.text);
            if (submissionText !== composer.text) {
              runtime.setComposerText(submissionText);
            }
            return requestedToolGroupIds.length > 0
              ? runtime.send({ requestedToolGroupIds })
              : runtime.send();
          }}
          onCancelSend={() => runtime.cancelSend(activeThreadId)}
          onRegenerate={historicalKnowledgeThread || strengthSaving || isRunning ? undefined : regenerateMessage}
          onEditUserMessage={historicalKnowledgeThread || strengthSaving || isRunning ? undefined : editMessage}
          onComposerAction={handleComposerAction}
          threadContextTags={threadContextTags}
          onRemoveThreadContextTag={handleRemoveThreadContextTag}
          resolveAttachmentSource={resolveAttachmentSource}
          assistantAvatarSrc={activeRoleAvatarSrc}
          assistantDisplayName={activeRole?.name}
          assistantTypingLabel={assistantTypingLabel}
          agent={{
            enabled: isAgentEnabled,
            running: isAgentRunning,
            toggleAvailability: {
              enabled: true,
            },
            submissionAvailability: {
              enabled: canRunAgent && !historicalKnowledgeThread,
              disabledReason: !isAgentEnabled
                ? t("chat.thread.agent.enableFirst")
                : undefined,
            },
            onToggle: handleToggleAgentEnabled,
            onSubmit: handleAgentSend,
            onApprove: handleApproveAgentRun,
            onReject: handleRejectAgentRun,
          }}
          renderComposerEditor={
            isAgentEnabled
              ? (props) => (
                  <AgentSkillComposerEditor
                    inputRef={props.inputRef}
                    text={props.value}
                    placeholder={props.placeholder}
                    disabled={props.disabled}
                    onChange={props.onChange}
                    onSubmit={props.onSubmit}
                    onPasteFiles={props.onPasteFiles}
                  />
                )
              : undefined
          }
          composerSuggestion={
            isAgentEnabled ? (
              <div className="space-y-1">
                <AgentSkillComposerSuggestion
                  text={composer.text}
                  onSelect={(skillId) =>
                    runtime.setComposerText(insertExplicitSkill(composer.text, skillId))
                  }
                />
                <AgentToolkitComposerSuggestion
                  text={composer.text}
                  onSelect={(groupId) =>
                    runtime.setComposerText(insertExplicitToolkit(composer.text, groupId))
                  }
                />
              </div>
            ) : undefined
          }
          slots={desktopChatThreadSlots}
        />
      </DesktopChatMessageExtensionsProvider>
      </AgentExecutionComposerContext.Provider>

      <SearchSelectModal<RoleSummary[]>
        open={isRolePickerOpen}
        title={t("chat.thread.roles.title")}
        url="/roles?status=active&sortBy=updatedAt&sortOrder=desc"
        width={520}
        selectedId={activeRoleId}
        searchPlaceholder={t("chat.thread.roles.searchPlaceholder")}
        emptyText={t("chat.thread.roles.empty")}
        loadingText={t("chat.thread.roles.loading")}
        loadErrorText={t("chat.thread.roles.loadFailed")}
        normalizeItems={(items) =>
          items.map((item) => ({
            id: item.id,
            label: item.name,
            description: item.summary,
            keywords: [item.id, ...item.tags],
            meta: item.status,
            title: item.name,
            leadingAvatarSrc: resolveRoleAvatarSrc(item.avatarId, avatarOptions),
          }))
        }
        onCheck={(item) => handleSelectRole(item.id)}
        onClose={() => setRolePickerOpen(false)}
      />

      <SearchSelectModal<ChatWorkspace[]>
        open={workspacePickerOpen}
        title={t("chat.sidebar.workspaceSelect")}
        url="/chat-workspaces"
        width={520}
        selectedId={activeThreadWorkspaceId}
        searchPlaceholder={t("chat.sidebar.workspaceSearchPlaceholder")}
        emptyText={t("chat.sidebar.workspaceEmpty")}
        loadingText={t("common.status.loading")}
        loadErrorText={t("chat.sidebar.workspaceLoadFailed")}
        normalizeItems={(items) =>
          items.map((item) => ({
            id: item.id,
            label: item.name,
            meta: item.isDefault
              ? `${item.status} · ${t("chat.sidebar.workspaceDefault")}`
              : item.status,
            title: item.name,
            keywords: [item.id, item.name],
            description: item.rootPath ?? undefined,
          }))
        }
        onCheck={(item) => {
          void handleAssignWorkspace(item.id);
          return true;
        }}
        onClose={() => {
          setWorkspacePickerOpen(false);
          setWorkspaceTargetThreadId(null);
        }}
      />

      <Modal
        open={workspaceCreateOpen}
        title={t("chat.sidebar.workspaceCreate")}
        footer={null}
        onClose={() => setWorkspaceCreateOpen(false)}
      >
        <div className="space-y-4">
          <TextInput
            label={t("chat.sidebar.workspaceName")}
            value={workspaceName}
            onChange={setWorkspaceName}
            placeholder={t("chat.sidebar.workspaceNamePlaceholder")}
            error={workspaceNameError || undefined}
          />
          <TextInput
            label={t("chat.sidebar.workspaceRootPath")}
            value={workspaceRootPath}
            onChange={setWorkspaceRootPath}
            placeholder={t("chat.sidebar.workspaceRootPathPlaceholder")}
            error={workspaceRootPathError || undefined}
          />
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setWorkspaceCreateOpen(false)}>
              {t("common.actions.cancel")}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                void handleCreateWorkspace();
              }}
            >
              {t("chat.sidebar.workspaceCreate")}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
