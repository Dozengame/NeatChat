"use server";
import {
  createClient,
  executeRequest,
  listTools,
  removeClient,
} from "./client";
import { MCPClientLogger } from "./logger";
import {
  McpConfigData,
  McpChatServerState,
  McpRequestMessage,
  ServerConfig,
  ServerStatusResponse,
} from "./types";
import fs from "fs/promises";
import path from "path";
import { getServerSideConfig } from "../config/server";
import { BUILTIN_MCP_CONFIG, mergeMcpConfig } from "./config";
import { cookies } from "next/headers";
import {
  ACCESS_SESSION_COOKIE_NAME,
  resolveAccessSessionCookieValue,
} from "../utils/access-session";
import {
  clientsMap,
  getInitializeMcpSystemPromise,
  runMcpConfigMutation,
  runMcpClientLifecycle,
  setInitializeMcpSystemPromise,
} from "./runtime";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";

const logger = new MCPClientLogger("MCP Actions");
const CONFIG_PATH = path.join(process.cwd(), "app/mcp/mcp_config.json");
let configWriteSequence = 0;
const RETIRED_MCP_SERVER_IDS = new Set(["jimeng-mcp"]);
const MCP_INITIALIZATION_RETRY_DELAYS_MS = [500, 1500];
type McpArgumentValidator = (
  input: unknown,
) =>
  | { valid: true; errorMessage: undefined }
  | { valid: false; errorMessage: string };
const mcpArgumentValidators = new WeakMap<object, McpArgumentValidator>();
const MAX_MCP_ARGUMENT_BYTES = 64 * 1024;
const MAX_MCP_ARGUMENT_DEPTH = 16;
const MAX_MCP_ARRAY_LENGTH = 1000;
const JSON_SCHEMA_DRAFT_07_ID = "http://json-schema.org/draft-07/schema";
const JSON_SCHEMA_2020_12_ID = "https://json-schema.org/draft/2020-12/schema";
const DANGEROUS_MCP_ARGUMENT_KEYS = new Set([
  "__proto__",
  "prototype",
  "constructor",
]);
const RETRYABLE_MCP_INITIALIZATION_ERROR_CODES = new Set([
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "EAI_AGAIN",
]);

function getExecutableServerConfig(
  clientId: string,
  serverConfig: ServerConfig,
): ServerConfig {
  if (serverConfig.status !== "paused") {
    return serverConfig;
  }

  throw new Error(`Server ${clientId} is paused`);
}

function isRetiredMcpServer(clientId: string) {
  return RETIRED_MCP_SERVER_IDS.has(clientId);
}

function assertMcpServerIsSupported(clientId: string) {
  if (isRetiredMcpServer(clientId)) {
    throw new Error(`Server ${clientId} is retired`);
  }
}

function normalizeMcpConfig(config: McpConfigData): McpConfigData {
  const mcpServers = Object.fromEntries(
    Object.entries(config.mcpServers).filter(
      ([clientId]) => !isRetiredMcpServer(clientId),
    ),
  );
  if (
    Object.keys(mcpServers).length === Object.keys(config.mcpServers).length
  ) {
    return config;
  }
  return { ...config, mcpServers };
}

function assertMcpArgumentLimits(value: unknown, depth = 0): void {
  if (depth > MAX_MCP_ARGUMENT_DEPTH) {
    throw new Error("MCP tool arguments exceed the maximum depth");
  }
  if (Array.isArray(value)) {
    if (value.length > MAX_MCP_ARRAY_LENGTH) {
      throw new Error("MCP tool arguments exceed the maximum array length");
    }
    value.forEach((item) => assertMcpArgumentLimits(item, depth + 1));
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    if (DANGEROUS_MCP_ARGUMENT_KEYS.has(key)) {
      throw new Error("MCP tool arguments contain a forbidden key");
    }
    assertMcpArgumentLimits(item, depth + 1);
  }
}

function getMcpSchemaDialect(inputSchema: object) {
  const schemaId = (inputSchema as { $schema?: unknown }).$schema;
  if (schemaId === undefined) return "2020-12" as const;
  if (typeof schemaId !== "string") {
    throw new Error("MCP tool input schema dialect is invalid");
  }

  const normalizedSchemaId = schemaId.endsWith("#")
    ? schemaId.slice(0, -1)
    : schemaId;
  if (normalizedSchemaId === JSON_SCHEMA_2020_12_ID) {
    return "2020-12" as const;
  }
  if (normalizedSchemaId === JSON_SCHEMA_DRAFT_07_ID) {
    return "draft-07" as const;
  }
  throw new Error("MCP tool input schema dialect is unsupported");
}

function createMcpArgumentValidator(inputSchema: object) {
  const options = {
    strict: false,
    validateFormats: true,
    validateSchema: true,
    allErrors: true,
  };
  const ajv =
    getMcpSchemaDialect(inputSchema) === "2020-12"
      ? new Ajv2020(options)
      : new Ajv(options);
  addFormats(ajv);
  const validate = ajv.compile(inputSchema);
  if ("$async" in validate && validate.$async === true) {
    throw new Error("MCP tool input schema cannot require async validation");
  }
  const validator: McpArgumentValidator = (input) => {
    if (validate(input) === true) {
      return { valid: true, errorMessage: undefined };
    }
    return {
      valid: false,
      errorMessage: ajv.errorsText(validate.errors),
    };
  };
  return validator;
}

function validateMcpToolArguments(
  inputSchema: object | undefined,
  args: Record<string, unknown>,
) {
  const serialized = JSON.stringify(args);
  if (
    new TextEncoder().encode(serialized).byteLength > MAX_MCP_ARGUMENT_BYTES
  ) {
    throw new Error("MCP tool arguments exceed the maximum size");
  }
  assertMcpArgumentLimits(args);
  if (!inputSchema || Array.isArray(inputSchema)) {
    throw new Error("MCP tool input schema is missing or invalid");
  }
  let validate = mcpArgumentValidators.get(inputSchema);
  try {
    if (!validate) {
      validate = createMcpArgumentValidator(inputSchema);
      mcpArgumentValidators.set(inputSchema, validate);
    }
  } catch {
    throw new Error("MCP tool input schema is invalid");
  }
  const validation = validate(args);
  if (!validation.valid) {
    throw new Error(`Invalid MCP tool arguments: ${validation.errorMessage}`);
  }
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatError(error: unknown) {
  return error instanceof Error
    ? `${error.name}: ${error.message}`
    : String(error);
}

function isRetryableMcpInitializationError(error: unknown): boolean {
  const pending = [error];
  const seen = new Set<unknown>();

  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || seen.has(current)) {
      continue;
    }
    seen.add(current);

    if (current instanceof Error) {
      const message = current.message.toLowerCase();
      if (
        (current.name === "TypeError" && message.includes("fetch failed")) ||
        message.includes("connect timeout") ||
        message.includes("connection timeout") ||
        message.includes("timeout")
      ) {
        return true;
      }
      if (current.cause) {
        pending.push(current.cause);
      }
    }

    if (typeof current === "object") {
      const value = current as {
        cause?: unknown;
        code?: unknown;
        errno?: unknown;
      };
      for (const code of [value.code, value.errno]) {
        if (
          typeof code === "string" &&
          RETRYABLE_MCP_INITIALIZATION_ERROR_CODES.has(code)
        ) {
          return true;
        }
      }
      if (value.cause) {
        pending.push(value.cause);
      }
    }
  }

  return false;
}

async function createInitializedClientWithRetry(
  clientId: string,
  serverConfig: ServerConfig,
) {
  for (
    let attemptIndex = 0;
    attemptIndex <= MCP_INITIALIZATION_RETRY_DELAYS_MS.length;
    attemptIndex += 1
  ) {
    let client: Awaited<ReturnType<typeof createClient>> | null = null;
    try {
      client = await createClient(clientId, serverConfig);
      const tools = await listTools(client);
      return { client, tools };
    } catch (error) {
      if (client) {
        try {
          await removeClient(client);
        } catch (closeError) {
          logger.error(
            `Failed to close client [${clientId}] after initialization error: ${closeError}`,
          );
        }
      }

      const retryDelayMs = MCP_INITIALIZATION_RETRY_DELAYS_MS[attemptIndex];
      if (
        retryDelayMs === undefined ||
        !isRetryableMcpInitializationError(error)
      ) {
        throw error;
      }

      logger.info(
        `Retrying initialization for client [${clientId}] in ${retryDelayMs}ms after ${formatError(
          error,
        )} (attempt ${attemptIndex + 2}/${
          MCP_INITIALIZATION_RETRY_DELAYS_MS.length + 1
        })`,
      );
      await delay(retryDelayMs);
    }
  }

  throw new Error(`Failed to initialize client [${clientId}]`);
}

type McpAuthScope = "use" | "manage";

async function auth(scope: McpAuthScope = "use") {
  const serverConfig = getServerSideConfig();
  if (!serverConfig.enableMcp) {
    throw new Error("MCP is disabled");
  }

  if (!serverConfig.needCode) {
    if (scope === "manage" && process.env.NODE_ENV === "production") {
      throw new Error("Administrator access is required to manage MCP");
    }
    return { authorized: true };
  }

  const sessionCookie = cookies().get(ACCESS_SESSION_COOKIE_NAME)?.value;
  const accessProfile = resolveAccessSessionCookieValue(sessionCookie);
  if (!accessProfile) {
    throw new Error("Unauthorized MCP action");
  }
  if (scope === "manage" && accessProfile.tier !== "admin") {
    throw new Error("Administrator access is required to manage MCP");
  }

  return { authorized: true, accessProfile };
}

async function readMcpConfigFromFile(): Promise<McpConfigData> {
  try {
    const configStr = await fs.readFile(CONFIG_PATH, "utf-8");
    return normalizeMcpConfig(
      mergeMcpConfig(BUILTIN_MCP_CONFIG, JSON.parse(configStr)),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      logger.error(`Failed to load MCP config, using default config: ${error}`);
    }
    return normalizeMcpConfig(BUILTIN_MCP_CONFIG);
  }
}

// 获取客户端状态
export async function getClientsStatus(): Promise<
  Record<string, ServerStatusResponse>
> {
  await auth("manage");
  const config = await readMcpConfigFromFile();
  const result: Record<string, ServerStatusResponse> = {};

  for (const clientId of Object.keys(config.mcpServers)) {
    const status = clientsMap.get(clientId);
    const serverConfig = config.mcpServers[clientId];

    if (!serverConfig) {
      result[clientId] = { status: "undefined", errorMsg: null };
      continue;
    }

    if (!status) {
      if (serverConfig.status === "paused") {
        result[clientId] = { status: "paused", errorMsg: null };
        continue;
      }

      result[clientId] = { status: "undefined", errorMsg: null };
      continue;
    }

    if (
      status.client === null &&
      status.tools === null &&
      status.errorMsg === null
    ) {
      result[clientId] = { status: "initializing", errorMsg: null };
      continue;
    }

    if (status.errorMsg) {
      result[clientId] = { status: "error", errorMsg: status.errorMsg };
      continue;
    }

    if (status.client) {
      result[clientId] = { status: "active", errorMsg: null };
      continue;
    }

    result[clientId] = { status: "error", errorMsg: "Client not found" };
  }

  return result;
}

// 获取客户端工具
export async function getClientTools(clientId: string) {
  await auth("manage");
  if (isRetiredMcpServer(clientId)) return null;
  return clientsMap.get(clientId)?.tools ?? null;
}

// 获取可用客户端数量
export async function getAvailableClientsCount() {
  await auth();
  let count = 0;
  clientsMap.forEach((map, clientId) => {
    if (!isRetiredMcpServer(clientId) && !map.errorMsg) count++;
  });
  return count;
}

// 获取所有客户端工具
export async function getAllTools() {
  await auth();
  const result = [];
  for (const [clientId, status] of clientsMap.entries()) {
    if (isRetiredMcpServer(clientId)) continue;
    result.push({
      clientId,
      tools: status.tools,
    });
  }
  return result;
}

// Chat only needs a non-sensitive projection of the runtime/config state.
// Raw commands, URLs, headers, arguments, and environment values remain admin-only.
export async function getMcpChatServerStates(): Promise<
  Record<string, McpChatServerState>
> {
  await auth();
  const config = await readMcpConfigFromFile();
  const result: Record<string, McpChatServerState> = {};

  for (const [clientId, serverConfig] of Object.entries(config.mcpServers)) {
    const runtime = clientsMap.get(clientId);
    const status =
      serverConfig.status === "paused"
        ? "paused"
        : runtime?.errorMsg
        ? "error"
        : runtime?.client
        ? "active"
        : runtime && runtime.errorMsg === null
        ? "initializing"
        : "undefined";
    result[clientId] = {
      status,
      chatDefaultEnabled: serverConfig.chatDefaultEnabled !== false,
    };
  }

  return result;
}

// 初始化单个客户端
async function initializeSingleClientLocked(
  clientId: string,
  serverConfig: ServerConfig,
) {
  assertMcpServerIsSupported(clientId);
  // 如果服务器状态是暂停，则不初始化
  if (serverConfig.status === "paused") {
    logger.info(`Skipping initialization for paused client [${clientId}]`);
    return;
  }

  const currentClient = clientsMap.get(clientId);
  if (currentClient?.client && !currentClient.errorMsg) {
    return;
  }

  logger.info(`Initializing client [${clientId}]...`);

  // 先设置初始化状态
  clientsMap.set(clientId, {
    client: null,
    tools: null,
    errorMsg: null, // null 表示正在初始化
  });

  try {
    const { client, tools } = await createInitializedClientWithRetry(
      clientId,
      serverConfig,
    );
    logger.info(
      `Supported tools for [${clientId}]: ${JSON.stringify(tools, null, 2)}`,
    );
    clientsMap.set(clientId, { client, tools, errorMsg: null });
    logger.success(`Client [${clientId}] initialized successfully`);
  } catch (error) {
    clientsMap.set(clientId, {
      client: null,
      tools: null,
      errorMsg: error instanceof Error ? error.message : String(error),
    });
    logger.error(`Failed to initialize client [${clientId}]`);
    throw error;
  }
}

async function initializeSingleClient(clientId: string) {
  return runMcpClientLifecycle(clientId, async () => {
    const currentConfig = await readMcpConfigFromFile();
    const serverConfig = currentConfig.mcpServers[clientId];
    if (!serverConfig) {
      throw new Error(`Server ${clientId} not found`);
    }
    return initializeSingleClientLocked(clientId, serverConfig);
  });
}

/**
 * Remove a client from the executable registry before closing its transport.
 * A transport close can reject (for example when the child process has already
 * exited), but no caller should be able to execute against that stale client
 * while the close is pending or after it fails.
 */
async function detachClient(clientId: string) {
  const current = clientsMap.get(clientId);
  clientsMap.delete(clientId);
  if (current?.client) {
    await removeClient(current.client);
  }
}

function detachRetiredClientsBestEffort() {
  RETIRED_MCP_SERVER_IDS.forEach((clientId) => {
    const current = clientsMap.get(clientId);
    clientsMap.delete(clientId);
    if (!current?.client) return;
    void removeClient(current.client).catch((error) => {
      logger.error(
        `Failed to close retired client [${clientId}]: ${formatError(error)}`,
      );
    });
  });
}

// 初始化系统
export async function initializeMcpSystem(): Promise<void> {
  // This Server Action is available to chat users. Only the management
  // endpoints may return raw configuration or per-client diagnostics.
  await auth();
  const pendingInitializeMcpSystemPromise = getInitializeMcpSystemPromise();
  if (pendingInitializeMcpSystemPromise) {
    logger.info("MCP system initialization already in progress, reusing...");
    return pendingInitializeMcpSystemPromise;
  }

  const initializeMcpSystemPromise = (async (): Promise<void> => {
    logger.info("MCP Actions starting...");
    try {
      detachRetiredClientsBestEffort();
      const config = await readMcpConfigFromFile();
      // 初始化所有客户端
      const initializationResults = await Promise.allSettled(
        Object.keys(config.mcpServers).map((clientId) =>
          initializeSingleClient(clientId),
        ),
      );
      const failure = initializationResults.find(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      if (failure) throw failure.reason;
    } catch {
      logger.error("Failed to initialize MCP system");
      throw new Error("MCP initialization failed");
    } finally {
      setInitializeMcpSystemPromise(null);
    }
  })();

  setInitializeMcpSystemPromise(initializeMcpSystemPromise);
  return initializeMcpSystemPromise;
}

// 添加服务器
export async function addMcpServer(clientId: string, config: ServerConfig) {
  await auth("manage");
  assertMcpServerIsSupported(clientId);
  try {
    return await runMcpClientLifecycle(clientId, async () => {
      let shouldInitialize = false;
      const newConfig = await mutateMcpConfig((currentConfig) => {
        const existingConfig = currentConfig.mcpServers[clientId];
        const status = config.status ?? existingConfig?.status ?? "active";
        const nextServerConfig: ServerConfig = {
          ...config,
          status,
        };
        // Any non-paused edit replaces the runtime client so credentials,
        // headers, args, URL, and env are never served from an old snapshot.
        shouldInitialize = nextServerConfig.status !== "paused";
        return {
          ...currentConfig,
          mcpServers: {
            ...currentConfig.mcpServers,
            [clientId]: nextServerConfig,
          },
        };
      });

      const serverConfig = newConfig.mcpServers[clientId];
      if (serverConfig) {
        await detachClient(clientId);
        if (shouldInitialize) {
          await initializeSingleClientLocked(clientId, serverConfig);
        }
      }
      return newConfig;
    });
  } catch (error) {
    logger.error(`Failed to add server [${clientId}]: ${error}`);
    throw error;
  }
}

export async function activateMcpClient(clientId: string) {
  await auth("manage");
  await runMcpClientLifecycle(clientId, async () => {
    const currentConfig = await readMcpConfigFromFile();
    const serverConfig = currentConfig.mcpServers[clientId];
    if (!serverConfig) {
      throw new Error(`Server ${clientId} not found`);
    }
    await initializeSingleClientLocked(
      clientId,
      getExecutableServerConfig(clientId, serverConfig),
    );
  });
}

export async function deactivateMcpClient(clientId: string) {
  await auth("manage");
  await runMcpClientLifecycle(clientId, async () => {
    await detachClient(clientId);
  });
}

// 暂停服务器
export async function pauseMcpServer(clientId: string) {
  await auth("manage");
  try {
    return await runMcpClientLifecycle(clientId, async () => {
      const newConfig = await mutateMcpConfig((currentConfig) => {
        const serverConfig = currentConfig.mcpServers[clientId];
        if (!serverConfig) {
          throw new Error(`Server ${clientId} not found`);
        }
        return {
          ...currentConfig,
          mcpServers: {
            ...currentConfig.mcpServers,
            [clientId]: {
              ...serverConfig,
              status: "paused",
            },
          },
        };
      });

      await detachClient(clientId);
      return newConfig;
    });
  } catch (error) {
    logger.error(`Failed to pause server [${clientId}]: ${error}`);
    throw error;
  }
}

// 恢复服务器
export async function resumeMcpServer(clientId: string): Promise<void> {
  await auth("manage");
  try {
    await runMcpClientLifecycle(clientId, async () => {
      const currentConfig = await readMcpConfigFromFile();
      const serverConfig = currentConfig.mcpServers[clientId];
      if (!serverConfig) {
        throw new Error(`Server ${clientId} not found`);
      }

      logger.info(`Trying to initialize client [${clientId}]...`);
      try {
        await initializeSingleClientLocked(clientId, {
          ...serverConfig,
          status: "active",
        });
        await mutateMcpConfig((latestConfig) => {
          const latestServerConfig = latestConfig.mcpServers[clientId];
          if (!latestServerConfig) {
            throw new Error(`Server ${clientId} not found`);
          }
          return {
            ...latestConfig,
            mcpServers: {
              ...latestConfig.mcpServers,
              [clientId]: {
                ...latestServerConfig,
                status: "active" as const,
              },
            },
          };
        });
      } catch (error) {
        await mutateMcpConfig((failedConfig) => {
          const failedServerConfig = failedConfig.mcpServers[clientId];
          if (!failedServerConfig) return failedConfig;
          return {
            ...failedConfig,
            mcpServers: {
              ...failedConfig.mcpServers,
              [clientId]: {
                ...failedServerConfig,
                status: "error" as const,
              },
            },
          };
        });

        clientsMap.set(clientId, {
          client: null,
          tools: null,
          errorMsg: error instanceof Error ? error.message : String(error),
        });
        logger.error(`Failed to initialize client [${clientId}]`);
        throw error;
      }
    });
  } catch (error) {
    logger.error(`Failed to resume server [${clientId}]: ${error}`);
    throw error;
  }
}

// 移除服务器
export async function removeMcpServer(clientId: string) {
  await auth("manage");
  try {
    return await runMcpClientLifecycle(clientId, async () => {
      const newConfig = await mutateMcpConfig((currentConfig) => {
        const { [clientId]: _, ...rest } = currentConfig.mcpServers;
        return {
          ...currentConfig,
          mcpServers: rest,
        };
      });

      await detachClient(clientId);
      return newConfig;
    });
  } catch (error) {
    logger.error(`Failed to remove server [${clientId}]: ${error}`);
    throw error;
  }
}

// 重启所有客户端
export async function restartAllClients() {
  await auth("manage");
  logger.info("Restarting all clients...");
  try {
    detachRetiredClientsBestEffort();
    const configBeforeRestart = await readMcpConfigFromFile();
    const clientIds = new Set([
      ...clientsMap.keys(),
      ...Object.keys(configBeforeRestart.mcpServers),
    ]);

    await Promise.all(
      Array.from(clientIds, (clientId) =>
        runMcpClientLifecycle(clientId, async () => {
          await detachClient(clientId);

          const latestConfig = await readMcpConfigFromFile();
          const latestServerConfig = latestConfig.mcpServers[clientId];
          if (latestServerConfig) {
            await initializeSingleClientLocked(clientId, latestServerConfig);
          }
        }),
      ),
    );
    return readMcpConfigFromFile();
  } catch (error) {
    logger.error(`Failed to restart clients: ${error}`);
    throw error;
  }
}

// 执行 MCP 请求
export async function executeMcpAction(
  clientId: string,
  request: McpRequestMessage,
) {
  await auth();
  assertMcpServerIsSupported(clientId);
  if (
    request.method !== "tools/call" ||
    !request.params ||
    typeof request.params.name !== "string" ||
    request.params.name.length === 0 ||
    (request.params.arguments !== undefined &&
      (typeof request.params.arguments !== "object" ||
        request.params.arguments === null ||
        Array.isArray(request.params.arguments)))
  ) {
    throw new Error("Invalid MCP tool request");
  }
  try {
    return await runMcpClientLifecycle(clientId, async () => {
      const currentConfig = await readMcpConfigFromFile();
      const serverConfig = currentConfig.mcpServers[clientId];
      if (!serverConfig) {
        throw new Error(`Server ${clientId} not found`);
      }
      const executableServerConfig = getExecutableServerConfig(
        clientId,
        serverConfig,
      );

      const client = clientsMap.get(clientId);

      if (!client?.client) {
        throw new Error(`Client ${clientId} not found`);
      }
      const tool = client.tools?.tools.find(
        (tool) => tool.name === request.params.name,
      );
      if (!tool) {
        throw new Error("MCP tool is not available");
      }
      validateMcpToolArguments(
        tool.inputSchema,
        request.params.arguments ?? {},
      );
      logger.info(`Executing request for [${clientId}]`);
      return executeRequest(client.client, request);
    });
  } catch (error) {
    logger.error(`Failed to execute request for [${clientId}]: ${error}`);
    throw error;
  }
}

// 获取 MCP 配置文件
export async function getMcpConfigFromFile(): Promise<McpConfigData> {
  await auth("manage");
  return readMcpConfigFromFile();
}

async function mutateMcpConfig(
  mutate: (currentConfig: McpConfigData) => McpConfigData,
): Promise<McpConfigData> {
  return runMcpConfigMutation(async () => {
    const currentConfig = await readMcpConfigFromFile();
    const nextConfig = normalizeMcpConfig(mutate(currentConfig));
    await updateMcpConfig(nextConfig);
    return nextConfig;
  });
}

// 更新 MCP 配置文件
async function updateMcpConfig(config: McpConfigData): Promise<void> {
  const normalizedConfig = normalizeMcpConfig(config);
  const temporaryPath = `${CONFIG_PATH}.${
    process.pid
  }.${Date.now()}-${configWriteSequence++}.tmp`;
  try {
    // 确保目录存在
    await fs.mkdir(path.dirname(CONFIG_PATH), { recursive: true });
    await fs.writeFile(
      temporaryPath,
      JSON.stringify(normalizedConfig, null, 2),
    );
    await fs.rename(temporaryPath, CONFIG_PATH);
  } catch (error) {
    await fs.unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
}

// Expose only the navigation state. Each management action still enforces auth.
export async function getMcpManagementAccess() {
  if (!getServerSideConfig().enableMcp) return "disabled" as const;
  try {
    await auth("manage");
    return "allowed" as const;
  } catch {
    return "denied" as const;
  }
}

export async function isMcpEnabled() {
  await auth();
  try {
    const serverConfig = getServerSideConfig();
    return serverConfig.enableMcp;
  } catch (error) {
    logger.error(`Failed to check MCP status: ${error}`);
    return false;
  }
}
