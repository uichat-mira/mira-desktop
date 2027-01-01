import { createHash, randomUUID } from "node:crypto";
import type { MemoryChatCommand, MemoryChatPreference, MemoryChatView } from "@ui-chat-mira/core";
import type { AgentRunRuntimeInput } from "@/agent/types";
import { bindPreferenceMessage, preferenceMessageCurrent } from "@/db/repositories/role-chat-preferences";
import { readRoleGrant } from "@/db/role-lifecycle";
import { readSelection } from "@/db/role-selection";
import { roleChatPreferences as roles, type RoleChatTarget } from "@/services/role-chat-preferences";
import { badRequest, notFound } from "@/utils/route-errors";
import { writeBasis } from "./chat-write-basis.js";
import { preferenceFragments, priorSharedRanges, type PreferenceFragment } from "./chat-preference-fragments.js";
import { MemoryChangeError, type MemoryReceipt } from "./types.js";
import type { MemoryActionStore } from "./versioned-memory.repository.js";

type Origin = {
  userId: number;
  source: { threadId: string; userMessageId: string };
  original: string;
  participants: readonly string[];
  binding: string;
  desktop?: Pick<AgentRunRuntimeInput, "roleBinding" | "persona">;
};

type Item = Pick<MemoryChatPreference, "scope" | "state" | "retry"> & {
  token: string;
  operation: string;
  target?: RoleChatTarget;
  receipt?: MemoryReceipt;
};

// Persist locators and receipts only. Field values always come from the
// host-verified original, including after restart and before a retry.
export type PreferenceProposal = {
  binding: string;
  seal: string;
  invalidated?: true;
  selection: number;
  writeBasis?: string;
  plan: string;
  fragments: Item[];
};

const fingerprint = (fragments: PreferenceFragment[]) =>
  createHash("sha256").update(JSON.stringify(fragments)).digest("hex");

export function proposePreferences(o: Origin, store: MemoryActionStore): PreferenceProposal | undefined {
  if (!o.desktop) return;
  const parts = preferenceFragments(o.original, o.participants);
  if (!parts.length) return;
  const { roleBinding: role, persona } = o.desktop;
  const { userId, source: { threadId } } = o;
  const pin = readSelection(userId, threadId);
  if (pin.roleId !== (role?.roleId ?? null) || pin.revisionId !== (role?.revisionId ?? null) ||
      (role && (!persona || role.grant !== readRoleGrant(userId, role.roleId)))) return;
  const fragments = parts.map((part): Item => {
    const id = part.target ? roles.named(userId, part.target, pin) : pin.roleId;
    const target = part.changes && id ? roles.capture(userId, threadId, id) : undefined;
    const invalid = (part.scope === "persona" && !target) ||
      (part.changes && id && !target) ||
      (target && part.target && target.name !== part.target) ||
      (target && target.roleId === role?.roleId && persona?.preferenceRevision !== target.revision);
    return {
      scope: part.scope,
      state: invalid ? "expired" : "pending",
      target: target ?? undefined,
      token: randomUUID(),
      operation: "chat-preference-" + randomUUID(),
    };
  });
  const reserved = store.reserveFragments(previous => {
    const prior = JSON.parse(previous) as PreferenceProposal;
    return prior.binding !== o.binding && prior.fragments?.every(item =>
      (item.state === "pending" || item.state === "expired") && !roles.read(userId, item.operation));
  });
  if (!reserved) return;
  const seal = fragments[parts.findIndex(p => p.changes)].operation;
  bindPreferenceMessage(o.source.userMessageId, seal);
  return { binding: o.binding, seal, selection: pin.generation, plan: fingerprint(parts),
    writeBasis: writeBasis(store), fragments };
}

function move(item: Item, state: Item["state"], retry?: Item["retry"]) {
  item.state = state;
  item.retry = retry;
  item.token = randomUUID();
}

function reconcile(store: MemoryActionStore, o: Origin, item: Item) {
  if (item.state !== "done" && item.state !== "pending" && item.state !== "failed") return;
  const { userId, source: { threadId } } = o;
  if (item.receipt) {
    if (store.revision(item.receipt.id) !== item.receipt.version) move(item, "expired");
    return;
  }
  if (!item.target) return;
  // The application transaction can commit before the separate memory DB
  // saves its reply. Recover from the real role receipt before accepting any
  // command, including a different choice sent with the old token.
  const saved = roles.read(userId, item.operation);
  if (saved) {
    item.scope = "persona";
    if (saved.state === "undone") return move(item, "undone");
    if (!saved.canUndo || saved.roleId !== item.target.roleId ||
        !roles.current(userId, threadId, { ...item.target, revision: saved.revision }))
      return move(item, "expired");
    if (item.state !== "done" && item.retry !== "undo") move(item, "done");
  } else if (item.state === "done" || item.retry === "undo" ||
             !roles.current(userId, threadId, item.target)) move(item, "expired");
}

function commit(
  store: MemoryActionStore, o: Origin, item: Item, part: PreferenceFragment, undo: boolean,
) {
  const { userId, source: { threadId } } = o;
  try {
    if (item.scope === "persona" && item.target && part.changes) {
      const saved = undo
        ? roles.undo(userId, threadId, item.operation, item.target)
        : roles.apply(userId, threadId, item.operation, item.target, part.changes);
      return move(item, saved?.state ?? "expired");
    }
    if (item.scope !== "shared") return move(item, "expired");
    if (undo) {
      if (!item.receipt) return move(item, "expired");
      store.publish({ action: "undo", operationId: item.operation + "-undo", receiptId: item.receipt.receiptId });
    } else {
      item.receipt = store.publish({
        action: "create", kind: "preference", operationId: item.operation,
        content: o.original.slice(part.start, part.end),
      }, "fragment");
    }
    move(item, undo ? "undone" : "done");
  } catch (error) {
    if (error instanceof MemoryChangeError && error.code !== "unavailable") return move(item, "expired");
    move(item, "failed", undo ? "undo" : "commit");
  }
}

export function preferenceView(
  store: MemoryActionStore, o: Origin, row: PreferenceProposal,
  command: MemoryChatCommand | "invoke", token?: string, choice?: string,
): MemoryChatView {
  if (!o.desktop || row.binding !== o.binding) throw notFound("Preference unavailable");
  let parts = preferenceFragments(o.original, o.participants);
  if (!row.writeBasis && row.plan !== fingerprint(parts)) parts = priorSharedRanges(o.original, parts);
  const { userId, source: { threadId } } = o;
  const pin = readSelection(userId, threadId);
  const role = o.desktop.roleBinding;
  if (row.invalidated || !preferenceMessageCurrent(o.source.userMessageId, row.seal) ||
      row.plan !== fingerprint(parts) || row.selection !== pin.generation ||
      pin.roleId !== (role?.roleId ?? null) || pin.revisionId !== (role?.revisionId ?? null) ||
      (role && readRoleGrant(userId, role.roleId) !== role.grant)) {
    // Persist the invalidation so selecting the same instance cannot revive it.
    if (!row.invalidated) store.save(JSON.stringify({ ...row, invalidated: true }));
    return { state: "expired", action: "remember" };
  }
  // Each approved shared fragment creates a fresh version. Exclude only
  // this card's own exact receipts when checking the original snapshot.
  const current = store.current.filter(record => !row.fragments.some(({ receipt }) =>
    receipt?.id === record.id && receipt.version === record.version));
  const canShare = row.writeBasis === writeBasis({ ...store, current });
  const previous = JSON.stringify(row);
  const preferences = row.fragments.map((item, index): MemoryChatPreference => {
    const part = parts[index];
    reconcile(store, o, item);
    if (item.state === "pending" || item.retry === "commit") {
      const sharing = item.scope === "shared" ||
        (item.scope === "choose" && token === item.token && command === "select" && choice === "shared");
      if (!row.writeBasis || (sharing && !canShare) ||
          (part.target && roles.named(userId, part.target, pin) !== item.target?.roleId))
        move(item, "expired");
    }
    if (token === item.token) {
      if (command === "cancel" && (item.state === "pending" || item.retry === "commit")) {
        move(item, "cancelled");
      } else if (command === "once" && item.state === "pending" && item.scope === "choose") {
        move(item, "once");
      } else if (command === "select" && item.state === "pending") {
        if ((choice !== "persona" && choice !== "shared") ||
            (item.scope !== "choose" && choice !== item.scope) ||
            (choice === "persona" && !item.target)) throw badRequest("Invalid preference scope");
        item.scope = choice;
        commit(store, o, item, part, false);
      } else if (command === "undo" && item.state === "done") {
        commit(store, o, item, part, true);
      } else if (command === "retry" && item.state === "failed") {
        commit(store, o, item, part, item.retry === "undo");
      }
    }
    const address = part.changes?.address;
    return {
      content: o.original.slice(part.start, part.end), scope: item.scope, state: item.state,
      ...(["pending", "done", "failed"].includes(item.state) && { token: item.token }),
      ...(item.retry && { retry: item.retry }),
      ...(item.scope !== "shared" && item.target && { persona: item.target.name }),
      ...(item.scope !== "shared" && address !== undefined && item.state !== "undone" &&
        { addressMode: address?.mode ?? "inherit" }),
    };
  });
  const next = JSON.stringify(row);
  if (command === "invoke" || previous !== next) store.save(next);
  return { state: "preferences", action: "remember", preferences };
}
