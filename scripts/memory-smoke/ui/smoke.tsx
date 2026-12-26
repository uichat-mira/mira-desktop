import { useThemePreferences, ThemeProvider } from "@/app/providers/ThemeProvider";
import { createRoot } from "react-dom/client";
import { useState, useLayoutEffect } from "react";
import { MemoryRouter, Routes, Route, useNavigate } from "react-router-dom";
import { MessageProvider } from "@/shared/ui/Message";
import { ModalProvider } from "@/shared/ui/Modal";
import { WorkbenchApplicationStateProvider } from "@/app/workbench/react";
import { UChatThreadView } from "@/shared/uchat/ui/UChatThreadView";
import { writeSessionToStorage } from "@/shared/lib/sessionStorage";
import i18n from "@/shared/i18n";
import MemoryPage from "@/features/memory/MemoryPage";
import {
  AppChatRuntimeProvider,
  useChatRuntime,
  useChatRuntimeSelector,
} from "@/features/chat/core/runtime";
import { receiveChatMessageFocus } from "@/features/chat/core/message-focus";
import {
  ChatMemoryActions,
  TemporaryWelcome,
  TemporaryChatBar,
} from "@/features/chat/components/TemporaryChatBar";
import { startTemporaryChat } from "@/features/chat/core/temporary";
import { updateMemorySettings, setAutoRemember } from "@/shared/api/memory";
import "streamdown/styles.css";
import "@/styles.css";
const noop = () => {};
function Chat() {
  const rt = useChatRuntime(),
    [focus, setFocus] = useState(null);
  const id = useChatRuntimeSelector((s) => s.activeThreadId),
    thread = rt.getThread(id);
  const composer = useChatRuntimeSelector((s) => s.composer);
  useLayoutEffect(
    () =>
      receiveChatMessageFocus(rt, (m) => {
        window.focused = m.userMessageId;
        setFocus({ ...m, messageId: m.userMessageId, requestId: 1 });
      }),
    [],
  );
  return (
    <div className="w-full h-full flex flex-col">
      <UChatThreadView
        history={{
          hasOlder: !!thread?.history?.olderCount,
          olderCount: thread?.history?.olderCount ?? 0,
          loadOlder: () => void rt.loadOlderMessages(id),
        }}
        activeThreadId={id}
        focus={focus}
        messages={thread?.messages || []}
        title={thread?.metadata?.temporary ? "临时对话" : thread?.title}
        slots={
          thread?.metadata?.temporary
            ? { HeaderCorner: () => <TemporaryChatBar runtime={rt} />, Welcome: TemporaryWelcome }
            : { HeaderCorner: () => <ChatMemoryActions runtime={rt} /> }
        }
        composer={composer}
        threadStatus="ready"
        runStatus={{ type: "idle" }}
        capabilities={{}}
        placeholder="给 Mira 发消息"
        isSendDisabled={true}
        onComposerTextChange={noop}
        onComposerAttachmentsChange={noop}
        onSend={noop}
        onComposerAction={noop}
        resolveAttachmentSource={(x) => x}
        assistantDisplayName="Mira"
        assistantTypingLabel="思考中"
        threadContextTags={[]}
      />
    </div>
  );
}
function Fixture() {
  const { setThemeMode } = useThemePreferences();
  const runtime = useChatRuntime();
  window.runtime = runtime;
  window.enable = updateMemorySettings;
  window.auto = setAutoRemember;
  window.begin = async () => {
    await startTemporaryChat(runtime);
    return runtime.getState().activeThreadId;
  };
  window.go = useNavigate();
  window.setMode = setThemeMode;
  return (
    <Routes>
      <Route path="/" element={<MemoryPage />} />
      <Route path="/memory" element={<MemoryPage />} />
      <Route path="/chat" element={<Chat />} />
    </Routes>
  );
}
window.launch = async ({ user, token }) => {
  await i18n.changeLanguage("zh-CN");
  writeSessionToStorage({ user, token });
  createRoot(document.getElementById("root")).render(
    <ThemeProvider>
      <MemoryRouter>
        <WorkbenchApplicationStateProvider sessionKey="memory762">
          <MessageProvider>
            <ModalProvider>
              <AppChatRuntimeProvider sessionKey={user.id}>
                <Fixture />
              </AppChatRuntimeProvider>
            </ModalProvider>
          </MessageProvider>
        </WorkbenchApplicationStateProvider>
      </MemoryRouter>
    </ThemeProvider>,
  );
};
