import { restoreOpenAIReasoningContext } from "./openai-responses";
import { recoverInterruptedStreams } from "../client/controller";
import { stripRetiredBuiltinContext } from "../masks/migration";
import {
  resolveContextBoundary,
  invalidateHistorySummary,
} from "./context-boundary";
import { ChatSession, useChatStore } from "../store/chat";
import { applyPublicAppConfig, useAccessStore } from "../store/access";
import { useAppConfig } from "../store/config";
import { useMaskStore } from "../store/mask";
import { usePromptStore } from "../store/prompt";
import { StoreKey } from "../constant";
import { migrateCustomInstructionPreference } from "./custom-instruction-preference";
import type { PublicAppConfig, ModelConfigMeta } from "./public-app-config";
import { DEFAULT_CONTEXT_BUDGET_TOKENS } from "./context-budget";

function cloneSyncState<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const UNSAFE_SYNC_KEYS = new Set(["__proto__", "prototype", "constructor"]);

function isPlainSyncObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function cloneSyncValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => cloneSyncValue(item)) as T;
  }
  if (!isPlainSyncObject(value)) {
    return value;
  }

  const clone: Record<string, unknown> = {};
  Object.keys(value).forEach((key) => {
    if (UNSAFE_SYNC_KEYS.has(key)) {
      throw new Error(`Unsafe object key: ${key}`);
    }
    clone[key] = cloneSyncValue(value[key]);
  });
  return clone as T;
}

function mergePreferredSyncValue<T>(fallback: T, preferred: T): T {
  if (!isPlainSyncObject(preferred)) {
    return cloneSyncValue(preferred);
  }

  const merged = isPlainSyncObject(fallback)
    ? cloneSyncValue(fallback)
    : ({} as Record<string, unknown>);
  Object.keys(preferred).forEach((key) => {
    if (UNSAFE_SYNC_KEYS.has(key)) {
      throw new Error(`Unsafe object key: ${key}`);
    }
    merged[key] = mergePreferredSyncValue(
      isPlainSyncObject(fallback) ? fallback[key] : undefined,
      preferred[key],
    );
  });
  return merged as T;
}

type NonFunctionKeys<T> = {
  [K in keyof T]: T[K] extends (...args: any[]) => any ? never : K;
}[keyof T];
type NonFunctionFields<T> = Pick<T, NonFunctionKeys<T>>;

export function getNonFunctionFileds<T extends object>(obj: T) {
  const ret: any = {};

  Object.entries(obj).map(([k, v]) => {
    if (typeof v !== "function") {
      ret[k] = v;
    }
  });

  return ret as NonFunctionFields<T>;
}

export type GetStoreState<T> = T extends { getState: () => infer U }
  ? NonFunctionFields<U>
  : never;

const LocalStateSetters = {
  [StoreKey.Chat]: useChatStore.setState,
  [StoreKey.Access]: useAccessStore.setState,
  [StoreKey.Config]: useAppConfig.setState,
  [StoreKey.Mask]: useMaskStore.setState,
  [StoreKey.Prompt]: usePromptStore.setState,
} as const;

const LocalStateGetters = {
  [StoreKey.Chat]: () => getNonFunctionFileds(useChatStore.getState()),
  [StoreKey.Access]: () => getNonFunctionFileds(useAccessStore.getState()),
  [StoreKey.Config]: () => getNonFunctionFileds(useAppConfig.getState()),
  [StoreKey.Mask]: () => getNonFunctionFileds(useMaskStore.getState()),
  [StoreKey.Prompt]: () => getNonFunctionFileds(usePromptStore.getState()),
} as const;

export type AppState = {
  [k in keyof typeof LocalStateGetters]: ReturnType<
    (typeof LocalStateGetters)[k]
  >;
};

type Merger<T extends keyof AppState, U = AppState[T]> = (
  localState: U,
  remoteState: U,
) => U;

type StateMerger = {
  [K in keyof AppState]: Merger<K>;
};

// we merge remote state to local state
const MergeStates: StateMerger = {
  [StoreKey.Chat]: (localState, remoteState) => {
    const nextState = cloneSyncState(localState);
    const selectedSessionId =
      nextState.currentSessionIndex >= 0
        ? nextState.sessions[nextState.currentSessionIndex]?.id
        : undefined;
    // merge sessions
    const localSessions: Record<string, ChatSession> = {};
    nextState.sessions.forEach((s) => (localSessions[s.id] = s));

    (remoteState.sessions ?? []).forEach((remoteSession) => {
      // skip empty chats
      if (remoteSession.messages.length === 0) return;

      const localSession = localSessions[remoteSession.id];
      if (!localSession) {
        // if remote session is new, just merge it
        const detachedSession = cloneSyncState(remoteSession);
        detachedSession.mask = stripRetiredBuiltinContext(detachedSession.mask);
        nextState.sessions.push(detachedSession);
        localSessions[detachedSession.id] = detachedSession;
      } else {
        const boundary = resolveContextBoundary(localSession, remoteSession);
        const originalClear = localSession.clearContextIndex;
        const oldPrefix = localSession.messages.slice(
          0,
          localSession.lastSummarizeIndex,
        );
        const localMessageIds = new Set(localSession.messages.map((v) => v.id));
        remoteSession.messages.forEach((m) => {
          if (!localMessageIds.has(m.id)) {
            localMessageIds.add(m.id);
            localSession.messages.push(cloneSyncState(m));
          }
        });

        // Message dates have only second precision. At a tie, restored
        // pre-clear messages must precede the still-visible exchange.
        localSession.messages.sort(
          (a, b) =>
            new Date(a.date).getTime() - new Date(b.date).getTime() ||
            Number(boundary.clearedIds.has(b.id)) -
              Number(boundary.clearedIds.has(a.id)),
        );
        localSession.contextBoundaryVersion = boundary.version;
        localSession.clearContextIndex = boundary.index;
        if (boundary.clearedIds.size) {
          localSession.messages.forEach((message, index) => {
            if (boundary.clearedIds.delete(message.id))
              localSession.clearContextIndex = index + 1;
          });
        }
        localSession.deletedClearedMessageIds = boundary.clearedIds.size
          ? Array.from(boundary.clearedIds)
          : undefined;
        if (
          localSession.memoryPrompt &&
          (localSession.clearContextIndex !== originalClear ||
            oldPrefix.some(
              (message, index) =>
                message.id !== localSession.messages[index]?.id,
            ))
        ) {
          invalidateHistorySummary(localSession);
        }
      }
    });

    // sort local sessions with date field in desc order
    nextState.sessions.sort(
      (a, b) =>
        new Date(b.lastUpdate).getTime() - new Date(a.lastUpdate).getTime(),
    );

    if (selectedSessionId) {
      const selectedIndex = nextState.sessions.findIndex(
        (session) => session.id === selectedSessionId,
      );
      if (selectedIndex >= 0) {
        nextState.currentSessionIndex = selectedIndex;
      }
    }

    nextState.sessionListRevision = (localState.sessionListRevision ?? 0) + 1;
    nextState.messageProjectionRevision =
      (localState.messageProjectionRevision ?? 0) + 1;

    return nextState;
  },
  [StoreKey.Prompt]: (localState, remoteState) => {
    return {
      ...localState,
      prompts: {
        ...remoteState.prompts,
        ...localState.prompts,
      },
    };
  },
  [StoreKey.Mask]: (localState, remoteState) => {
    return {
      ...localState,
      masks: {
        ...remoteState.masks,
        ...localState.masks,
      },
    };
  },
  [StoreKey.Config]: (local, remote) =>
    mergeWithLocalServerConfig(
      migrateSyncedPreferences(local),
      migrateSyncedPreferences(remote),
    ),
  [StoreKey.Access]: mergeWithLocalServerConfig,
};

function migrateSyncedPreferences(state: AppState[StoreKey.Config]) {
  const config = migrateCustomInstructionPreference(state);
  if (!config.modelConfig) return config;
  // Restore the value and its source together. Otherwise merging an older
  // backup can attach this device's budget override to a legacy history count.
  const defaults = config.serverConfigSnapshot?.defaults;
  const previousDefaults = {
    historyMessageCount: defaults?.historyMessageCount ?? 4,
    contextBudgetTokens:
      defaults?.contextBudgetTokens ?? DEFAULT_CONTEXT_BUDGET_TOKENS,
  };
  const modelConfigMeta: ModelConfigMeta = {
    ...config.modelConfigMeta,
    historyMode: config.modelConfigMeta?.historyMode,
  };
  for (const field of ["historyMessageCount", "contextBudgetTokens"] as const) {
    if (modelConfigMeta[field]) continue;
    const value = config.modelConfig[field];
    modelConfigMeta[field] = {
      source:
        value !== undefined && value !== previousDefaults[field]
          ? "user_override"
          : "server_default",
      updatedAt: config.lastUpdateTime ?? 0,
    };
  }
  return {
    ...config,
    modelConfigMeta,
    modelConfig: {
      ...config.modelConfig,
      // Missing preferences in a newer backup must clear older local ones.
      historyMode: config.modelConfig.historyMode,
      preferredReasoningEffort: config.modelConfig.preferredReasoningEffort,
      preferredReasoningContext: config.modelConfig.preferredReasoningContext,
      preferredReasoningMode: config.modelConfig.preferredReasoningMode,
      contextBudgetTokens:
        config.modelConfig.contextBudgetTokens ??
        previousDefaults.contextBudgetTokens,
    },
  };
}

function mergeWithLocalServerConfig<
  T extends { lastUpdateTime?: number; serverConfigSnapshot?: PublicAppConfig },
>(local: T, remote: T) {
  return {
    ...mergeWithUpdate(local, remote),
    serverConfigSnapshot: local.serverConfigSnapshot,
  };
}

export function getLocalAppState() {
  const appState = Object.fromEntries(
    Object.entries(LocalStateGetters).map(([key, getter]) => {
      return [key, cloneSyncState(getter())];
    }),
  ) as AppState;

  return appState;
}

export function setLocalAppState(appState: AppState) {
  const deployment = useAppConfig.getState().serverConfigSnapshot;
  const liveChat = useChatStore.getState();
  const liveSessions = new Map(
    liveChat.sessions.map((session) => [session.id, session]),
  );
  if (liveChat.temporarySession) {
    liveSessions.set(liveChat.temporarySession.id, liveChat.temporarySession);
  }
  // Sync/import already prefer local messages with the same ID. Keep their
  // live identities for in-flight callbacks, while leaving the backup detached.
  const restoreSession = (snapshot: ChatSession) => {
    restoreOpenAIReasoningContext(snapshot.mask.modelConfig);
    const current = liveSessions.get(snapshot.id);
    if (!current) {
      recoverInterruptedStreams(snapshot);
      return snapshot;
    }
    const messages = new Map(
      current.messages.map((message) => [message.id, message]),
    );
    Object.assign(current, {
      ...snapshot,
      // JSON drops undefined fields, including the index on an explicit restore.
      clearContextIndex: snapshot.clearContextIndex,
      deletedClearedMessageIds: snapshot.deletedClearedMessageIds,
      memorySourceHash: snapshot.memorySourceHash,
      messages: snapshot.messages.map(
        (message) => messages.get(message.id) ?? message,
      ),
    });
    recoverInterruptedStreams(current);
    return current;
  };
  const chat = cloneSyncState(appState[StoreKey.Chat]);
  const config = appState[StoreKey.Config];
  const modelConfig = { ...config.modelConfig };
  restoreOpenAIReasoningContext(modelConfig);
  const restoredState = {
    ...appState,
    [StoreKey.Config]: { ...config, modelConfig },
    [StoreKey.Chat]: {
      ...chat,
      sessions: chat.sessions.map(restoreSession),
      temporarySession: chat.temporarySession
        ? restoreSession(chat.temporarySession)
        : undefined,
    },
  };
  Object.entries(LocalStateSetters).forEach(([key, setter]) => {
    setter(restoredState[key as keyof AppState]);
  });
  if (deployment) applyPublicAppConfig(deployment);
}

export function mergeAppState(localState: AppState, remoteState: AppState) {
  Object.keys(localState).forEach(<T extends keyof AppState>(k: string) => {
    const key = k as T;
    const localStoreState = localState[key];
    const remoteStoreState = remoteState?.[key];
    if (!remoteStoreState) return;
    (localState as any)[key] = MergeStates[key](
      localStoreState as any,
      remoteStoreState as any,
    );
  });

  return localState;
}

/**
 * Merge state with `lastUpdateTime`, older state will be override
 */
export function mergeWithUpdate<T extends { lastUpdateTime?: number }>(
  localState: T,
  remoteState: T,
) {
  const localUpdateTime = localState.lastUpdateTime ?? 0;
  const remoteUpdateTime = remoteState.lastUpdateTime ?? 0;

  if (localUpdateTime < remoteUpdateTime) {
    return mergePreferredSyncValue(localState, remoteState);
  } else {
    return mergePreferredSyncValue(remoteState, localState);
  }
}
