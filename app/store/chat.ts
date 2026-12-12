// @ts-nocheck
import {
  getMessageImages,
  getMessageTextContent,
  trimTopic,
  getMessageTextContentWithoutThinking,
  safeLocalStorage,
} from "../utils";
import {
  getOpenAIImageGenerationProgressContent,
  isOpenAIImageGenerationModelConfig,
} from "../utils/openai-image";

import {
  indexedDBStorage,
  rawIndexedDBStorage,
} from "@/app/utils/indexedDB-storage";
import { nanoid } from "nanoid";
import {
  type ImageCreationState,
  type ImageTurnOptions,
  prepareImageTurn,
  resolveImageRetry,
  resolveImagePrompt,
  forkImageState,
  imageTitle,
  imageParameters,
  imageCopy,
  ImagePreparationError,
} from "../utils/image-creation";
import type { MultimodalContent } from "../client/types";
import type { ClientApi } from "../client/api";
import {
  DEFAULT_TOPIC,
  type ChatMessage,
  type ChatMessageTool,
} from "./chat-types";
export {
  DEFAULT_TOPIC,
  type ChatMessage,
  type ChatMessageTool,
} from "./chat-types";
import {
  ChatControllerPool,
  recoverInterruptedStreams,
} from "../client/controller";
import {
  showConfirm,
  showModal,
  showToast,
} from "../components/ui-lib-actions";
import { deepClone } from "../utils/clone";
import {
  DEFAULT_INPUT_TEMPLATE,
  DEFAULT_MODELS,
  DEFAULT_SYSTEM_TEMPLATE,
  KnowledgeCutOffDate,
  StoreKey,
  ServiceProvider,
  MCP_SYSTEM_TEMPLATE,
  MCP_TOOLS_TEMPLATE,
} from "../constant";
import Locale, { getLang } from "../locales";
import { prettyObject } from "../utils/format";
import { createPersistStore } from "../utils/store";
import { estimateTokenLength } from "../utils/token";
import { ATTACHMENT_WIRE_HEADER_PATTERN } from "../utils/attachment-wire";
import {
  getEnabledCustomInstructions,
  ModelConfig,
  useAppConfig,
} from "./config";
import { createEmptyMask, Mask, useMaskStore } from "./mask";
import {
  executeMcpAction,
  getAllTools,
  getMcpChatServerStates,
  initializeMcpSystem,
  isMcpEnabled,
} from "../mcp/actions";
import { extractMcpJson, hasMcpJsonStart, isMcpJson } from "../mcp/utils";
import {
  formatFailedMcpRequestForChat,
  formatMcpToolResultForChat,
} from "../mcp/display";
import { registerChatStore } from "./chat-state-link";
import { applyHistoryEdit } from "../utils/context-boundary";
import {
  restoreOpenAIReasoningContext,
  getOpenAIWebSearchMode,
  getOpenAIResponsesModelCapabilities,
  isOpenAIResponsesAdvancedModelConfig,
} from "../utils/openai-responses";
import {
  createOpenAIHistoryMeter,
  openAIHistoryScope,
  selectOpenAIAllTurnsHistory,
  OpenAIResponsesFixedInputContextLimitError,
  OpenAIResponsesRecoveryContextLimitError,
} from "../utils/openai-history";
import {
  estimateOpenAIContextTokens,
  getEffectiveOpenAIInputBudget,
  historyModePreference,
  resolveOpenAIContextBudget,
} from "../utils/context-budget";
import {
  estimateHistoryMessage,
  hasClosedResponsesFunctionTrace,
  includeInHistory,
  isToolRetryBlocked,
  getHistoryTurns,
  selectBudgetedTurns,
  summarySourceHash,
} from "../utils/rolling-history";
export { hasClosedResponsesFunctionTrace } from "../utils/rolling-history";
import { summarizeCrossModelToolResults } from "../client/platforms/openai-responses-builder";
import { createTrailingThrottledJSONStorage } from "../utils/chat-persist-storage";
import {
  createStreamUpdateCoalescer,
  getStreamUpdateInterval,
} from "../utils/stream-update-coalescer";
import { resolveSummaryRequestConfig } from "../utils/summary-request";
import { useAccessStore } from "./access";
import { collectModelsWithDefaultModelAndPolicy } from "../utils/model";
import { getPublicUpstreamErrorMessage } from "../utils/public-error";
import {
  migrateLegacyBuiltinMask,
  stripRetiredBuiltinContext,
} from "../masks/migration";

const localStorage = safeLocalStorage();
const chatPersistStorage = createTrailingThrottledJSONStorage<any>(
  rawIndexedDBStorage,
  {
    intervalMs: 1000,
    shouldPersist: (value) => value.state?._hasHydrated === true,
    onError: () => {
      console.error("[Chat] failed to persist conversation state");
      showToast(Locale.Chat.PersistenceFailed);
    },
  },
);
const CHAT_PERSIST_SEMANTIC_DEADLINE_MS = 250;
const MCP_REINITIALIZATION_COOLDOWN_MS = 30_000;

function flushChatPersistence() {
  chatPersistStorage.scheduleFlush(
    StoreKey.Chat,
    CHAT_PERSIST_SEMANTIC_DEADLINE_MS,
  );
}

function flushChatPersistenceNow() {
  void chatPersistStorage.flushNow(StoreKey.Chat).catch(() => {
    console.error("[Chat] failed to flush persisted state");
  });
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushChatPersistenceNow);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushChatPersistenceNow();
    }
  });
}

export function createMessage(override: Partial<ChatMessage>): ChatMessage {
  return {
    id: nanoid(),
    date: new Date().toLocaleString(),
    role: "user",
    content: "",
    ...override,
  };
}

export interface ChatStat {
  tokenCount: number;
  wordCount: number;
  charCount: number;
}

export interface ChatSession {
  pinned?: boolean;
  archived?: boolean;
  imageCreation?: ImageCreationState;
  id: string;
  topic: string;

  memoryPrompt: string;
  customInstructions?: string;
  messages: ChatMessage[];
  stat: ChatStat;
  lastUpdate: number;
  lastSummarizeIndex: number;
  memorySourceHash?: string;
  clearContextIndex?: number;
  contextBoundaryVersion?: number;
  deletedClearedMessageIds?: string[];

  mask: Mask;
}

export const BOT_HELLO: ChatMessage = createMessage({
  role: "assistant",
  content: Locale.Store.BotHello,
});

function getCurrentCustomInstructions() {
  return getEnabledCustomInstructions(useAppConfig.getState()) || undefined;
}

function refreshEmptySessionCustomInstructions(session: ChatSession) {
  if (session.messages.length === 0) {
    session.customInstructions = getCurrentCustomInstructions();
  }
}

function createEmptySession(): ChatSession {
  return {
    id: nanoid(),
    topic: DEFAULT_TOPIC,
    memoryPrompt: "",
    customInstructions: getCurrentCustomInstructions(),
    messages: [],
    stat: {
      tokenCount: 0,
      wordCount: 0,
      charCount: 0,
    },
    lastUpdate: Date.now(),
    lastSummarizeIndex: 0,

    mask: createEmptyMask(),
  };
}

const TEMPORARY_SESSION_INDEX = -1;

function isSavedSession(session: ChatSession) {
  return session.messages.length > 0;
}

function pruneEmptySessions(sessions: ChatSession[]) {
  return sessions.filter(isSavedSession);
}

function createSession(mask?: Mask): ChatSession {
  const session = createEmptySession();

  if (mask) {
    const config = useAppConfig.getState();
    const globalModelConfig = config.modelConfig;

    const local = mask.modelConfig;
    const modelConfig = { ...globalModelConfig, ...local };
    const modelConfigMeta = {
      ...config.modelConfigMeta,
      ...mask.modelConfigMeta,
    };
    // A projected global preference belongs to its original field. Never
    // attach it to an independently chosen value from a saved preset.
    if (local.reasoningContext !== undefined)
      modelConfig.preferredReasoningContext = local.preferredReasoningContext;
    if (local.reasoningMode !== undefined)
      modelConfig.preferredReasoningMode = local.preferredReasoningMode;
    if (local.reasoningEffort !== undefined)
      modelConfig.preferredReasoningEffort = local.preferredReasoningEffort;
    if (!mask.syncGlobalConfig) {
      const preference = historyModePreference(local, mask.modelConfigMeta);
      if (preference) {
        modelConfig.historyMode = preference;
        modelConfigMeta.historyMode = mask.modelConfigMeta?.historyMode;
      }
      // Old independent masks have values but no field provenance. Let
      // configuration reconciliation infer their origin on the next load.
      for (const field of [
        "historyMessageCount",
        "reasoningEffort",
        "reasoningMode",
        "reasoningContext",
      ] as const) {
        if (
          local[field] !== undefined &&
          !mask.modelConfigMeta?.[field] &&
          !modelConfigMeta[field]?.locked
        )
          delete modelConfigMeta[field];
      }
    }
    session.mask = { ...mask, modelConfig, modelConfigMeta };
    restoreOpenAIReasoningContext(session.mask.modelConfig);
    session.topic = mask.name;
  }

  return session;
}

function countMessages(msgs: ChatMessage[]) {
  return msgs.reduce(
    (pre, cur) => pre + estimateTokenLength(getMessageTextContent(cur)),
    0,
  );
}

function getSessionContextBudget(session: ChatSession) {
  return resolveOpenAIContextBudget(
    session.mask.modelConfig,
    session.mask.modelConfigMeta,
    useAppConfig.getState().serverConfigSnapshot?.defaults.contextBudgetTokens,
  );
}

function getRequestInputLimit(config: ModelConfig, budget: number) {
  if (budget) return budget;
  if (isOpenAIResponsesAdvancedModelConfig(config))
    return getOpenAIResponsesModelCapabilities(config.model)?.maxInputTokens;
}

function getSummaryCursor(
  session: ChatSession,
  requireCoverage = false,
  continuingMcp = false,
) {
  const clear = session.clearContextIndex ?? 0;
  const end = session.lastSummarizeIndex;
  if (!session.memoryPrompt || end <= clear || end > session.messages.length)
    return clear;
  // Older releases sometimes advanced to the end after summarizing only a
  // suffix. Rebuild token-mode history from the available transcript.
  if (requireCoverage && !session.memorySourceHash) return clear;
  // Old summary cursors could point between an MCP call and its result.
  if (
    session.messages[end]?.isMcpResponse ||
    (continuingMcp && end === session.messages.length)
  )
    return clear;
  // Older clients could summarize over another model's pending tool result.
  if (
    session.messages
      .slice(clear, end)
      .some((m) => m.streaming || m.openaiResponsesRecoveryPending)
  )
    return clear;
  if (
    session.memorySourceHash &&
    session.memorySourceHash !== summarySourceHash(session.messages, clear, end)
  )
    return clear;
  return end;
}

function toSummaryMessage(msg: ChatMessage): ChatMessage {
  // A summary is a fresh text task. Feed tool outcomes as historical data and
  // omit response IDs, encrypted reasoning and executable tool calls.
  const content =
    msg.role === "assistant"
      ? [
          getMessageTextContentWithoutThinking(msg),
          summarizeCrossModelToolResults(msg),
        ]
          .filter(Boolean)
          .join("\n\n")
      : getMessageTextContent(msg);
  return {
    id: msg.id,
    role: msg.isMcpResponse ? "assistant" : msg.role,
    content,
    date: msg.date,
  };
}

function getTitleMessages(session: ChatSession): ChatMessage[] {
  // A title can use a different provider. Never send raw tools or attachments
  // simply to name a conversation, even when the summary is disabled.
  const messages: ChatMessage[] = [];
  const clear = session.clearContextIndex ?? 0;
  const count = Math.min(
    4,
    Math.max(1, session.mask.modelConfig.historyMessageCount),
  );
  for (
    let i = session.messages.length - 1;
    i >= clear && messages.length < count;
    i--
  ) {
    const msg = session.messages[i];
    if (
      msg.isError ||
      msg.streaming ||
      msg.isMcpResponse ||
      msg.role === "system"
    )
      continue;
    const text =
      msg.role === "user"
        ? getMessageTextContent(msg).split(ATTACHMENT_WIRE_HEADER_PATTERN, 1)[0]
        : getMessageTextContentWithoutThinking(msg);
    if (
      !text.trim() ||
      text.includes("```json:mcp") ||
      text.includes("data:image/")
    )
      continue;
    messages.unshift({
      id: msg.id,
      role: msg.role,
      date: "",
      content: text.slice(0, 512),
    });
  }
  return messages;
}

async function getSummaryClient(session: ChatSession, imageBrief = false) {
  const config = useAppConfig.getState();
  const access = useAccessStore.getState();
  const catalog = collectModelsWithDefaultModelAndPolicy(
    config.models,
    config.customModels || access.customModels || "",
    access.defaultModel,
    access.allowedModels,
  );
  const {
    model,
    providerName,
    reasoningEffort,
    max_output_tokens,
    reasoningMode,
    reasoningContext,
  } = resolveSummaryRequestConfig({
    targetModelConfig: session.mask.modelConfig,
    fallbackModelConfig: config.modelConfig,
    publicConfig: config.serverConfigSnapshot,
    availableModelRefs: new Set(
      catalog
        .filter((m) => m.available)
        .map((m) => `${m.name}@${m.provider?.providerName}`),
    ),
  });
  if (
    imageBrief &&
    (providerName !== ServiceProvider.OpenAI ||
      !catalog.some(
        (m) =>
          m.available &&
          m.name === model &&
          m.provider?.providerName === providerName,
      ) ||
      isOpenAIImageGenerationModelConfig({ model, providerName }))
  )
    throw Error("No compatible planning model");
  const summaryConfig = {
    ...session.mask.modelConfig,
    model,
    providerName,
    reasoningEffort,
    max_output_tokens,
    reasoningMode: reasoningMode ?? session.mask.modelConfig.reasoningMode,
    reasoningContext:
      reasoningContext ?? session.mask.modelConfig.reasoningContext,
  };
  const { getClientApi } = await import("../client/api");
  return {
    api: getClientApi(providerName as ServiceProvider),
    config: summaryConfig,
  };
}

function fillTemplateWith(
  input: string,
  modelConfig: ModelConfig,
  stableSystemDate = false,
) {
  const cutoff =
    getOpenAIResponsesModelCapabilities(modelConfig.model)?.knowledgeCutoff ??
    KnowledgeCutOffDate[modelConfig.model] ??
    KnowledgeCutOffDate[modelConfig.model.replace(/-\d{4}-\d{2}-\d{2}$/, "")] ??
    KnowledgeCutOffDate.default;
  // Find the model in the DEFAULT_MODELS array that matches the modelConfig.model
  const modelInfo = DEFAULT_MODELS.find((m) => m.name === modelConfig.model);

  var serviceProvider = "OpenAI";
  if (modelInfo) {
    // TODO: auto detect the providerName from the modelConfig.model

    // Directly use the providerName from the modelInfo
    serviceProvider = modelInfo.provider.providerName;
  }

  const now = new Date();
  const vars = {
    ServiceProvider: serviceProvider,
    cutoff,
    model: modelConfig.model,
    time: stableSystemDate
      ? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
          2,
          "0",
        )}-${String(now.getDate()).padStart(2, "0")} (${
          Intl.DateTimeFormat().resolvedOptions().timeZone
        })`
      : now.toString(),
    lang: getLang(),
    input: input,
  };

  let output = modelConfig.template ?? DEFAULT_INPUT_TEMPLATE;

  // remove duplicate
  if (input.startsWith(output)) {
    output = "";
  }

  // must contains {{input}}
  const inputVar = "{{input}}";
  if (!output.includes(inputVar)) {
    output += "\n" + inputVar;
  }

  Object.entries(vars).forEach(([name, value]) => {
    const regex = new RegExp(`{{${name}}}`, "g");
    output = output.replace(regex, value.toString()); // Ensure value is a string
  });

  return output;
}

type McpGrant = {
  key: string;
  prompt: string;
  tools: Map<string, Set<string>>;
};

type ChatTurn = {
  mcpClientIds?: string[];
  pluginIds: string[];
  systemPrompt?: string;
  openaiSearchInput: string;
  grant?: McpGrant;
  mcp?: {
    model: string;
    providerName: string;
    clearIndex: number;
    contextBoundaryVersion?: number;
    messages: ChatMessage[];
  };
};

class ChatContextBudgetError extends Error {
  constructor() {
    super(Locale.Error.ContextBudgetExceeded);
  }
}

// Keep a tool result local when its original destination or grant has changed.
// The user may be looking at another chat. Reveal plain text only on request.
function offerLocalMcpResult(result: string, sent = false, overBudget = false) {
  const prompt = sent
    ? Locale.Mcp.Chat.ResultContinuationFailed
    : Locale.Mcp.Chat.ResultNotForwarded;
  const message = overBudget
    ? `${Locale.Error.ContextBudgetExceeded}\n\n${prompt}`
    : prompt;
  void showConfirm(message).then((view) => {
    if (view)
      showModal({ title: Locale.Mcp.Chat.LocalResult, children: result });
  });
}

function mcpTurnMessage({
  id,
  role,
  date,
  content,
  isMcpResponse,
}: ChatMessage): ChatMessage {
  return {
    id,
    role,
    date,
    content: typeof content === "string" ? content : deepClone(content),
    isMcpResponse,
  };
}

function canContinueMcp(session: ChatSession | undefined, turn: ChatTurn) {
  const { mcp, grant } = turn;
  if (
    !session ||
    !mcp ||
    !grant ||
    !mcpCache.enabled ||
    mcpCache.grants.get(grant.key) !== grant ||
    turn.pluginIds.some((id) => !session.mask.plugin?.includes(id)) ||
    session.mask.modelConfig.model !== mcp.model ||
    session.mask.modelConfig.providerName !== mcp.providerName ||
    session.contextBoundaryVersion !== mcp.contextBoundaryVersion ||
    (session.clearContextIndex ?? 0) !== mcp.clearIndex
  )
    return false;
  const start = session.messages.length - mcp.messages.length;
  return (
    start >= mcp.clearIndex &&
    mcp.messages.every((original, index) => {
      const current = session.messages[start + index];
      return (
        current.id === original.id &&
        current.role === original.role &&
        !!current.isMcpResponse === !!original.isMcpResponse &&
        (current.content === original.content ||
          (Array.isArray(original.content) &&
            JSON.stringify(current.content) ===
              JSON.stringify(original.content)))
      );
    })
  );
}

async function hasMcpAccess(clientId: string, turn: ChatTurn) {
  try {
    if (!(await isMcpEnabled())) {
      mcpCache = createMcpCache();
      return false;
    }
    const server = (await getMcpChatServerStates())[clientId];
    return (
      server?.status === "active" &&
      (turn.mcpClientIds !== undefined || server.chatDefaultEnabled !== false)
    );
  } catch {
    console.error("[MCP] failed to verify tool access");
    return false;
  }
}

function createMcpCache() {
  return {
    enabled: false,
    initialized: false,
    retryAfter: 0,
    grants: new Map<string, McpGrant>(),
  };
}

let mcpCache = createMcpCache();

// 修改getMcpSystemPrompt函数，只包含活跃状态的工具
async function getMcpSystemPrompt(
  forceRefresh = false,
  clientIds?: string[],
): Promise<McpGrant> {
  const scopedClientIds = clientIds?.filter(Boolean).sort();
  const key = JSON.stringify(scopedClientIds ?? null);
  const grants = mcpCache.grants;
  const cached = grants.get(key);
  if (cached && !forceRefresh) return cached;

  const [tools, serverStates] = await Promise.all([
    getAllTools(),
    getMcpChatServerStates(),
  ]);
  const allowedClientIds = scopedClientIds && new Set(scopedClientIds);

  let toolsStr = "";
  const allowedTools = new Map<string, Set<string>>();

  tools.forEach((i) => {
    // 跳过没有工具的客户端
    if (!i.tools) return;
    if (allowedClientIds && !allowedClientIds.has(i.clientId)) return;

    // 检查客户端状态，只包含活跃状态的客户端
    const serverState = serverStates[i.clientId];
    if (serverState && serverState.status === "active") {
      if (!allowedClientIds && serverState.chatDefaultEnabled === false) {
        return;
      }

      allowedTools.set(
        i.clientId,
        new Set(i.tools.tools.map((tool) => tool.name)),
      );
      toolsStr += MCP_TOOLS_TEMPLATE.replace(
        "{{ clientId }}",
        i.clientId,
      ).replace(
        "{{ tools }}",
        i.tools.tools.map((p: object) => JSON.stringify(p, null, 2)).join("\n"),
      );
    }
  });

  // 如果没有活跃的工具，返回空字符串
  let prompt = allowedTools.size
    ? MCP_SYSTEM_TEMPLATE.replace("{{ MCP_TOOLS }}", toolsStr)
    : "";
  if (prompt && scopedClientIds?.length === 1) {
    prompt = prompt.replaceAll("{clientId}", scopedClientIds[0]);
  }

  const grant = { key, prompt, tools: allowedTools };
  grants.set(key, grant);
  return grant;
}

async function checkMcpEnabledAndPreloadPrompt(background = false) {
  const flags = useAppConfig.getState().serverConfigSnapshot?.serverFlags;
  const cache = mcpCache;
  // The public flag can rule MCP out, but only the server can grant access.
  if (flags?.enableMcp === false) {
    if (cache.enabled) mcpCache = createMcpCache();
    return false;
  }
  if (background) return cache.enabled;

  if (!cache.enabled) {
    if (Date.now() < cache.retryAfter) return false;
    try {
      cache.enabled = await isMcpEnabled();
    } catch {
      cache.retryAfter = Date.now() + MCP_REINITIALIZATION_COOLDOWN_MS;
      console.error("[MCP] failed to check availability");
      return false;
    }
    if (!cache.enabled || cache !== mcpCache) return false;
  }

  if (!cache.initialized && Date.now() >= cache.retryAfter) {
    try {
      await initializeMcpSystem();
      cache.initialized = true;
      cache.retryAfter = 0;
    } catch {
      cache.retryAfter = Date.now() + MCP_REINITIALIZATION_COOLDOWN_MS;
      console.error("[MCP] failed to initialize chat tools");
    }

    if (cache !== mcpCache) return false;
    try {
      // A failed server must not hide tools from other clients that initialized.
      await getMcpSystemPrompt(true);
    } catch {
      console.error("[MCP] failed to load available chat tools");
    }
  }

  return cache === mcpCache;
}

// 添加一个函数来重置MCP缓存（当配置变更时使用）
function resetMcpCache() {
  mcpCache = createMcpCache();
  // 立即开始预加载新的系统提示
  return checkMcpEnabledAndPreloadPrompt().catch(() => {
    console.error("[MCP] failed to reset the chat tool cache");
    return false;
  });
}

// Delete only generated originals owned by the removed messages. Wait until the
// undo toast expires and check live forks and saved presets before recycling.
export function releaseRemovedImages(removed: ChatMessage[]) {
  if (typeof caches === "undefined") return;
  const urls = new Set(
    removed
      .filter((m) => m.imageVersion)
      .flatMap(getMessageImages)
      .filter((url) => url.startsWith(location.origin + "/api/cache/")),
  );
  if (!urls.size) return;
  setTimeout(async () => {
    try {
      const fileCache = await caches.open("chatgpt-next-web-file");
      const retain = (messages: ChatMessage[]) => {
        for (const message of messages) {
          if (!urls.size) return;
          for (const url of getMessageImages(message)) urls.delete(url);
        }
      };
      const state = useChatStore.getState();
      for (const s of state.sessions) {
        retain(s.messages);
        retain(s.mask.context);
      }
      if (state.temporarySession) retain(state.temporarySession.mask.context);
      for (const mask of Object.values(useMaskStore.getState().masks))
        retain(mask.context);
      await Promise.all(Array.from(urls, (url) => fileCache.delete(url)));
    } catch {
      console.warn("[Images] Local cache cleanup unavailable");
    }
  }, 6000);
}

const DEFAULT_CHAT_STATE = {
  chatLoadFailed: false,
  sessions: [] as ChatSession[],
  temporarySession: createEmptySession() as ChatSession | undefined,
  currentSessionIndex: TEMPORARY_SESSION_INDEX,
  lastInput: "",
  sessionListRevision: 0,
  messageProjectionRevision: 0,
};

function getSessionListSnapshot(session: ChatSession) {
  return {
    id: session.id,
    topic: session.topic,
    pinned: session.pinned,
    archived: session.archived,
    lastImageVersion: session.messages.at(-1)?.imageVersion,
    lastUpdate: session.lastUpdate,
    messageCount: session.messages.length,
    avatar: session.mask.avatar,
    model: session.mask.modelConfig.model,
  };
}

function hasSessionListSnapshotChanged(
  previous: ReturnType<typeof getSessionListSnapshot>,
  next: ReturnType<typeof getSessionListSnapshot>,
) {
  return Object.keys(previous).some(
    (key) =>
      previous[key as keyof typeof previous] !== next[key as keyof typeof next],
  );
}

export const useChatStore = createPersistStore(
  DEFAULT_CHAT_STATE,
  (set, _get) => {
    function get() {
      return {
        ..._get(),
        ...methods,
      };
    }

    // Key by session ID so overlapping sends and the background pass share one
    // upstream request, including when onUserInput uses a pre-send snapshot.
    const summaryFlights = new Map<string, Promise<boolean>>();

    function findSummarySession(id: string) {
      const { sessions, temporarySession } = _get();
      return temporarySession?.id === id
        ? temporarySession
        : sessions.find((session) => session.id === id);
    }

    function startSummary(
      session: ChatSession,
      start: number,
      end: number,
      client?: Awaited<ReturnType<typeof getSummaryClient>>,
      signal?: AbortSignal,
      maxSummaryTokens?: number,
    ): Promise<boolean> {
      const existing = summaryFlights.get(session.id);
      if (existing) return existing;
      if (signal?.aborted) return Promise.resolve(false);
      const clear = session.clearContextIndex ?? 0;
      const sourceHash = summarySourceHash(session.messages, clear, end);
      const previousMemory = session.memoryPrompt;
      const oldCursor = session.lastSummarizeIndex;
      const boundaryVersion = session.contextBoundaryVersion;
      const live = findSummarySession(session.id);
      if (
        !live ||
        live.contextBoundaryVersion !== boundaryVersion ||
        (live.clearContextIndex ?? 0) !== clear
      )
        return Promise.resolve(false);
      if (
        live.lastSummarizeIndex !== oldCursor ||
        live.memoryPrompt !== previousMemory
      ) {
        return Promise.resolve(live.lastSummarizeIndex > start);
      }
      if (
        live !== session &&
        summarySourceHash(live.messages, clear, end) !== sourceHash
      ) {
        return Promise.resolve(false);
      }
      const summaryMessages = session.messages
        .slice(start, end)
        .filter(includeInHistory)
        .map(toSummaryMessage);
      if (summaryMessages.length === 0) return Promise.resolve(false);
      if (
        previousMemory &&
        (start > clear ||
          (maxSummaryTokens === undefined && oldCursor === 0 && clear === 0))
      ) {
        summaryMessages.unshift({
          role: "assistant",
          content: Locale.Store.Prompt.History(previousMemory),
          date: "",
        } as ChatMessage);
      }
      summaryMessages.push(
        createMessage({
          role: "system",
          content: Locale.Store.Prompt.Summarize,
          date: "",
        }),
      );
      let resolve!: (committed: boolean) => void;
      const done = new Promise<boolean>((r) => {
        resolve = r;
      });
      summaryFlights.set(session.id, done);
      let controller: AbortController | undefined;
      let settled = false;
      const finish = (committed: boolean) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", abort);
        controller?.signal.removeEventListener("abort", cancelled);
        summaryFlights.delete(session.id);
        resolve(committed);
      };
      const cancelled = () => finish(false);
      const abort = () => {
        controller?.abort();
        finish(false);
      };
      signal?.addEventListener("abort", abort, { once: true });

      void (async () => {
        const request = client ?? (await getSummaryClient(session));
        if (settled) return;
        await request.api.llm.chat({
          messages: summaryMessages,
          openaiPurpose: "summary",
          config: { ...request.config, stream: true },
          onController(c) {
            controller = c;
            if (settled || c.signal.aborted) {
              abort();
              return;
            }
            c.signal.addEventListener("abort", cancelled, { once: true });
          },
          onFinish(message, response) {
            if (settled) return;
            const text = getMessageTextContentWithoutThinking({
              role: "assistant",
              content: message,
            });
            if (
              !text ||
              response?.status !== 200 ||
              (maxSummaryTokens !== undefined &&
                estimateOpenAIContextTokens(text) > maxSummaryTokens)
            ) {
              finish(false);
              return;
            }
            let committed = false;
            get().updateTargetSession(session, (live) => {
              if (
                live.contextBoundaryVersion !== boundaryVersion ||
                (live.clearContextIndex ?? 0) !== clear ||
                live.memoryPrompt !== previousMemory ||
                live.lastSummarizeIndex !== oldCursor ||
                !live.mask.modelConfig.sendMemory ||
                (live.mask.modelConfig.historyMessageCount === 0 &&
                  !getSessionContextBudget(live)) ||
                live.messages.length < end ||
                summarySourceHash(live.messages, clear, end) !== sourceHash
              )
                return;
              live.memoryPrompt = text;
              live.lastSummarizeIndex = end;
              live.memorySourceHash = sourceHash;
              committed = true;
            });
            if (committed) flushChatPersistence();
            finish(committed);
          },
          onError() {
            finish(false);
            console.error("[Summarize] request failed");
          },
        });
      })().catch(() => {
        finish(false);
        console.error("[Summarize] request failed");
      });
      return done;
    }

    async function getBudgetedHistory(
      session: ChatSession,
      fixed: ChatMessage[],
      memoryPosition: number,
      pending: ChatMessage | undefined,
      budget: number,
      background: boolean,
      searchInput: string,
      signal?: AbortSignal,
    ): Promise<ChatMessage[]> {
      const { modelConfig } = session.mask;
      const access = useAccessStore.getState();
      const allTurns = modelConfig.reasoningContext === "all_turns";
      const summarize = modelConfig.sendMemory && !allTurns;
      const clear = session.clearContextIndex ?? 0;
      const continuingMcp = !!pending?.isMcpResponse;
      const recovery = session.messages
        .slice(clear)
        .some((m) => m.openaiResponsesRecoveryPending);
      const maxOutput =
        access.openaiMaxOutputTokens ?? modelConfig.max_output_tokens;
      const limit = getEffectiveOpenAIInputBudget(
        modelConfig.model,
        maxOutput,
        budget,
      );
      const webSearchMode = recovery
        ? undefined
        : getOpenAIWebSearchMode(
            searchInput,
            useAppConfig.getState().webSearchMode,
          );
      let functionTools;
      if (
        session.mask.plugin?.length &&
        webSearchMode !== "required" &&
        !recovery
      ) {
        const { usePluginStore } = await import("./plugin");
        const { adaptPluginToolsForResponses } = await import(
          "../client/platforms/openai-responses-tools"
        );
        const [tools, executors] = usePluginStore
          .getState()
          .getAsTools(session.mask.plugin);
        functionTools = adaptPluginToolsForResponses(tools, executors).tools;
      }
      const measure = createOpenAIHistoryMeter(
        {
          modelConfig: {
            ...modelConfig,
            max_output_tokens: maxOutput,
            textVerbosity:
              modelConfig.textVerbosity ?? access.openaiTextVerbosity,
          },
          effortLocked: access.lockedFields?.includes("reasoningEffort"),
          contextBudget: budget,
          truncation: "disabled",
          store:
            modelConfig.store ??
            access.serverConfigSnapshot?.defaults.store ??
            false,
          disabledFeatures: access.serverConfigSnapshot?.openaiDisabledFeatures,
          enableWebSearch: !!webSearchMode,
          webSearchMode,
          functionTools,
        },
        pending,
      );
      let cursor = summarize
        ? getSummaryCursor(session, true, continuingMcp)
        : clear;
      const scope = () =>
        openAIHistoryScope(session.id, clear, summarize ? cursor : 0);
      const fixedTokens = measure(fixed, scope());
      if (fixedTokens > limit) {
        if (background) return [];
        if (allTurns && !continuingMcp)
          throw new OpenAIResponsesFixedInputContextLimitError();
        throw new ChatContextBudgetError();
      }
      let memoryText = session.memoryPrompt;
      let summaryClient:
        | Awaited<ReturnType<typeof getSummaryClient>>
        | undefined;
      for (;;) {
        const memory =
          cursor > clear
            ? ({
                role: "assistant",
                content: Locale.Store.Prompt.History(memoryText),
                date: "",
              } as ChatMessage)
            : undefined;
        const prefix = memory
          ? [
              ...fixed.slice(0, memoryPosition),
              memory,
              ...fixed.slice(memoryPosition),
            ]
          : fixed;
        const turns = getHistoryTurns(session.messages, cursor, continuingMcp);
        const historyTokens = (history: ChatMessage[]) =>
          measure(prefix.concat(history), scope());
        const { total, messages, end } = selectBudgetedTurns(
          turns,
          limit,
          historyTokens,
          summarize,
        );
        if (
          (recovery || continuingMcp) &&
          total > limit &&
          historyTokens(turns.flatMap((t) => (t.pinned ? t.messages : []))) >
            limit
        ) {
          if (background) return [];
          if (continuingMcp) throw new ChatContextBudgetError();
          if (allTurns) throw new OpenAIResponsesRecoveryContextLimitError();
          throw new Error(Locale.Error.ContextRecoveryPending);
        }
        // If a pending tool result blocks compression, retain it and as much
        // recent history as fits. The next successful reply releases the barrier.
        if (summarize && recovery && total > limit && end === undefined) {
          return prefix.concat(
            selectBudgetedTurns(turns, limit, historyTokens, false).messages,
          );
        }
        if (!summarize) return prefix.concat(messages);
        let completeThrough = end;
        let replacedTokens = 0;
        let exceedsSummaryInput = false;
        if (end !== undefined) {
          summaryClient ??= await getSummaryClient(session);
          const summaryCapabilities = isOpenAIResponsesAdvancedModelConfig(
            summaryClient.config,
          )
            ? getOpenAIResponsesModelCapabilities(summaryClient.config.model)
            : undefined;
          // The source being compressed can exceed the ordinary chat budget.
          // Bound it by the selected summary model, reserving its output. Keep
          // the existing conservative limit for models without a known profile.
          const summaryInputLimit = summaryCapabilities
            ? getEffectiveOpenAIInputBudget(
                summaryClient.config.model,
                summaryClient.config.max_output_tokens,
                summaryCapabilities.maxInputTokens,
              )
            : limit;
          // An imported long conversation may require more than one summary.
          // Each summary covers the oldest prefix that fits its own request.
          let summaryTokens =
            estimateOpenAIContextTokens(Locale.Store.Prompt.Summarize) +
            (memory ? estimateHistoryMessage(memory) : 0);
          completeThrough = undefined;
          for (const turn of turns) {
            if (turn.end > end) break;
            summaryTokens += turn.messages.reduce(
              (n, msg) => n + estimateHistoryMessage(toSummaryMessage(msg)),
              0,
            );
            if (summaryTokens > summaryInputLimit) {
              exceedsSummaryInput =
                !!summaryCapabilities && completeThrough === undefined;
              break;
            }
            completeThrough = turn.end;
          }
          if (completeThrough !== undefined) {
            const retained = turns.flatMap((t) =>
              t.end > completeThrough! ? t.messages : [],
            );
            replacedTokens = total - measure(fixed.concat(retained), scope());
          }
        }
        const work =
          completeThrough === undefined
            ? undefined
            : startSummary(
                session,
                cursor,
                completeThrough,
                summaryClient,
                signal,
                Math.min(Math.floor(limit / 2), replacedTokens - 1),
              );
        if (background) return [];
        if (total <= limit) return prefix.concat(messages);
        if (exceedsSummaryInput)
          throw new Error(Locale.Error.ContextSummaryInputExceeded);
        if (!work || !(await work) || signal?.aborted)
          throw new Error(Locale.Error.ContextSummaryFailed);
        const live = findSummarySession(session.id);
        const next = live?.lastSummarizeIndex ?? 0;
        if (
          !live ||
          next <= cursor ||
          next > session.messages.length ||
          live.memorySourceHash !==
            summarySourceHash(session.messages, clear, next)
        )
          throw new Error(Locale.Error.ContextSummaryFailed);
        // The snapshot excludes the pending turn appended to the visible store.
        session.lastSummarizeIndex = next;
        session.memorySourceHash = live.memorySourceHash;
        session.memoryPrompt = memoryText = live.memoryPrompt;
        cursor = next;
      }
    }

    const methods = {
      forkSession() {
        // 获取当前会话
        const currentSession = get().currentSession();
        if (!currentSession) return;
        if (currentSession.messages.length === 0) {
          get().newSession(currentSession.mask);
          return;
        }

        const newSession = createEmptySession();

        newSession.topic = currentSession.topic;
        newSession.customInstructions = currentSession.customInstructions;
        newSession.clearContextIndex = currentSession.clearContextIndex;
        newSession.contextBoundaryVersion =
          currentSession.contextBoundaryVersion;
        newSession.memoryPrompt = currentSession.memoryPrompt;
        newSession.lastSummarizeIndex = currentSession.lastSummarizeIndex;
        newSession.memorySourceHash = currentSession.memorySourceHash;
        // 深拷贝消息
        newSession.messages = currentSession.messages.map((msg) => ({
          ...msg,
          id: nanoid(), // 生成新的消息 ID
        }));
        forkImageState(currentSession, newSession);
        newSession.mask = {
          ...currentSession.mask,
          modelConfig: {
            ...currentSession.mask.modelConfig,
          },
          modelConfigMeta: {
            ...(currentSession.mask.modelConfigMeta ?? {}),
          },
        };

        set((state) => ({
          currentSessionIndex: 0,
          sessions: [newSession, ...state.sessions],
          sessionListRevision: (state.sessionListRevision ?? 0) + 1,
          messageProjectionRevision: (state.messageProjectionRevision ?? 0) + 1,
        }));
      },

      clearSessions() {
        set(() => ({
          sessions: [],
          temporarySession: createEmptySession(),
          currentSessionIndex: TEMPORARY_SESSION_INDEX,
          sessionListRevision: (get().sessionListRevision ?? 0) + 1,
          messageProjectionRevision: (get().messageProjectionRevision ?? 0) + 1,
        }));
      },

      selectSession(index: number) {
        set({
          currentSessionIndex: index,
          temporarySession: undefined,
        });
      },

      moveSession(from: number, to: number) {
        set((state) => {
          const { sessions, currentSessionIndex: oldIndex } = state;

          // move the session
          const newSessions = [...sessions];
          const session = newSessions[from];
          newSessions.splice(from, 1);
          newSessions.splice(to, 0, session);

          // modify current session id
          let newIndex = oldIndex === from ? to : oldIndex;
          if (oldIndex > from && oldIndex <= to) {
            newIndex -= 1;
          } else if (oldIndex < from && oldIndex >= to) {
            newIndex += 1;
          }

          return {
            currentSessionIndex: newIndex,
            sessions: newSessions,
            sessionListRevision: (state.sessionListRevision ?? 0) + 1,
          };
        });
      },

      newSession(mask?: Mask) {
        const session = createSession(mask);
        set((state) => ({
          currentSessionIndex: TEMPORARY_SESSION_INDEX,
          temporarySession: session,
          sessions: pruneEmptySessions(state.sessions),
          sessionListRevision: (state.sessionListRevision ?? 0) + 1,
          messageProjectionRevision: (state.messageProjectionRevision ?? 0) + 1,
        }));
      },

      nextSession(delta: number) {
        const { sessions, currentSessionIndex } = get();
        const visible = sessions
          .map((s, index) => ({ s, index }))
          .filter(({ s }) => !s.archived)
          .sort((a, b) => Number(!!b.s.pinned) - Number(!!a.s.pinned));
        if (!visible.length) {
          get().newSession();
          return;
        }
        const index = visible.findIndex(
          (item) => item.index === currentSessionIndex,
        );
        const next =
          index < 0
            ? delta < 0
              ? visible.length - 1
              : 0
            : (index + delta + visible.length) % visible.length;
        get().selectSession(visible[next].index);
      },

      deleteSession(index: number) {
        if (index === TEMPORARY_SESSION_INDEX) {
          get().newSession();
          return;
        }

        const deletingLastSession = get().sessions.length === 1;
        const deletedSession = get().sessions.at(index);

        if (!deletedSession) return;
        releaseRemovedImages(deletedSession.messages);
        for (const message of deletedSession.messages)
          if (message.streaming)
            ChatControllerPool.stop(deletedSession.id, message.id);

        const sessions = get().sessions.slice();
        sessions.splice(index, 1);

        const currentIndex = get().currentSessionIndex;
        let nextIndex = Math.min(
          currentIndex - Number(index < currentIndex),
          sessions.length - 1,
        );

        if (deletingLastSession) {
          nextIndex = TEMPORARY_SESSION_INDEX;
        }

        set(() => ({
          currentSessionIndex: nextIndex,
          temporarySession: deletingLastSession
            ? createEmptySession()
            : get().temporarySession,
          sessions,
          sessionListRevision: (get().sessionListRevision ?? 0) + 1,
          messageProjectionRevision: (get().messageProjectionRevision ?? 0) + 1,
        }));

        showToast(
          Locale.Home.DeleteToast,
          {
            text: Locale.Home.Revert,
            onClick() {
              set((state) => ({
                sessions: state.sessions.some((s) => s.id === deletedSession.id)
                  ? state.sessions
                  : [
                      ...state.sessions.slice(0, index),
                      deletedSession,
                      ...state.sessions.slice(index),
                    ],
                currentSessionIndex: Math.min(index, state.sessions.length),
                temporarySession: undefined,
                sessionListRevision: (state.sessionListRevision ?? 0) + 1,
                messageProjectionRevision:
                  (state.messageProjectionRevision ?? 0) + 1,
              }));
            },
          },
          5000,
        );
      },

      currentSession() {
        let index = get().currentSessionIndex;
        const sessions = get().sessions;

        if (index === TEMPORARY_SESSION_INDEX) {
          let session = get().temporarySession;
          if (!session) {
            session = createEmptySession();
            set(() => ({ temporarySession: session }));
          }
          return session;
        }

        if (sessions.length === 0) {
          const session = createEmptySession();
          set(() => ({
            currentSessionIndex: TEMPORARY_SESSION_INDEX,
            temporarySession: session,
          }));
          return session;
        }

        if (index < 0 || index >= sessions.length) {
          index = Math.min(sessions.length - 1, Math.max(0, index));
          set(() => ({ currentSessionIndex: index }));
        }

        const session = sessions[index];

        return session;
      },

      ensureCurrentSessionSaved() {
        const session = get().currentSession();
        refreshEmptySessionCustomInstructions(session);

        if (get().currentSessionIndex !== TEMPORARY_SESSION_INDEX) {
          return session;
        }

        set((state) => ({
          currentSessionIndex: 0,
          temporarySession: undefined,
          sessions: [session, ...pruneEmptySessions(state.sessions)],
          sessionListRevision: (state.sessionListRevision ?? 0) + 1,
          messageProjectionRevision: (state.messageProjectionRevision ?? 0) + 1,
        }));

        return session;
      },

      onNewMessage(
        message: ChatMessage,
        targetSession: ChatSession,
        turn?: ChatTurn,
      ) {
        get().updateTargetSession(targetSession, (session) => {
          session.messages = session.messages.concat();
          session.lastUpdate = Date.now();
        });

        get().updateStat(message, targetSession);

        // 使用缓存的MCP状态进行检查
        if (
          mcpCache.enabled &&
          !message.openaiResponsesRecoveryPending &&
          hasMcpJsonStart(getMessageTextContentWithoutThinking(message))
        ) {
          void get().checkMcpJson(message, targetSession, turn);
          // The result has not been received yet. Wait for the final reply
          // before allowing the request and result to enter a summary.
          return;
        }

        void get()
          .summarizeSession(false, targetSession)
          .catch(() => {
            console.error("[Summarize] failed to prepare summary");
          });
      },

      async onUserInput(
        input: string,
        attachImages?: string[],
        isMcpResponse?: boolean,
        options?: {
          mcpClientIds?: string[];
          systemPrompt?: string;
          targetSession?: ChatSession;
          retryOf?: string;
          image?: ImageTurnOptions;
          openaiSearchInput?: string;
          grant?: McpGrant;
          pluginIds?: string[];
          mcp?: ChatTurn["mcp"];
        },
      ) {
        const session =
          options?.targetSession ?? get().ensureCurrentSessionSaved();
        const modelConfig = { ...session.mask.modelConfig };
        const retryIndex = options?.retryOf
          ? session.messages.findIndex((m) => m.id === options.retryOf)
          : session.messages.length;
        if (retryIndex < (session.clearContextIndex ?? 0)) return;
        if (
          options?.retryOf &&
          isToolRetryBlocked(session.messages, retryIndex)
        ) {
          showToast(Locale.Chat.Actions.RetryToolTraceBlocked);
          return;
        }
        const imageOptions = resolveImageRetry(
          session.messages,
          retryIndex,
          options?.image,
        );
        if (imageOptions?.retry) {
          const { model, providerName, parameters } = imageOptions.retry;
          if (
            model !== modelConfig.model ||
            providerName !== modelConfig.providerName
          ) {
            showToast(
              imageCopy(
                "请先切换回生成此图的模型。",
                "Select the original image model first.",
              ),
            );
            return;
          }
          const locked = useAccessStore.getState().lockedFields ?? [];
          for (const [key, value] of Object.entries(
            imageParameters(parameters),
          )) {
            if (
              !locked.includes(key) &&
              !session.mask.modelConfigMeta?.[key]?.locked
            )
              modelConfig[key] = value;
          }
        }
        // Save the same description that the image planner will use, including
        // follow-up answers, without rewriting the original version.
        const content = resolveImagePrompt(input, imageOptions);
        const contextBudget = getSessionContextBudget(session);
        const requestPluginIds = [
          ...(options?.pluginIds ?? session.mask.plugin ?? []),
        ];
        const turn: ChatTurn = {
          mcpClientIds: options?.mcpClientIds?.slice(),
          pluginIds: requestPluginIds,
          systemPrompt: options?.systemPrompt,
          openaiSearchInput: imageOptions
            ? content
            : options?.openaiSearchInput ?? (isMcpResponse ? "" : content),
          grant: options?.grant,
          mcp: options?.mcp,
        };
        const pendingRecoveryMessageIds = new Set(
          session.messages
            .slice(session.clearContextIndex ?? 0, retryIndex)
            .filter((message) => message.openaiResponsesRecoveryPending)
            .map((message) => message.id),
        );
        const openaiResponsesRecoveryPending =
          isOpenAIResponsesAdvancedModelConfig(modelConfig) &&
          pendingRecoveryMessageIds.size > 0;
        const isOpenAIImageGeneration = isOpenAIImageGenerationModelConfig({
          model: modelConfig.model,
          providerName: modelConfig.providerName,
        });

        // MCP Response no need to fill template
        let mContent: string | MultimodalContent[] =
          isMcpResponse || isOpenAIImageGeneration
            ? content
            : fillTemplateWith(content, modelConfig);

        if (!isMcpResponse && attachImages && attachImages.length > 0) {
          mContent = [
            ...(content ? [{ type: "text" as const, text: content }] : []),
            ...attachImages.map((url) => ({
              type: "image_url" as const,
              image_url: { url },
            })),
          ];
        }

        let userMessage: ChatMessage = createMessage({
          role: "user",
          content: mContent,
          ...(imageOptions?.review ? { imagePlanOnly: true } : {}),
          ...(options?.retryOf ? { retryOf: options.retryOf } : {}),
          isMcpResponse,
          ...(!isMcpResponse &&
          turn.openaiSearchInput !==
            getMessageTextContent({ content: mContent, role: "user" })
            ? { openaiSearchInput: turn.openaiSearchInput }
            : {}),
        });

        const botMessage: ChatMessage = createMessage({
          role: "assistant",
          replyTo: userMessage.id,
          content: isOpenAIImageGeneration
            ? getOpenAIImageGenerationProgressContent({
                model: modelConfig.model,
                phase: "preparing",
                copy: Locale.Chat.ImageGeneration.Progress,
              })
            : "",
          streaming: true,
          model: modelConfig.model,
        });

        const promptSession = {
          ...session,
          messages: session.messages.slice(0, retryIndex),
          ...(options?.retryOf
            ? {
                memoryPrompt: "",
                memorySourceHash: undefined,
                lastSummarizeIndex: 0,
              }
            : {}),
          mask: {
            ...session.mask,
            plugin: requestPluginIds,
            context: session.mask.context.slice(),
            modelConfig: { ...modelConfig },
          },
        };
        const messageIndex = session.messages.length + 1;

        // A tool result stays out of persistence and sync until the final
        // destination check after asynchronous request preparation.
        let queued = false;
        const queueMessages = () => {
          get().updateTargetSession(session, (session) => {
            session.messages = session.messages.concat([
              { ...userMessage },
              botMessage,
            ]);
          });
          queued = true;
          flushChatPersistence();
        };

        const requestMessageId = botMessage.id ?? String(messageIndex);
        const preflightController = new AbortController();
        let activeController: AbortController | undefined;
        let activeAbortHandler: (() => void) | undefined;
        let activeAbortFallback: ReturnType<typeof setTimeout> | undefined;
        let requestSettled = false;
        let requestTerminal: "success" | "user-abort" | "error" | undefined;
        let streamUpdateCoalescer:
          | ReturnType<typeof createStreamUpdateCoalescer>
          | undefined;

        const cleanupRequest = () => {
          if (activeAbortFallback !== undefined) {
            clearTimeout(activeAbortFallback);
            activeAbortFallback = undefined;
          }
          preflightController.signal.removeEventListener(
            "abort",
            handlePreflightAbort,
          );
          if (activeController && activeAbortHandler) {
            activeController.signal.removeEventListener(
              "abort",
              activeAbortHandler,
            );
          }
          ChatControllerPool.remove(session.id, requestMessageId);
        };

        const notifyRequestMutation = () => {
          get().updateTargetSession(session, (session) => {
            session.messages = session.messages.concat();
          });
          flushChatPersistence();
        };

        const applyResponseMetadata = (metadata?: any) => {
          if (!metadata) return false;
          let changed = false;
          for (const field of [
            "openaiResponseId",
            "openaiResponseStored",
            "openaiResponsesOutput",
            "openaiResponsesRecoveryPending",
            "openaiContinuation",
          ] as const) {
            if (Object.prototype.hasOwnProperty.call(metadata, field)) {
              botMessage[field] = metadata[field];
              changed = true;
            }
          }
          return changed;
        };

        const settleRequestFailure = (
          error: unknown,
          metadata?: any,
          userAborted = false,
        ) => {
          const metadataChanged = applyResponseMetadata(metadata);
          if (requestSettled) {
            if (metadataChanged) notifyRequestMutation();
            return;
          }
          requestSettled = true;
          requestTerminal = userAborted ? "user-abort" : "error";
          streamUpdateCoalescer?.cancel();
          cleanupRequest();
          if (isMcpResponse)
            offerLocalMcpResult(
              content,
              queued,
              error instanceof ChatContextBudgetError,
            );
          if (!queued) return;

          if (isOpenAIImageGeneration) {
            botMessage.imageIssue = userAborted ? "cancelled" : "failed";
            botMessage.content = userAborted
              ? Locale.Chat.ImageGeneration.Progress.Cancelled
              : error instanceof ImagePreparationError
              ? error.message
              : getPublicUpstreamErrorMessage({
                  fallback: Locale.Chat.ImageGeneration.Failed,
                  detail: error instanceof Error ? error.message : undefined,
                });
          } else if (!userAborted) {
            const detail = error instanceof Error ? error.message : undefined;
            const publicMessage = getPublicUpstreamErrorMessage({
              fallback: Locale.Error.RequestFailed(),
              detail,
            });
            botMessage.content +=
              "\n\n" +
              prettyObject({
                error: true,
                message: publicMessage,
              });
          }
          botMessage.streaming = false;
          userMessage.isError = !userAborted;
          botMessage.isError = !userAborted;
          get().updateTargetSession(session, (session) => {
            const savedUserMessage = session.messages.find(
              (message) => message.id === userMessage.id,
            );
            if (savedUserMessage) {
              savedUserMessage.isError = !userAborted;
            }
            session.messages = session.messages.concat();
          });
          flushChatPersistence();
        };

        function handlePreflightAbort() {
          const reason = preflightController.signal.reason;
          settleRequestFailure(
            reason instanceof Error
              ? reason
              : new DOMException("The request was aborted", "AbortError"),
            undefined,
            true,
          );
        }

        preflightController.signal.addEventListener(
          "abort",
          handlePreflightAbort,
          { once: true },
        );
        ChatControllerPool.addController(
          session.id,
          requestMessageId,
          preflightController,
        );
        // Subscribers must see an owner as soon as a streaming message appears.
        if (!isMcpResponse) queueMessages();

        // get recent messages after the visible messages are queued
        let recentMessages: ChatMessage[];
        let imageRequest:
          | { prompt: string; images: string[]; markup?: string }
          | undefined;
        const imageDestinationValid = (
          live = findSummarySession(session.id),
        ) => {
          return (
            !!live &&
            live.contextBoundaryVersion ===
              promptSession.contextBoundaryVersion &&
            live.imageCreation === promptSession.imageCreation &&
            live.messages.includes(botMessage) &&
            live.messages.some((m) => m.id === userMessage.id) &&
            (!botMessage.imageVersion?.parentVersionId ||
              live.messages
                .slice(live.clearContextIndex ?? 0)
                .some(
                  (m) =>
                    m.id === botMessage.imageVersion?.parentVersionId &&
                    getMessageImages(m)[0] === imageRequest?.images[0],
                ))
          );
        };
        try {
          if (isOpenAIImageGeneration) {
            const imageTurn = await prepareImageTurn({
              session: promptSession,
              content: input,
              attachments: attachImages ?? [],
              id: botMessage.id,
              options: imageOptions,
              optimize:
                useAppConfig.getState().imagePromptOptimization !== false,
              signal: preflightController.signal,
              planner: async () => {
                const { api, config } = await getSummaryClient(
                  promptSession,
                  true,
                );
                return { llm: api.llm, config };
              },
              onPlanning: () => {
                botMessage.content = imageCopy(
                  "正在整理创作要求…",
                  "Refining your image brief…",
                );
                notifyRequestMutation();
              },
            });
            if (requestSettled) return;
            if (!imageDestinationValid()) {
              preflightController.abort();
              return;
            }
            botMessage.imageVersion = imageTurn.version;
            if (imageTurn.issue) {
              requestSettled = true;
              cleanupRequest();
              botMessage.streaming = false;
              botMessage.imageIssue = imageTurn.issue;
              botMessage.content = imageTurn.notice;
              botMessage.isError = true;
              const saved = session.messages.find(
                (m) => m.id === userMessage.id,
              );
              if (saved) {
                saved.isError = true;
                saved.imagePlanOnly = true;
              }
              notifyRequestMutation();
              return;
            }
            imageRequest = {
              prompt: imageTurn.version.effectivePrompt,
              images: imageTurn.references,
              markup: imageTurn.version.markup,
            };
            recentMessages = [];
          } else
            recentMessages = await get().getMessagesWithMemory({
              ...turn,
              onMcpGrant: (grant: McpGrant) => {
                turn.grant = grant;
              },
              recovering: openaiResponsesRecoveryPending,
              session: promptSession,
              pendingUserMessage: userMessage,
              signal: preflightController.signal,
            });
        } catch (error) {
          settleRequestFailure(error);
          console.error("[Chat] failed to prepare messages");
          return;
        }
        if (requestSettled || preflightController.signal.aborted) return;
        const sendMessages = recentMessages.concat(userMessage);
        const recoveryMessageIds = new Set(
          recentMessages
            .filter((m) => pendingRecoveryMessageIds.has(m.id))
            .map((m) => m.id),
        );
        const recoverySources = new Set(
          promptSession.messages
            .filter(
              (m) =>
                m.openaiResponsesRecoveryPending &&
                recoveryMessageIds.has(m.id) &&
                hasClosedResponsesFunctionTrace(m),
            )
            .map((m) => summarySourceHash([m], 0, 1)),
        );

        try {
          const { getClientApi } = await import("../client/api");
          if (requestSettled || preflightController.signal.aborted) return;
          if (imageRequest && !imageDestinationValid()) {
            preflightController.abort();
            return;
          }
          if (isMcpResponse) {
            if (!canContinueMcp(findSummarySession(session.id), turn)) {
              settleRequestFailure(
                new Error(Locale.Mcp.Chat.ResultNotForwarded),
              );
              return;
            }
            queueMessages();
          }
          const api: ClientApi = getClientApi(modelConfig.providerName);
          streamUpdateCoalescer = createStreamUpdateCoalescer(
            () => {
              get().updateTargetSession(
                session,
                (session) => {
                  session.messages = session.messages.concat();
                },
                { renderScope: "tail", tailMessageId: requestMessageId },
              );
            },
            () => getStreamUpdateInterval(botMessage.content.length),
          );
          const request = api.llm.chat({
            messages: sendMessages,
            config: { ...modelConfig, stream: true },
            ...(imageRequest
              ? {
                  imageRequest: {
                    ...imageRequest,
                    isCurrent: imageDestinationValid,
                  },
                }
              : {}),
            allowTools:
              !isOpenAIImageGeneration && !openaiResponsesRecoveryPending,
            pluginIds: requestPluginIds,
            openaiSearchInput: turn.openaiSearchInput,
            openaiPurpose:
              isMcpResponse || openaiResponsesRecoveryPending
                ? "continuation"
                : "chat",
            openaiResponsesRecoveryPending,
            openaiContextBudget: getRequestInputLimit(
              modelConfig,
              contextBudget,
            ),
            openaiHistoryScope: openAIHistoryScope(
              session.id,
              promptSession.clearContextIndex,
              modelConfig.sendMemory &&
                modelConfig.reasoningContext !== "all_turns" &&
                (contextBudget > 0 || modelConfig.historyMessageCount !== 0)
                ? getSummaryCursor(
                    promptSession,
                    contextBudget > 0,
                    isMcpResponse,
                  )
                : 0,
            ),
            onUpdate(message) {
              if (requestSettled) return;
              botMessage.streaming = true;
              if (message) {
                botMessage.content = message;
              }
              streamUpdateCoalescer.schedule();
            },
            onFinish(message, _responseRes, metadata) {
              if (requestSettled) {
                const metadataChanged = applyResponseMetadata(metadata);
                if (requestTerminal === "user-abort") {
                  streamUpdateCoalescer?.cancel();
                  if (message) botMessage.content = message;
                  botMessage.streaming = false;
                  botMessage.date = new Date().toLocaleString();
                  notifyRequestMutation();
                } else if (metadataChanged) {
                  notifyRequestMutation();
                }
                cleanupRequest();
                return;
              }
              requestSettled = true;
              requestTerminal = "success";
              streamUpdateCoalescer.cancel();
              botMessage.streaming = false;
              try {
                const isRecoveryPending =
                  metadata?.openaiResponsesRecoveryPending === true;
                // Gateways may complete with an ID and output_text only.
                // A cancelled stream can also finish with partial text.
                if (
                  !isRecoveryPending &&
                  recoverySources.size &&
                  !activeController?.signal.aborted &&
                  typeof message === "string" &&
                  message.trim() &&
                  (metadata?.openaiResponseId?.trim() ||
                    metadata?.openaiResponsesOutput?.length) &&
                  isOpenAIResponsesAdvancedModelConfig(modelConfig)
                ) {
                  get().updateTargetSession(session, (session) => {
                    session.messages.forEach((message) => {
                      if (
                        message.openaiResponsesRecoveryPending &&
                        recoveryMessageIds.has(message.id) &&
                        recoverySources.has(summarySourceHash([message], 0, 1))
                      ) {
                        message.openaiResponsesRecoveryPending = false;
                      }
                    });
                  });
                }
                if (message || metadata?.openaiResponsesOutput?.length) {
                  botMessage.content = message;
                  if (
                    imageRequest &&
                    botMessage.imageVersion &&
                    getMessageImages(botMessage).length
                  ) {
                    const version = botMessage.imageVersion;
                    if (metadata?.imageThumbnail)
                      version.thumbnail = metadata.imageThumbnail;
                    // Import or configuration reconciliation can replace the session
                    // object while retaining this in-flight assistant message.
                    get().updateTargetSession(session, (live) => {
                      if (!imageDestinationValid(live)) return;
                      live.imageCreation = {
                        taskId: version.taskId,
                        activeVersionId: botMessage.id,
                        parameters: version.parameters,
                      };
                      if (
                        live.topic === DEFAULT_TOPIC &&
                        useAppConfig.getState().enableAutoGenerateTitle
                      )
                        live.topic = imageTitle(content);
                    });
                  }
                  applyResponseMetadata(metadata);
                  botMessage.date = new Date().toLocaleString();
                  if (
                    turn.grant &&
                    hasMcpJsonStart(
                      getMessageTextContentWithoutThinking(botMessage),
                    )
                  ) {
                    turn.mcp = {
                      model: modelConfig.model,
                      providerName: modelConfig.providerName,
                      clearIndex: promptSession.clearContextIndex ?? 0,
                      contextBoundaryVersion:
                        promptSession.contextBoundaryVersion,
                      messages: [
                        ...(turn.mcp?.messages ?? []),
                        mcpTurnMessage(userMessage),
                        mcpTurnMessage(botMessage),
                      ],
                    };
                  }
                  get().onNewMessage(
                    botMessage,
                    session,
                    openaiResponsesRecoveryPending ? undefined : turn,
                  );
                } else {
                  get().updateTargetSession(session, (session) => {
                    session.messages = session.messages.concat();
                  });
                }
              } finally {
                cleanupRequest();
                flushChatPersistence();
              }
            },
            async onToolCheckpoint(metadata) {
              const currentTurn = () => {
                const live = findSummarySession(session.id);
                return (
                  !requestSettled &&
                  live?.contextBoundaryVersion ===
                    promptSession.contextBoundaryVersion &&
                  (live?.clearContextIndex ?? 0) ===
                    (promptSession.clearContextIndex ?? 0) &&
                  live?.messages.includes(botMessage) &&
                  live.messages.find(
                    (m) => m.id === userMessage.id && m.role === "user",
                  )
                );
              };
              const origin = currentTurn();
              if (
                !origin ||
                !get()._hasHydrated ||
                !get().sessions.some((s) => s.id === session.id)
              )
                throw new Error(Locale.Chat.PersistenceFailed);
              origin.toolRetryBlocked = true;
              applyResponseMetadata(metadata);
              streamUpdateCoalescer.cancel();
              get().updateTargetSession(session, (live) => {
                live.messages = live.messages.concat();
              });
              try {
                await chatPersistStorage.flushNow(StoreKey.Chat);
              } catch {
                throw new Error(Locale.Chat.PersistenceFailed);
              }
              if (!currentTurn())
                throw new Error(Locale.Chat.Actions.RetryToolTraceBlocked);
            },
            onBeforeTool(tool: ChatMessageTool) {
              if (requestSettled) return;
              streamUpdateCoalescer.cancel();
              (botMessage.tools = botMessage?.tools || []).push(tool);
              get().updateTargetSession(session, (session) => {
                session.messages = session.messages.concat();
              });
              flushChatPersistence();
            },
            onAfterTool(tool: ChatMessageTool) {
              if (requestSettled) return;
              streamUpdateCoalescer.cancel();
              botMessage?.tools?.forEach((t, i, tools) => {
                if (tool.id == t.id) {
                  tools[i] = { ...tool };
                }
              });
              get().updateTargetSession(session, (session) => {
                session.messages = session.messages.concat();
              });
              flushChatPersistence();
            },
            onError(error, metadata) {
              const reason = activeController?.signal.reason;
              const controllerHasAbortReason =
                activeController?.signal.aborted === true;
              const isAborted = controllerHasAbortReason
                ? !(reason instanceof Error) || reason.name === "AbortError"
                : error?.name === "AbortError";
              settleRequestFailure(error, metadata, isAborted);
              if (!isAborted) {
                console.error("[Chat] request failed");
              }
            },
            onController(controller) {
              if (requestSettled || preflightController.signal.aborted) {
                controller.abort(
                  preflightController.signal.reason ??
                    new DOMException("The request was aborted", "AbortError"),
                );
                return;
              }
              preflightController.signal.removeEventListener(
                "abort",
                handlePreflightAbort,
              );
              activeController = controller;
              activeAbortHandler = () => {
                if (activeAbortFallback !== undefined) {
                  clearTimeout(activeAbortFallback);
                }
                const reason = controller.signal.reason;
                activeAbortFallback = setTimeout(() => {
                  activeAbortFallback = undefined;
                  const userAborted =
                    !(reason instanceof Error) || reason.name === "AbortError";
                  settleRequestFailure(
                    reason instanceof Error
                      ? reason
                      : new DOMException(
                          "The request was aborted",
                          "AbortError",
                        ),
                    undefined,
                    userAborted,
                  );
                }, 0);
              };
              controller.signal.addEventListener("abort", activeAbortHandler, {
                once: true,
              });
              if (controller.signal.aborted) {
                activeAbortHandler();
                return;
              }
              ChatControllerPool.addController(
                session.id,
                requestMessageId,
                controller,
              );
            },
          });
          void Promise.resolve(request).catch((error) => {
            const signal = activeController?.signal;
            const cancelled =
              signal?.aborted &&
              (!(signal.reason instanceof Error) ||
                signal.reason.name === "AbortError");
            settleRequestFailure(error, undefined, cancelled);
          });
        } catch (error) {
          settleRequestFailure(error);
        }
      },

      getMemoryPrompt(targetSession?: ChatSession) {
        const session = targetSession ?? get().currentSession();

        const budget = getSessionContextBudget(session);
        if (
          session.mask.modelConfig.sendMemory &&
          (budget || session.mask.modelConfig.historyMessageCount !== 0) &&
          getSummaryCursor(session, budget > 0) >
            (session.clearContextIndex ?? 0)
        ) {
          return {
            role: "assistant",
            content: Locale.Store.Prompt.History(session.memoryPrompt),
            date: "",
          } as ChatMessage;
        }
      },

      async getMessagesWithMemory(options?: {
        mcpClientIds?: string[];
        systemPrompt?: string;
        grant?: McpGrant;
        mcp?: ChatTurn["mcp"];
        onMcpGrant?: (grant: McpGrant) => void;
        recovering?: boolean;
        openaiSearchInput?: string;
        session?: ChatSession;
        pendingUserMessage?: ChatMessage;
        backgroundSummary?: boolean;
        signal?: AbortSignal;
      }) {
        // 每次发送都允许已失败的 MCP 在冷却后恢复，同时保持聊天可用。
        const mcpAvailable = await checkMcpEnabledAndPreloadPrompt(
          options?.backgroundSummary,
        );

        const session = options?.session ?? get().currentSession();
        const modelConfig = session.mask.modelConfig;
        const contextBudget = getSessionContextBudget(session);
        const supportsAdvancedResponses = isOpenAIResponsesAdvancedModelConfig({
          model: modelConfig.model,
          providerName: modelConfig.providerName,
        });
        const preserveAllReasoningTurns =
          supportsAdvancedResponses &&
          modelConfig.reasoningContext === "all_turns";
        const clearContextIndex = session.clearContextIndex ?? 0;
        const messages = session.messages.slice();
        const totalMessageCount = session.messages.length;

        // in-context prompts
        const contextPrompts = session.mask.context.slice();

        // system prompts, to get close to OpenAI Web ChatGPT
        const shouldInjectSystemPrompts =
          modelConfig.enableInjectSystemPrompts &&
          (getOpenAIResponsesModelCapabilities(modelConfig.model) !==
            undefined ||
            session.mask.modelConfig.model.startsWith("gpt-") ||
            session.mask.modelConfig.model.startsWith("chatgpt-"));

        let mcpSystemPrompt = "";
        if (mcpAvailable && !options?.recovering) {
          try {
            const grant =
              options?.grant ??
              (await getMcpSystemPrompt(false, options?.mcpClientIds));
            if (mcpCache.grants.get(grant.key) === grant) {
              mcpSystemPrompt = grant.prompt;
              options?.onMcpGrant?.(grant);
            }
          } catch {
            console.error("[MCP] failed to resolve chat tools");
          }
        }
        const extraSystemPrompt = options?.systemPrompt?.trim() ?? "";
        const composedMcpSystemPrompt = [mcpSystemPrompt, extraSystemPrompt]
          .filter(Boolean)
          .join("\n\n");
        const customInstructions = session.customInstructions?.trim() ?? "";

        let systemPrompts: ChatMessage[] = [];
        const stablePrefix =
          supportsAdvancedResponses &&
          getOpenAIResponsesModelCapabilities(modelConfig.model)
            ?.developerPrefix;

        // 修改这部分逻辑，确保不会发送空的系统提示词
        if (stablePrefix) {
          const lines = DEFAULT_SYSTEM_TEMPLATE.split("\n");
          const render = (template: string) =>
            fillTemplateWith("", { ...modelConfig, template }, true).trim();
          const stable = shouldInjectSystemPrompts
            ? render(
                lines.filter((line) => !line.includes("{{time}}")).join("\n"),
              )
            : "";
          const date = shouldInjectSystemPrompts
            ? render(
                lines.filter((line) => line.includes("{{time}}")).join("\n"),
              )
            : "";
          if (stable) {
            systemPrompts.push(
              createMessage({
                role: "system",
                content: stable,
                openaiInstructionScope: "stable",
              }),
            );
          }
          const turn = [date, composedMcpSystemPrompt]
            .filter(Boolean)
            .join("\n\n");
          if (turn) {
            systemPrompts.push(
              createMessage({
                role: "system",
                content: turn,
                openaiInstructionScope: "turn",
              }),
            );
          }
        } else if (shouldInjectSystemPrompts) {
          const defaultSystemPrompt = fillTemplateWith(
            "",
            { ...modelConfig, template: DEFAULT_SYSTEM_TEMPLATE },
            true,
          );

          // 只有当有默认系统提示词或MCP系统提示词时才添加系统消息
          if (defaultSystemPrompt || composedMcpSystemPrompt) {
            systemPrompts = [
              createMessage({
                role: "system",
                content: defaultSystemPrompt + composedMcpSystemPrompt,
              }),
            ];
          }
        } else if (composedMcpSystemPrompt) {
          // 只有当MCP启用且有MCP系统提示词时才添加系统消息
          systemPrompts = [
            createMessage({
              role: "system",
              content: composedMcpSystemPrompt,
            }),
          ];
        }

        const customInstructionPrompts = customInstructions
          ? [
              createMessage({
                role: "system",
                content: customInstructions,
                ...(stablePrefix ? { openaiInstructionScope: "stable" } : {}),
              }),
            ]
          : [];

        const fixed = [
          ...systemPrompts,
          ...customInstructionPrompts,
          ...contextPrompts,
        ];
        if (contextBudget === 0 && modelConfig.historyMessageCount === 0) {
          // MCP is still answering the same user request. Keep only the
          // question and its tool exchange, never an earlier conversation.
          if (options?.pendingUserMessage?.isMcpResponse && options.mcp) {
            return fixed.concat(options.mcp.messages);
          }
          // Recover completed side effects once, without reviving the prior
          // question, stored response chain, or model-specific reasoning.
          if (supportsAdvancedResponses) {
            for (const message of messages.slice(clearContextIndex)) {
              if (!message.openaiResponsesRecoveryPending) continue;
              const content = summarizeCrossModelToolResults(message);
              if (content)
                fixed.push({
                  id: message.id,
                  role: "assistant",
                  content,
                  date: "",
                });
            }
          }
          return fixed;
        }
        const requestLimit = getRequestInputLimit(modelConfig, contextBudget);
        if (requestLimit && (contextBudget > 0 || preserveAllReasoningTurns)) {
          return getBudgetedHistory(
            session,
            fixed,
            systemPrompts.length + customInstructionPrompts.length,
            options?.pendingUserMessage,
            requestLimit,
            !!options?.backgroundSummary,
            options?.openaiSearchInput ?? "",
            options?.signal,
          );
        }

        const memoryPrompt = session.memoryPrompt.length
          ? ({
              role: "assistant",
              content: Locale.Store.Prompt.History(session.memoryPrompt),
              date: "",
            } as ChatMessage)
          : undefined;
        // long term memory
        const longTermMemoryStartIndex = getSummaryCursor(
          session,
          false,
          options?.pendingUserMessage?.isMcpResponse,
        );
        const shouldSendLongTermMemory =
          modelConfig.sendMemory &&
          session.memoryPrompt &&
          session.memoryPrompt.length > 0 &&
          longTermMemoryStartIndex > clearContextIndex;
        const longTermMemoryPrompts =
          !preserveAllReasoningTurns && shouldSendLongTermMemory && memoryPrompt
            ? [memoryPrompt]
            : [];

        // short term memory
        const shortTermMemoryStartIndex = Math.max(
          0,
          totalMessageCount - modelConfig.historyMessageCount,
        );

        // lets concat send messages, including 4 parts:
        // 0. system prompt: to get close to OpenAI Web ChatGPT
        // 1. long term memory: summarized memory messages
        // 2. pre-defined in-context prompts
        // 3. short term memory: latest n messages
        // 4. newest input message
        const memoryStartIndex = shouldSendLongTermMemory
          ? Math.min(longTermMemoryStartIndex, shortTermMemoryStartIndex)
          : shortTermMemoryStartIndex;
        // and if user has cleared history messages, we should exclude the memory too.
        const contextStartIndex = preserveAllReasoningTurns
          ? clearContextIndex
          : Math.max(clearContextIndex, memoryStartIndex);
        const maxTokenThreshold = modelConfig.max_output_tokens;
        const requiredReplayMessageIndexes = new Set<number>();
        if (options?.pendingUserMessage?.isMcpResponse && options.mcp) {
          const start = totalMessageCount - options.mcp.messages.length;
          for (
            let i = Math.max(clearContextIndex, start);
            i < totalMessageCount;
            i++
          )
            requiredReplayMessageIndexes.add(i);
        }
        for (
          let i = totalMessageCount - 1;
          supportsAdvancedResponses && i >= clearContextIndex;
          i -= 1
        ) {
          const message = messages[i];
          if (
            message?.role !== "assistant" ||
            !message.openaiResponsesRecoveryPending ||
            !hasClosedResponsesFunctionTrace(message)
          ) {
            continue;
          }
          requiredReplayMessageIndexes.add(i);
          if (i - 1 >= clearContextIndex && messages[i - 1]?.role === "user") {
            requiredReplayMessageIndexes.add(i - 1);
          }
        }

        const isEligibleHistoryMessage = (i: number) => {
          const msg = messages[i];
          const isReplayableErrorUser =
            preserveAllReasoningTurns &&
            msg?.isError &&
            msg.role === "user" &&
            messages[i + 1]?.role === "assistant" &&
            messages[i + 1]?.isError &&
            !!messages[i + 1]?.openaiResponsesOutput?.length;
          const isRequiredReplayMessage = requiredReplayMessageIndexes.has(i);
          if (
            !msg ||
            (msg.isError &&
              !(
                preserveAllReasoningTurns && msg.openaiResponsesOutput?.length
              ) &&
              !isReplayableErrorUser &&
              !isRequiredReplayMessage)
          ) {
            return false;
          }
          return true;
        };

        let recentHistoryMessages: ChatMessage[];
        if (preserveAllReasoningTurns) {
          const segments: Array<{
            messages: ChatMessage[];
            pinned: boolean;
          }> = [];
          let currentSegment:
            | { messages: ChatMessage[]; pinned: boolean }
            | undefined;
          for (let i = contextStartIndex; i < totalMessageCount; i += 1) {
            const msg = messages[i];
            if (
              !currentSegment ||
              (msg?.role === "user" && !msg.isMcpResponse)
            ) {
              currentSegment = { messages: [], pinned: false };
              segments.push(currentSegment);
            }
            if (!isEligibleHistoryMessage(i)) continue;
            currentSegment.messages.push(msg);
            currentSegment.pinned ||= requiredReplayMessageIndexes.has(i);
          }

          recentHistoryMessages = selectOpenAIAllTurnsHistory({
            model: modelConfig.model,
            maxOutputTokens: modelConfig.max_output_tokens,
            fixedMessages: [
              ...systemPrompts,
              ...customInstructionPrompts,
              ...contextPrompts,
              ...(options?.pendingUserMessage
                ? [options.pendingUserMessage]
                : []),
            ],
            segments: segments.filter((segment) => segment.messages.length > 0),
          });
        } else {
          // get recent messages as much as possible
          const selectedMessageIndexes = new Set<number>();
          for (
            let i = totalMessageCount - 1, tokenCount = 0;
            i >= contextStartIndex && tokenCount < maxTokenThreshold;
            i -= 1
          ) {
            if (!isEligibleHistoryMessage(i)) continue;
            const msg = messages[i];
            tokenCount += estimateTokenLength(getMessageTextContent(msg));
            selectedMessageIndexes.add(i);
          }
          requiredReplayMessageIndexes.forEach((index) =>
            selectedMessageIndexes.add(index),
          );
          recentHistoryMessages = Array.from(selectedMessageIndexes)
            .sort((left, right) => left - right)
            .map((index) => messages[index]);
        }
        // concat all messages
        const recentMessages = [
          ...systemPrompts,
          ...customInstructionPrompts,
          ...longTermMemoryPrompts,
          ...contextPrompts,
          ...recentHistoryMessages,
        ];

        return recentMessages;
      },

      updateMessage(
        sessionIndex: number,
        messageIndex: number,
        updater: (message?: ChatMessage) => void,
      ) {
        const sessions = get().sessions;
        const session = sessions.at(sessionIndex);
        const messages = session?.messages;
        updater(messages?.at(messageIndex));
        set((state) => ({
          sessions,
          messageProjectionRevision: (state.messageProjectionRevision ?? 0) + 1,
        }));
      },

      resetSession(session: ChatSession) {
        get().updateTargetSession(session, (session) => {
          session.messages = [];
          session.memoryPrompt = "";
          session.lastSummarizeIndex = 0;
          session.clearContextIndex = undefined;
          session.contextBoundaryVersion = undefined;
          session.deletedClearedMessageIds = undefined;
          session.memorySourceHash = undefined;
        });
      },

      async summarizeSession(
        refreshTitle: boolean = false,
        targetSession: ChatSession,
      ) {
        const config = useAppConfig.getState();
        const session = targetSession;
        const modelConfig = session.mask.modelConfig;
        // Image generation prompts should not be summarized as text chat.
        if (
          isOpenAIImageGenerationModelConfig({
            model: modelConfig.model,
            providerName: modelConfig.providerName,
          })
        ) {
          if (refreshTitle) {
            const first = session.messages
              .slice(session.clearContextIndex ?? 0)
              .find((m) => m.role === "user" && !m.isMcpResponse);
            if (first)
              get().updateTargetSession(session, (s) => {
                s.topic = imageTitle(getMessageTextContent(first));
              });
          }
          return;
        }

        const budget = getSessionContextBudget(session);
        const allTurns =
          isOpenAIResponsesAdvancedModelConfig(modelConfig) &&
          modelConfig.reasoningContext === "all_turns";
        const shouldCheckTitle =
          refreshTitle ||
          (config.enableAutoGenerateTitle && session.topic === DEFAULT_TOPIC);
        let client: Awaited<ReturnType<typeof getSummaryClient>> | undefined;
        const messages = shouldCheckTitle ? getTitleMessages(session) : [];
        const SUMMARIZE_MIN_LEN = 50;
        if (
          messages.length > 0 &&
          (refreshTitle || countMessages(messages) >= SUMMARIZE_MIN_LEN)
        ) {
          const topicMessages = messages.concat(
            createMessage({
              role: "user",
              content: Locale.Store.Prompt.Topic,
            }),
          );
          const previousTopic = session.topic;
          const titleSource = JSON.stringify(messages);
          client = await getSummaryClient(session);
          client.api.llm.chat({
            messages: topicMessages,
            openaiPurpose: "title",
            config: {
              ...client.config,
              stream: false,
            },
            onFinish(message, responseRes) {
              if (responseRes?.status === 200) {
                get().updateTargetSession(session, (session) => {
                  if (
                    session.topic === previousTopic &&
                    JSON.stringify(getTitleMessages(session)) === titleSource
                  )
                    session.topic =
                      message.length > 0 ? trimTopic(message) : DEFAULT_TOPIC;
                });
              }
            },
          });
        }
        if (
          !modelConfig.sendMemory ||
          allTurns ||
          (!budget && modelConfig.historyMessageCount === 0)
        )
          return;
        if (budget > 0) {
          // The same planner accounts for fixed input and whole tool turns both
          // after a reply and immediately before the next ordinary request.
          await get().getMessagesWithMemory({
            session,
            backgroundSummary: true,
          });
          return;
        }
        const start = getSummaryCursor(session);
        const turns = getHistoryTurns(session.messages, start);
        const eligible = session.messages
          .slice(start)
          .filter((m) => !m.isError);
        const length = countMessages(eligible);
        if (length <= modelConfig.compressMessageLengthThreshold) return;
        client ??= await getSummaryClient(session);
        const summaryBudget = client.config.max_output_tokens || 4000;
        const itemLimit =
          length > summaryBudget
            ? Math.max(1, modelConfig.historyMessageCount)
            : Infinity;
        let end = start;
        for (const turn of turns) {
          if (
            !turn.complete ||
            turn.pinned ||
            (end > start && turn.end - start > itemLimit)
          )
            break;
          end = turn.end;
        }
        if (end > start) startSummary(session, start, end, client);
      },

      updateStat(message: ChatMessage, session: ChatSession) {
        get().updateTargetSession(session, (session) => {
          session.stat.charCount += message.content.length;
          // TODO: should update chat count and word count
        });
      },
      async saveHistoryEdit(
        session: ChatSession,
        topic: string,
        messages: ChatMessage[],
      ) {
        get().updateTargetSession(session, (live) => {
          live.topic = topic.trim() || live.topic;
          releaseRemovedImages(applyHistoryEdit(live, messages));
        });
        // A confirmed edit must survive a reload as soon as the dialog closes.
        try {
          await chatPersistStorage.flushNow(StoreKey.Chat);
        } catch {
          showToast(Locale.Chat.PersistenceFailed);
        }
      },
      updateTargetSession(
        targetSession: ChatSession,
        updater: (session: ChatSession) => void,
        options?: { renderScope?: "tail"; tailMessageId?: string },
      ) {
        const temporarySession = get().temporarySession;
        if (temporarySession?.id === targetSession.id) {
          updater(temporarySession);
          const isVerifiedTailUpdate =
            options?.renderScope === "tail" &&
            options.tailMessageId !== undefined &&
            temporarySession.messages.at(-1)?.id === options.tailMessageId;
          set((state) => ({
            temporarySession,
            messageProjectionRevision: isVerifiedTailUpdate
              ? state.messageProjectionRevision
              : (state.messageProjectionRevision ?? 0) + 1,
          }));
          return;
        }

        const sessions = get().sessions;
        const index = sessions.findIndex((s) => s.id === targetSession.id);
        if (index < 0) return;
        const previousListSnapshot = getSessionListSnapshot(sessions[index]);
        updater(sessions[index]);
        const isVerifiedTailUpdate =
          options?.renderScope === "tail" &&
          options.tailMessageId !== undefined &&
          sessions[index].messages.at(-1)?.id === options.tailMessageId;
        const listMetadataChanged = hasSessionListSnapshotChanged(
          previousListSnapshot,
          getSessionListSnapshot(sessions[index]),
        );
        set((state) => ({
          sessions,
          sessionListRevision: listMetadataChanged
            ? (state.sessionListRevision ?? 0) + 1
            : state.sessionListRevision,
          messageProjectionRevision: isVerifiedTailUpdate
            ? state.messageProjectionRevision
            : (state.messageProjectionRevision ?? 0) + 1,
        }));
      },
      async clearAllData() {
        chatPersistStorage.suspendWrites(StoreKey.Chat);
        // Never resume writes from the pre-clear session, even if the
        // browser refuses to delete its file cache.
        try {
          set({ _hasHydrated: false });
          mcpCache = createMcpCache();
          ChatControllerPool.stopAll();
          await chatPersistStorage.removeItem(StoreKey.Chat);
          await indexedDBStorage.clear();
          localStorage.clear();
          if (typeof caches !== "undefined")
            await caches.delete("chatgpt-next-web-file");
        } catch {
          console.error("[Chat] failed to clear all local data");
          window.alert(Locale.Chat.ClearIncomplete);
        } finally {
          location.reload();
        }
      },
      setLastInput(lastInput: string) {
        set({
          lastInput,
        });
      },
      /** check if the message contains MCP JSON and execute the MCP action */
      async checkMcpJson(
        message: ChatMessage,
        targetSession?: ChatSession,
        turn?: ChatTurn,
      ) {
        // 直接使用缓存的MCP状态
        if (!mcpCache.enabled) return;

        const content = getMessageTextContentWithoutThinking(message);
        if (hasMcpJsonStart(content)) {
          const actionSession = targetSession ?? get().currentSession();
          const originalCommand = message.content;
          let provisionalGuard: ChatMessage | undefined;
          const settleMcpRequestFailure = () => {
            const failureMessage = formatFailedMcpRequestForChat();
            get().updateTargetSession(actionSession, (session) => {
              if (
                provisionalGuard &&
                session.messages.includes(provisionalGuard)
              ) {
                delete provisionalGuard.toolRetryBlocked;
              }
              const targetMessage = session.messages.find(
                (item) => item.id === message.id,
              );
              if (targetMessage && targetMessage.content === originalCommand) {
                targetMessage.content = failureMessage;
                targetMessage.streaming = false;
                targetMessage.isError = true;
                targetMessage.date = new Date().toLocaleString();
              }
              session.messages = session.messages.concat();
              session.lastUpdate = Date.now();
            });
            if (provisionalGuard) flushChatPersistenceNow();
            else flushChatPersistence();
            showToast(Locale.Mcp.Chat.ToolFailure);
          };

          if (!isMcpJson(content)) {
            console.error("[MCP] received an incomplete tool message");
            settleMcpRequestFailure();
            return;
          }

          try {
            const mcpRequest = extractMcpJson(content);
            if (mcpRequest) {
              const grant = turn?.grant;
              const name = mcpRequest.mcp?.params?.name;
              const live = findSummarySession(actionSession.id);
              if (
                !live?.messages
                  .slice(live.clearContextIndex ?? 0)
                  .some(
                    (m) => m.id === message.id && m.content === message.content,
                  )
              )
                return;
              if (
                !grant ||
                mcpRequest.mcp?.method !== "tools/call" ||
                !grant.tools.get(mcpRequest.clientId)?.has(name) ||
                !canContinueMcp(live, turn)
              ) {
                settleMcpRequestFailure();
                return;
              }
              // A continuation has a synthetic user message. Protect the
              // original question before the first external side effect.
              const origin = live.messages.at(-turn.mcp.messages.length);
              if (
                !origin ||
                origin.role !== "user" ||
                origin.isMcpResponse ||
                !get()._hasHydrated ||
                !get().sessions.includes(live)
              ) {
                settleMcpRequestFailure();
                return;
              }
              if (!origin.toolRetryBlocked && turn.mcp.messages.length === 2)
                provisionalGuard = origin;
              get().updateTargetSession(live, (session) => {
                origin.toolRetryBlocked = true;
                session.messages = session.messages.concat();
              });
              await chatPersistStorage.flushNow(StoreKey.Chat);
              const authorized = await hasMcpAccess(mcpRequest.clientId, turn);
              const destination = findSummarySession(actionSession.id);
              if (
                !authorized ||
                !canContinueMcp(destination, turn) ||
                !destination.messages.at(-turn.mcp.messages.length)
                  ?.toolRetryBlocked
              ) {
                settleMcpRequestFailure();
                return;
              }
              // Once dispatched, a rejected promise cannot rule out a write.
              provisionalGuard = undefined;
              const result = await executeMcpAction(
                mcpRequest.clientId,
                mcpRequest.mcp,
              );
              const formattedResult = formatMcpToolResultForChat(
                mcpRequest.clientId,
                result,
              );
              const canForward = await hasMcpAccess(mcpRequest.clientId, turn);
              const target = findSummarySession(actionSession.id);
              if (!canForward || !canContinueMcp(target, turn)) {
                offerLocalMcpResult(formattedResult);
                return;
              }
              await get().onUserInput(formattedResult, [], true, {
                ...turn,
                targetSession: target,
              });
            }
          } catch {
            console.error("[MCP] failed to process a tool message");
            settleMcpRequestFailure();
          }
        }
      },
      // 在应用初始化时检查MCP状态
      async initMcp() {
        return await checkMcpEnabledAndPreloadPrompt();
      },
      // 添加一个方法用于在MCP配置变更时重置缓存
      resetMcpCache() {
        return resetMcpCache();
      },
    };

    return methods;
  },
  {
    name: StoreKey.Chat,
    storage: chatPersistStorage,
    version: 3.6,
    onHydrationError() {
      if (typeof window === "undefined") return;
      console.error("[Chat] failed to restore local conversations");
      useChatStore.setState({ _hasHydrated: false, chatLoadFailed: true });
    },
    merge(persistedState, currentState) {
      const snapshot = persistedState as
        | Partial<typeof DEFAULT_CHAT_STATE>
        | undefined;
      if (!snapshot) return { ...currentState, chatLoadFailed: false };
      // Even a current-version snapshot can contain an interrupted request
      // or a retired preset imported by a previous release.
      const restore = (session: ChatSession) => {
        recoverInterruptedStreams(session);
        session.mask = stripRetiredBuiltinContext(session.mask);
        restoreOpenAIReasoningContext(session.mask.modelConfig);
      };
      snapshot.sessions?.forEach(restore);
      if (snapshot.temporarySession) restore(snapshot.temporarySession);
      return {
        ...currentState,
        ...snapshot,
        chatLoadFailed: false,
        lastInput: "",
      };
    },
    partialize(state) {
      const {
        chatLoadFailed,
        temporarySession,
        lastInput,
        sessionListRevision,
        messageProjectionRevision,
        ...persistedState
      } = state as any;
      const sessions = pruneEmptySessions(persistedState.sessions ?? []);
      const currentSessionIndex =
        typeof persistedState.currentSessionIndex === "number"
          ? persistedState.currentSessionIndex
          : 0;
      return {
        ...persistedState,
        currentSessionIndex:
          currentSessionIndex === TEMPORARY_SESSION_INDEX ||
          sessions.length === 0
            ? 0
            : Math.min(currentSessionIndex, sessions.length - 1),
        sessions,
      };
    },
    migrate(persistedState, version) {
      const state = persistedState as any;
      const newState = JSON.parse(
        JSON.stringify(state),
      ) as typeof DEFAULT_CHAT_STATE;

      if (version < 2) {
        newState.sessions = [];

        const oldSessions = state.sessions;
        for (const oldSession of oldSessions) {
          const newSession = createEmptySession();
          newSession.topic = oldSession.topic;
          newSession.messages = [...oldSession.messages];
          newSession.mask.modelConfig.sendMemory = true;
          newSession.mask.modelConfig.historyMessageCount = 4;
          newSession.mask.modelConfig.compressMessageLengthThreshold = 1000;
          newState.sessions.push(newSession);
        }
      }

      if (version < 3) {
        // migrate id to nanoid
        newState.sessions.forEach((s) => {
          s.id = nanoid();
          s.messages.forEach((m) => (m.id = nanoid()));
        });
      }

      // Enable `enableInjectSystemPrompts` attribute for old sessions.
      // Resolve issue of old sessions not automatically enabling.
      if (version < 3.1) {
        newState.sessions.forEach((s) => {
          if (
            // Exclude those already set by user
            !s.mask.modelConfig.hasOwnProperty("enableInjectSystemPrompts")
          ) {
            // Because users may have changed this configuration,
            // the user's current configuration is used instead of the default
            const config = useAppConfig.getState();
            s.mask.modelConfig.enableInjectSystemPrompts =
              config.modelConfig.enableInjectSystemPrompts;
          }
        });
      }

      // add default summarize model for every session
      if (version < 3.2) {
        newState.sessions.forEach((s) => {
          const config = useAppConfig.getState();
          s.mask.modelConfig.compressModel = config.modelConfig.compressModel;
          s.mask.modelConfig.compressProviderName =
            config.modelConfig.compressProviderName;
        });
      }
      // revert default summarize model for every session
      if (version < 3.3) {
        newState.sessions.forEach((s) => {
          const config = useAppConfig.getState();
          s.mask.modelConfig.compressModel = "";
          s.mask.modelConfig.compressProviderName = "";
        });
      }

      if (version < 3.4) {
        newState.sessions = pruneEmptySessions(newState.sessions);
        if (newState.sessions.length === 0) {
          newState.currentSessionIndex = TEMPORARY_SESSION_INDEX;
          newState.temporarySession = createEmptySession();
        } else {
          newState.currentSessionIndex = Math.min(
            Math.max(0, newState.currentSessionIndex ?? 0),
            newState.sessions.length - 1,
          );
          newState.temporarySession = undefined;
        }
      }

      if (version < 3.5) {
        newState.sessions.forEach((session) => {
          const modelConfig = session.mask?.modelConfig as
            | (ModelConfig & { max_tokens?: number })
            | undefined;
          if (!modelConfig) return;
          if (typeof modelConfig.max_output_tokens !== "number") {
            modelConfig.max_output_tokens =
              typeof modelConfig.max_tokens === "number"
                ? modelConfig.max_tokens
                : useAppConfig.getState().modelConfig.max_output_tokens;
          }
          delete modelConfig.max_tokens;
        });
      }

      if (version < 3.6) {
        const config = useAppConfig.getState();
        newState.sessions.forEach((session) => {
          session.mask = migrateLegacyBuiltinMask(
            session.mask,
            config.modelConfig,
            config.modelConfigMeta,
          );
        });
      }

      return newState as any;
    },
  },
);

registerChatStore(useChatStore);
