import { restoreOpenAIReasoningContext } from "./openai-responses";
import {
  ChatControllerPool,
  recoverInterruptedStreams,
} from "../client/controller";
import {
  hasClosedResponsesFunctionTrace,
  hasToolTrace,
} from "./rolling-history";
import type { ChatMessage } from "../store/chat-types";
import { stripRetiredBuiltinContext } from "../masks/migration";
import {
  resolveContextBoundary,
  invalidateHistorySummary,
} from "./context-boundary";
import { ChatSession, useChatStore } from "../store/chat";
import { applyPublicAppConfig, useAccessStore } from "../store/access";
import { useAppConfig } from "../store/config";
import { type Mask, useMaskStore } from "../store/mask";
import { SearchService, usePromptStore } from "../store/prompt";
import { StoreKey } from "../constant";
import { migrateCustomInstructionPreference } from "./custom-instruction-preference";
import type { ModelConfigMeta } from "./public-app-config";
import { MODEL_CONFIG_FIELDS } from "./server-model-defaults";
import { DEFAULT_CONTEXT_BUDGET_TOKENS } from "./context-budget";
import { getCreationImages } from "./image-creation";
import { isOpenAIImageGenerationModel } from "./openai-image";
import { type BackupImages, localizeCacheReferences } from "./backup-images";

function cloneSyncState<T>(value: T): T {
  // Keep the copy detached without building a second full backup string on modern browsers.
  if (typeof structuredClone === "function") return structuredClone(value);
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
  [StoreKey.Config]: useAppConfig.setState,
  [StoreKey.Mask]: useMaskStore.setState,
  [StoreKey.Prompt]: usePromptStore.setState,
} as const;

const LocalStateGetters = {
  [StoreKey.Chat]: () => getNonFunctionFileds(useChatStore.getState()),
  [StoreKey.Access]: () => ({
    serverConfigSnapshot: useAccessStore.getState().serverConfigSnapshot,
  }),
  [StoreKey.Config]: () => {
    const { realtimeConfig, ...config } = getNonFunctionFileds(
      useAppConfig.getState(),
    );
    return config;
  },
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

function validateImageSelection(session: ChatSession) {
  const state = session.imageCreation;
  if (!state?.activeVersionId) return;
  const selected = getCreationImages(session).find(
    (message) => message.id === state.activeVersionId,
  );
  if (
    !selected ||
    (selected.imageVersion && selected.imageVersion.taskId !== state.taskId)
  ) {
    // An explicit empty choice prevents fallback to an unrelated older image.
    session.imageCreation = { taskId: state.taskId };
  }
}

// Recovery marks both halves of an interrupted turn as errors. Real failures,
// cancellations and planning decisions carry an imageIssue and remain local.
function imageCompletions(local: ChatSession, incoming: ChatSession) {
  const updates = new Map<string, ChatMessage>();
  let owned = false;
  let remote: Map<string, ChatMessage> | undefined;
  let requests: Map<string, ChatMessage> | undefined;
  for (const message of local.messages) {
    if (
      message.role !== "assistant" ||
      !(message.streaming || message.isError) ||
      !isOpenAIImageGenerationModel(message.model)
    )
      continue;
    if (
      ChatControllerPool.controllers[
        ChatControllerPool.key(local.id, message.id)
      ]
    ) {
      owned = true;
      continue;
    }
    if (
      !message.replyTo ||
      message.imageIssue ||
      message.imagePlaceholder === false ||
      typeof message.content !== "string" ||
      hasToolTrace(message)
    )
      continue;
    remote ??= new Map(incoming.messages.map((m) => [m.id, m]));
    const next = remote.get(message.id);
    const version = next?.imageVersion;
    const previous = message.imageVersion;
    if (
      !next ||
      next.replyTo !== message.replyTo ||
      next.model !== message.model ||
      !version?.taskId ||
      version.model !== message.model ||
      (previous &&
        (previous.model !== version.model ||
          previous.taskId !== version.taskId ||
          previous.parentVersionId !== version.parentVersionId ||
          previous.originalPrompt !== version.originalPrompt ||
          previous.providerName !== version.providerName)) ||
      !getCreationImages({ messages: [next] }).length ||
      hasToolTrace(next)
    )
      continue;

    requests ??= new Map(local.messages.map((m) => [m.id, m]));
    const user = requests.get(message.replyTo);
    const source = remote.get(message.replyTo);
    if (
      user?.role !== "user" ||
      source?.role !== "user" ||
      source.isError ||
      user.retryOf !== source.retryOf ||
      (user.content !== source.content &&
        JSON.stringify(user.content) !== JSON.stringify(source.content))
    )
      continue;
    updates.set(next.id, cloneSyncState(next));
    if (user.isError) updates.set(user.id, { ...user, isError: false });
  }
  return { updates, owned };
}

function toolProgress(message: ChatMessage) {
  const calls = new Set<string>();
  const confirmed = new Set<string>();
  for (const item of message.openaiResponsesOutput ?? []) {
    if (!isPlainSyncObject(item) || typeof item.call_id !== "string") continue;
    if (item.type === "function_call") calls.add(item.call_id);
    if (item.type !== "function_call_output" || typeof item.output !== "string")
      continue;
    // Unknown placeholders close the wire trace but are not actual results.
    if (
      !/^\{"error":\{"type":"tool_(outcome_unknown|interrupted)"/.test(
        item.output,
      )
    )
      confirmed.add(item.call_id);
  }
  return { calls, confirmed };
}

// A receiving device may have closed an early streaming placeholder before
// the source device sent the checkpoint. Apply the same ordering to the
// detached backup and the live store so the next upload cannot undo it.
function mergeToolProgress(
  local: ChatMessage,
  incoming: ChatMessage,
): ChatMessage {
  if (local.role !== incoming.role) return local;
  if (local.role === "user") {
    if (!incoming.toolRetryBlocked) return local;
    if (!local.toolRetryBlocked || (local.isError && !incoming.isError)) {
      return {
        ...local,
        toolRetryBlocked: true,
        isError: !!local.isError && !!incoming.isError,
      };
    }
    return local;
  }
  if (
    local.role !== "assistant" ||
    (local.replyTo && incoming.replyTo && local.replyTo !== incoming.replyTo) ||
    !hasClosedResponsesFunctionTrace(incoming)
  )
    return local;

  const completed = (m: ChatMessage) =>
    !m.streaming &&
    !m.isError &&
    !m.openaiResponsesRecoveryPending &&
    !!(m.content?.length || m.openaiResponseId);
  if (completed(local)) return local;
  if (hasClosedResponsesFunctionTrace(local)) {
    const before = toolProgress(local);
    const next = toolProgress(incoming);
    if (
      [...before.calls].some((id) => !next.calls.has(id)) ||
      [...before.confirmed].some((id) => !next.confirmed.has(id))
    )
      return local;
    const advances =
      next.calls.size > before.calls.size ||
      next.confirmed.size > before.confirmed.size;
    if (
      !advances &&
      !completed(incoming) &&
      !(
        local.openaiResponsesRecoveryPending &&
        incoming.openaiResponsesRecoveryPending === false
      )
    )
      return local;
  }
  return cloneSyncState(incoming);
}

// we merge remote state to local state
const MergeStates: StateMerger = {
  [StoreKey.Chat]: (localState, remoteState) => {
    const nextState = cloneSyncState(localState);
    const selectedSessionId =
      nextState.currentSessionIndex >= 0
        ? nextState.sessions[nextState.currentSessionIndex]?.id
        : undefined;
    // merge sessions
    const localSessions: Record<string, ChatSession> = Object.create(null);
    nextState.sessions.forEach((s) => (localSessions[s.id] = s));

    (remoteState.sessions ?? []).forEach((remoteSession) => {
      // skip empty chats
      if (remoteSession.messages.length === 0) return;

      const localSession = localSessions[remoteSession.id];
      if (!localSession) {
        // if remote session is new, just merge it
        const detachedSession = cloneSyncState(remoteSession);
        detachedSession.mask = portableMask(
          stripRetiredBuiltinContext(detachedSession.mask),
        );
        validateImageSelection(detachedSession);
        nextState.sessions.push(detachedSession);
        localSessions[detachedSession.id] = detachedSession;
      } else {
        const boundary = resolveContextBoundary(localSession, remoteSession);
        const { updates, owned } = imageCompletions(
          localSession,
          remoteSession,
        );
        const selected = remoteSession.imageCreation?.activeVersionId;
        const completed = selected
          ? updates.get(selected)?.imageVersion
          : undefined;
        if (
          !owned &&
          (!localSession.imageCreation ||
            (completed &&
              remoteSession.imageCreation?.taskId === completed.taskId &&
              localSession.imageCreation.taskId === completed.taskId &&
              localSession.imageCreation.activeVersionId ===
                completed.parentVersionId)) &&
          remoteSession.imageCreation &&
          (remoteSession.contextBoundaryVersion ?? 0) >=
            (localSession.contextBoundaryVersion ?? 0)
        ) {
          localSession.imageCreation = cloneSyncState(
            remoteSession.imageCreation,
          );
        }
        const originalClear = localSession.clearContextIndex;
        const oldPrefix = localSession.messages.slice(
          0,
          localSession.lastSummarizeIndex,
        );
        const positions = new Map(
          localSession.messages.map((m, i) => [m.id, i]),
        );
        remoteSession.messages.forEach((m) => {
          const index = positions.get(m.id);
          if (index === undefined) {
            positions.set(m.id, localSession.messages.length);
            localSession.messages.push(cloneSyncState(m));
          } else {
            localSession.messages[index] = mergeToolProgress(
              updates.get(m.id) ?? localSession.messages[index],
              m,
            );
          }
        });

        // A late image can finish after another device has already answered
        // the next question. Sort with its request on either side of sync,
        // retaining the actual completion date and the clear boundary.
        const order = localSession.messages.map((message, index) => {
          const cleared = boundary.clearedIds.has(message.id);
          const parent =
            message.role === "assistant" &&
            message.imageVersion &&
            message.replyTo
              ? positions.get(message.replyTo)
              : undefined;
          const anchor =
            parent !== undefined &&
            localSession.messages[parent].role === "user" &&
            boundary.clearedIds.has(localSession.messages[parent].id) ===
              cleared
              ? parent
              : index;
          return {
            message,
            anchor,
            cleared,
            time: new Date(localSession.messages[anchor].date).getTime(),
            isReply: index !== anchor,
          };
        });
        order.sort(
          (a, b) =>
            a.time - b.time ||
            Number(b.cleared) - Number(a.cleared) ||
            a.anchor - b.anchor ||
            Number(a.isReply) - Number(b.isReply),
        );
        localSession.messages = order.map(({ message }) => message);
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
        validateImageSelection(localSession);
        if (
          localSession.memoryPrompt &&
          (localSession.clearContextIndex !== originalClear ||
            oldPrefix.some(
              (message, index) => message !== localSession.messages[index],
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
        ...portableMasks(remoteState.masks),
        ...localState.masks,
      },
    };
  },
  [StoreKey.Config]: (local, remote) => {
    const current = migrateSyncedPreferences(local);
    // Legacy snapshots inform preference migration only. They never replace
    // this deployment's catalogue, policy, credentials or validation state.
    const incoming = portablePreferences(migrateSyncedPreferences(remote));
    return mergeWithUpdate(current, { ...current, ...incoming });
  },
  [StoreKey.Access]: (local) => local,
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

function pickFields<T extends object, K extends keyof T>(
  source: T,
  fields: readonly K[],
): Pick<T, K> {
  const result = {} as Pick<T, K>;
  for (const field of fields) {
    if (Object.hasOwn(source, field)) result[field] = source[field];
  }
  return result;
}

function portableModelConfig(config: Mask["modelConfig"]) {
  return pickFields(config, [
    ...MODEL_CONFIG_FIELDS,
    "top_p",
    "presence_penalty",
    "frequency_penalty",
    "preferredReasoningEffort",
    "preferredReasoningContext",
    "preferredReasoningMode",
    "compressModel",
    "compressProviderName",
    "size",
    "quality",
    "style",
    "background",
    "output_format",
    "output_compression",
    "moderation",
  ]);
}

function portableMask(mask: Mask): Mask {
  return {
    ...pickFields(mask, [
      "id",
      "createdAt",
      "avatar",
      "name",
      "hideContext",
      "context",
      "syncGlobalConfig",
      "modelConfigMeta",
      "lang",
      "builtin",
      "enableArtifacts",
      "enableCodeFold",
    ]),
    // Tool grants are local. An imported preset cannot opt into installed tools.
    plugin: [],
    modelConfig: portableModelConfig(mask.modelConfig),
  };
}

function portableMasks(masks: Record<string, Mask>) {
  return Object.fromEntries(
    Object.entries(masks).map(([id, mask]) => [id, portableMask(mask)]),
  );
}

function portablePreferences(config: AppState[StoreKey.Config]) {
  const preferences = pickFields(config, [
    "lastUpdateTime",
    "submitKey",
    "avatar",
    "fontSize",
    "fontFamily",
    "theme",
    "tightBorder",
    "sendPreviewBubble",
    "enableAutoGenerateTitle",
    "sidebarWidth",
    "enableArtifacts",
    "enableCodeFold",
    "enableCustomInstructions",
    "customInstructionsOverride",
    "dontShowMaskSplashScreen",
    "hideBuiltinMasks",
    "enableModelSearch",
    "enableThemeChange",
    "enablePromptHints",
    "enableClearContext",
    "enableShortcuts",
    "imagePromptOptimization",
    "webSearchMode",
  ]);
  return {
    ...preferences,
    ...(config.modelConfig && {
      modelConfig: portableModelConfig(config.modelConfig),
    }),
    ...(config.modelConfigMeta && {
      modelConfigMeta: pickFields(config.modelConfigMeta, MODEL_CONFIG_FIELDS),
    }),
    ...(config.ttsConfig && {
      ttsConfig: pickFields(config.ttsConfig, [
        "enable",
        "autoplay",
        "engine",
        "model",
        "voice",
        "speed",
      ]),
    }),
  };
}

// Local exports and both cloud providers share the same portable format.
export function serializeBackup(state: AppState, imageAssets?: BackupImages) {
  return JSON.stringify({
    [StoreKey.Chat]: {
      sessions: state[StoreKey.Chat].sessions.map((session) => ({
        ...session,
        mask: portableMask(session.mask),
      })),
    },
    [StoreKey.Config]: portablePreferences(state[StoreKey.Config]),
    [StoreKey.Mask]: { masks: portableMasks(state[StoreKey.Mask].masks) },
    [StoreKey.Prompt]: { prompts: state[StoreKey.Prompt].prompts },
    imageAssets,
  });
}

export function parseBackup(
  raw: string,
): Partial<AppState> & { imageAssets?: BackupImages } {
  const state = JSON.parse(raw);
  const sessions = state?.[StoreKey.Chat]?.sessions;
  if (
    !Array.isArray(sessions) ||
    sessions.some(
      (session) =>
        !session?.id ||
        !Array.isArray(session.messages) ||
        !isPlainSyncObject(session.mask?.modelConfig),
    ) ||
    (StoreKey.Config in state && !isPlainSyncObject(state[StoreKey.Config])) ||
    (StoreKey.Mask in state &&
      !isPlainSyncObject(state[StoreKey.Mask]?.masks)) ||
    (StoreKey.Prompt in state &&
      !isPlainSyncObject(state[StoreKey.Prompt]?.prompts))
  ) {
    throw new Error("Invalid backup");
  }
  return state;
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
    validateImageSelection(snapshot);
    const current = liveSessions.get(snapshot.id);
    if (!current) {
      recoverInterruptedStreams(snapshot);
      return snapshot;
    }
    const messages = new Map(
      current.messages.map((message) => [message.id, message]),
    );
    const { updates, owned } = imageCompletions(current, snapshot);
    Object.assign(current, {
      ...snapshot,
      // JSON drops undefined fields, including the index on an explicit restore.
      clearContextIndex: snapshot.clearContextIndex,
      deletedClearedMessageIds: snapshot.deletedClearedMessageIds,
      memorySourceHash: snapshot.memorySourceHash,
      imageCreation:
        owned ||
        (current.imageCreation?.taskId === snapshot.imageCreation?.taskId &&
          current.imageCreation?.activeVersionId ===
            snapshot.imageCreation?.activeVersionId)
          ? current.imageCreation
          : snapshot.imageCreation,
      messages: snapshot.messages.map((message) => {
        const local = updates.get(message.id) ?? messages.get(message.id);
        if (!local) return message;
        // Preserve the exact object held by a live callback. The detached
        // upload still carries the most complete known record.
        if (
          local.role === "assistant" &&
          ChatControllerPool.controllers[
            ChatControllerPool.key(snapshot.id, local.id)
          ]
        )
          return local;
        return mergeToolProgress(local, message);
      }),
    });
    recoverInterruptedStreams(current);
    validateImageSelection(current);
    return current;
  };
  const chat = cloneSyncState(appState[StoreKey.Chat]);
  const config = appState[StoreKey.Config];
  const modelConfig = { ...config.modelConfig };
  restoreOpenAIReasoningContext(modelConfig);
  const restoredState = {
    ...appState,
    [StoreKey.Config]: portablePreferences({ ...config, modelConfig }),
    [StoreKey.Chat]: {
      ...chat,
      sessions: chat.sessions.map(restoreSession),
      temporarySession: chat.temporarySession
        ? restoreSession(chat.temporarySession)
        : undefined,
    },
  };
  // An existing local message can win a merge after an old cloud backup was
  // restored. Rebind that live object's cache URL to its restored original too.
  localizeCacheReferences(restoredState);
  Object.entries(LocalStateSetters).forEach(([key, setter]) => {
    setter(restoredState[key as keyof typeof LocalStateSetters]);
  });
  if (SearchService?.ready) {
    SearchService.userEngine.setCollection(
      Object.values(restoredState[StoreKey.Prompt].prompts),
    );
  }
  if (deployment) applyPublicAppConfig(deployment);
}

export function mergeAppState(
  localState: AppState,
  remoteState: Partial<AppState>,
) {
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
