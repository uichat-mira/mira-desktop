import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from "react";
import { deleteChatWorkspace, listChatWorkspaces, type ChatWorkspace } from "@/shared/api/thread";
import { CreateWorkspaceDialog } from "./CreateWorkspaceDialog";

type WorkspaceList = {
  workspaces: ChatWorkspace[];
  retryLoad?: () => void;
  removeWorkspace: (id: string) => Promise<void>;
};

// The composer only opens the dialog. List refreshes should not re-render the thread.
const OpenCreateContext = createContext<(() => void) | null>(null);
const WorkspaceListContext = createContext<WorkspaceList | null>(null);

export function useOpenCreateWorkspace() {
  const open = useContext(OpenCreateContext);
  if (!open) throw new Error("useOpenCreateWorkspace requires ChatWorkspacesProvider");
  return open;
}

export function useChatWorkspaceList() {
  const list = useContext(WorkspaceListContext);
  if (!list) throw new Error("useChatWorkspaceList requires ChatWorkspacesProvider");
  return list;
}

export function ChatWorkspacesProvider({ children }: { children: ReactNode }) {
  const [workspaces, setWorkspaces] = useState<ChatWorkspace[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const openCreate = useCallback(() => setCreating(true), []);
  const latestRead = useRef(0);

  const refresh = useCallback(async () => {
    const read = ++latestRead.current;
    try {
      const rows = await listChatWorkspaces();
      if (read !== latestRead.current) return;
      setWorkspaces(rows);
      setLoadFailed(false);
    } catch {
      if (read === latestRead.current) setLoadFailed(true);
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => { latestRead.current++; };
  }, [refresh]);

  // Publish the confirmed mutation before re-reading. A failed read can be
  // retried independently without repeating a successful create or delete.
  const handleCreated = (created: ChatWorkspace) => {
    setWorkspaces((rows) => [created, ...rows.filter((row) => row.id !== created.id)]);
    setCreating(false);
    void refresh();
  };

  const removeWorkspace = useCallback(async (id: string) => {
    await deleteChatWorkspace(id);
    setWorkspaces((rows) => rows.filter((row) => row.id !== id));
    void refresh();
  }, [refresh]);

  const list = useMemo(() => ({
    workspaces,
    retryLoad: loadFailed ? refresh : undefined,
    removeWorkspace,
  }), [workspaces, loadFailed, refresh, removeWorkspace]);

  return (
    <OpenCreateContext.Provider value={openCreate}>
      <WorkspaceListContext.Provider value={list}>
        {children}
      </WorkspaceListContext.Provider>
      {creating && (
        <CreateWorkspaceDialog onCreated={handleCreated} onClose={() => setCreating(false)} />
      )}
    </OpenCreateContext.Provider>
  );
}
