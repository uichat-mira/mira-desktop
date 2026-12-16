import { useCallback, useEffect, useRef, useState } from "react";
import {
  listAtlasDocuments,
  type AtlasDocumentIndexStatus,
  type AtlasDocumentListQuery,
  type AtlasDocumentSummary,
} from "@/shared/api/atlas";

export interface AtlasDocumentQuery {
  collectionId?: string;
  q?: string;
  indexStatus?: AtlasDocumentIndexStatus;
}

interface DocumentPageState {
  documents: AtlasDocumentSummary[];
  nextCursor: string | null;
  loading: boolean;
  loadingMore: boolean;
  error: string;
  loadMoreError: string;
}

const initialState: DocumentPageState = {
  documents: [],
  nextCursor: null,
  loading: true,
  loadingMore: false,
  error: "",
  loadMoreError: "",
};

function requestParams(query: AtlasDocumentQuery): AtlasDocumentListQuery {
  const params: AtlasDocumentListQuery = {};
  if (query.collectionId) params.collectionId = query.collectionId;
  if (query.q) params.q = query.q;
  if (query.indexStatus) params.indexStatus = query.indexStatus;
  return params;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * One serial cursor reader for the management document list. Query changes
 * abort and invalidate prior requests, so a late response can never paint a
 * different collection, search or filter. Loaded keys are kept unique.
 */
export function useAtlasDocumentPages(query: AtlasDocumentQuery, fallbackError: string) {
  const queryKey = `${query.collectionId ?? ""}\u0000${query.q ?? ""}\u0000${query.indexStatus ?? ""}`;
  const queryRef = useRef(query);
  queryRef.current = query;
  const latestQueryKeyRef = useRef(queryKey);
  latestQueryKeyRef.current = queryKey;
  const loadedQueryRef = useRef<{ key: string; query: AtlasDocumentQuery } | null>(null);
  const fallbackRef = useRef(fallbackError);
  fallbackRef.current = fallbackError;
  const [state, setState] = useState<DocumentPageState>(initialState);
  const stateRef = useRef(state);
  stateRef.current = state;
  const sequenceRef = useRef(0);
  const firstAbortRef = useRef<AbortController | null>(null);
  const moreAbortRef = useRef<AbortController | null>(null);
  const moreCursorRef = useRef<string | null>(null);

  const loadFirst = useCallback(async (options: { clear?: boolean } = {}) => {
    const sequence = ++sequenceRef.current;
    firstAbortRef.current?.abort();
    moreAbortRef.current?.abort();
    firstAbortRef.current = null;
    moreAbortRef.current = null;
    moreCursorRef.current = null;
    const controller = new AbortController();
    firstAbortRef.current = controller;
    const clear = options.clear ?? true;
    const querySnapshot = { ...queryRef.current };
    const queryKeySnapshot = latestQueryKeyRef.current;
    loadedQueryRef.current = null;
    setState((previous) =>
      clear
        ? { ...initialState, loading: true }
        : { ...previous, loading: true, loadingMore: false, error: "", loadMoreError: "" },
    );
    try {
      const page = await listAtlasDocuments(requestParams(querySnapshot), {
        signal: controller.signal,
      });
      if (sequence !== sequenceRef.current) return;
      loadedQueryRef.current = { key: queryKeySnapshot, query: querySnapshot };
      setState({
        documents: page.items,
        nextCursor: page.nextCursor,
        loading: false,
        loadingMore: false,
        error: "",
        loadMoreError: "",
      });
    } catch (error) {
      if (sequence !== sequenceRef.current || controller.signal.aborted) return;
      setState((previous) => ({
        ...previous,
        loading: false,
        loadingMore: false,
        error: errorMessage(error, fallbackRef.current),
      }));
    } finally {
      if (sequence === sequenceRef.current && firstAbortRef.current === controller) {
        firstAbortRef.current = null;
      }
    }
  }, []);

  const loadMore = useCallback(async () => {
    const current = stateRef.current;
    const loaded = loadedQueryRef.current;
    if (!loaded || loaded.key !== latestQueryKeyRef.current) return;
    if (!current.nextCursor || current.loading || current.loadingMore) return;
    if (moreCursorRef.current === current.nextCursor) return;
    const sequence = sequenceRef.current;
    const cursor = current.nextCursor;
    const controller = new AbortController();
    moreAbortRef.current?.abort();
    moreAbortRef.current = controller;
    moreCursorRef.current = cursor;
    setState((previous) => ({ ...previous, loadingMore: true, loadMoreError: "" }));
    try {
      const page = await listAtlasDocuments(
        { ...requestParams(loaded.query), cursor },
        { signal: controller.signal },
      );
      if (sequence !== sequenceRef.current) return;
      setState((previous) => {
        if (sequence !== sequenceRef.current) return previous;
        const ids = new Set(previous.documents.map((document) => document.id));
        const appended = page.items.filter((document) => !ids.has(document.id));
        return {
          ...previous,
          documents: [...previous.documents, ...appended],
          nextCursor: page.nextCursor,
          loadingMore: false,
          loadMoreError: "",
        };
      });
    } catch (error) {
      if (sequence !== sequenceRef.current || controller.signal.aborted) return;
      setState((previous) => ({
        ...previous,
        loadingMore: false,
        loadMoreError: errorMessage(error, fallbackRef.current),
      }));
    } finally {
      if (sequence === sequenceRef.current && moreAbortRef.current === controller) {
        moreAbortRef.current = null;
        moreCursorRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    void loadFirst({ clear: true });
    return () => {
      sequenceRef.current += 1;
      firstAbortRef.current?.abort();
      moreAbortRef.current?.abort();
      firstAbortRef.current = null;
      moreAbortRef.current = null;
      moreCursorRef.current = null;
    };
  }, [queryKey, loadFirst]);

  const reload = useCallback((silent = false) => loadFirst({ clear: !silent }), [loadFirst]);
  const retryFirst = useCallback(() => loadFirst({ clear: true }), [loadFirst]);
  const retryMore = useCallback(() => {
    if (!stateRef.current.loadMoreError) return;
    setState((previous) => ({ ...previous, loadMoreError: "" }));
    void loadMore();
  }, [loadMore]);

  return {
    ...state,
    hasMore: state.nextCursor !== null,
    reload,
    loadMore,
    retryFirst,
    retryMore,
  };
}
