import { useEffect, useMemo, useReducer, useState, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { Path } from "../../constant";
import Locale, { getLang } from "../../locales";
import {
  addMcpServer,
  getClientsStatus,
  getClientTools,
  getMcpConfigFromFile,
  getMcpManagementAccess,
  pauseMcpServer,
  restartAllClients,
  resumeMcpServer,
} from "../../mcp/actions";
import type {
  ListToolsResponse,
  McpConfigData,
  PresetServer,
  ServerStatusResponse,
} from "../../mcp/types";
import { useAccessStore } from "../../store/access";
import { useChatStore } from "../../store/chat";
import { monitorMcpStatus } from "./status-monitor";
import { showConfirm, showToast } from "../ui-lib-actions";
import {
  buildConfiguredServerConfig,
  buildServerConfigFromPreset,
  buildUserConfigFromServer,
  validMcpPath,
} from "./helpers";
import { getPresetServersForLang } from "./presets";

interface MarketState {
  clientStatuses: Record<string, ServerStatusResponse>;
  config?: McpConfigData;
  editingServerId?: string;
  isLoading: boolean;
  loadingStates: Record<string, string>;
  error?: string;
  searchText: string;
  tools: ListToolsResponse | null;
  toolsError: string | null;
  toolsLoading: boolean;
  userConfig: Record<string, any>;
  viewingServerId?: string;
}

type MarketAction =
  | { type: "close-config" }
  | { type: "close-tools" }
  | { type: "init-failed"; error: string }
  | { type: "init-start" }
  | {
      type: "init-success";
      clientStatuses: Record<string, ServerStatusResponse>;
      config: McpConfigData;
    }
  | {
      type: "open-config";
      editingServerId: string;
      userConfig: Record<string, any>;
    }
  | { type: "open-tools"; viewingServerId: string }
  | { type: "set-config"; config: McpConfigData }
  | {
      type: "set-loading-state";
      id: string;
      message: string | null;
    }
  | { type: "set-search-text"; searchText: string }
  | {
      type: "set-statuses";
      clientStatuses: Record<string, ServerStatusResponse>;
    }
  | { type: "set-tools"; tools: ListToolsResponse | null }
  | { type: "set-tools-error"; toolsError: string }
  | { type: "set-user-config"; userConfig: Record<string, any> };

const initialMarketState: MarketState = {
  clientStatuses: {},
  isLoading: false,
  loadingStates: {},

  searchText: "",
  tools: null,
  toolsError: null,
  toolsLoading: false,
  userConfig: {},
};

async function ensureMcpAccessSession() {
  const accessStore = useAccessStore.getState();
  if (!accessStore.needCode || !accessStore.hasValidAccessCode()) return;

  await accessStore.validateAccessCode();
}

function updateLoadingStates(
  loadingStates: Record<string, string>,
  id: string,
  message: string | null,
) {
  if (message === null) {
    const { [id]: _removed, ...rest } = loadingStates;
    return rest;
  }

  return { ...loadingStates, [id]: message };
}

function marketReducer(state: MarketState, action: MarketAction): MarketState {
  switch (action.type) {
    case "close-config":
      return { ...state, editingServerId: undefined, userConfig: {} };
    case "close-tools":
      return {
        ...state,
        toolsLoading: false,
        viewingServerId: undefined,
      };
    case "init-failed":
      return { ...initialMarketState, error: action.error };
    case "init-start":
      return { ...initialMarketState, isLoading: true };
    case "init-success":
      return {
        ...state,
        clientStatuses: action.clientStatuses,
        config: action.config,
        isLoading: false,
      };
    case "open-config":
      return {
        ...state,
        editingServerId: action.editingServerId,
        userConfig: action.userConfig,
      };
    case "open-tools":
      return {
        ...state,
        tools: null,
        toolsError: null,
        toolsLoading: true,
        viewingServerId: action.viewingServerId,
      };
    case "set-config":
      return { ...state, config: action.config };
    case "set-loading-state":
      return {
        ...state,
        isLoading: !!action.message,
        loadingStates: updateLoadingStates(
          state.loadingStates,
          action.id,
          action.message,
        ),
      };
    case "set-search-text":
      return { ...state, searchText: action.searchText };
    case "set-statuses":
      return { ...state, clientStatuses: action.clientStatuses };
    case "set-tools":
      return {
        ...state,
        tools: action.tools,
        toolsError: null,
        toolsLoading: false,
      };
    case "set-tools-error":
      return {
        ...state,
        tools: null,
        toolsError: action.toolsError,
        toolsLoading: false,
      };
    case "set-user-config":
      return { ...state, userConfig: action.userConfig };
    default:
      return state;
  }
}

export function useMcpMarketController() {
  const navigate = useNavigate();
  const [state, dispatch] = useReducer(marketReducer, initialMarketState);
  const presetServers = useMemo(() => getPresetServersForLang(getLang()), []);
  const editingPreset = presetServers.find(
    (server) => server.id === state.editingServerId,
  );

  const [attempt, setAttempt] = useState(0);
  const [stale, setStale] = useState(false);
  const monitor = useRef<ReturnType<typeof monitorMcpStatus>>();
  const toolsRevision = useRef(0);
  const copy = Locale.Mcp.Market;
  useEffect(() => {
    let cancelled = false;
    async function loadInitialState() {
      dispatch({ type: "init-start" });
      setStale(false);
      try {
        await ensureMcpAccessSession();
        if (cancelled) return;
        const access = await getMcpManagementAccess();
        if (cancelled) return;
        if (access !== "allowed") {
          dispatch({
            type: "init-failed",
            error: access === "disabled" ? copy.Disabled : copy.Denied,
          });
          return;
        }
        const [config, clientStatuses] = await Promise.all([
          getMcpConfigFromFile(),
          getClientsStatus(),
        ]);
        if (cancelled) return;
        dispatch({ type: "init-success", config, clientStatuses });
        monitor.current = monitorMcpStatus(getClientsStatus, (statuses) => {
          setStale(!statuses);
          if (statuses)
            dispatch({ type: "set-statuses", clientStatuses: statuses });
        });
      } catch {
        if (!cancelled)
          dispatch({ type: "init-failed", error: copy.Errors.InitFailed });
      }
    }
    void loadInitialState();
    return () => {
      cancelled = true;
      monitor.current?.stop();
    };
  }, [attempt, copy]);

  const updateLoadingState = (id: string, message: string | null) => {
    dispatch({ type: "set-loading-state", id, message });
    if (!message) monitor.current?.refresh();
  };

  const openConfigModal = (serverId: string) => {
    const preset = presetServers.find((server) => server.id === serverId);
    dispatch({
      type: "open-config",
      editingServerId: serverId,
      userConfig: buildUserConfigFromServer(preset, state.config, serverId),
    });
  };

  const saveServerConfig = async () => {
    const editingServerId = state.editingServerId;
    const preset = presetServers.find(
      (server) => server.id === editingServerId,
    );
    if (!preset || !preset.configSchema || !editingServerId) return;

    const invalid = Object.entries(preset.configSchema.properties).some(
      ([key, prop]) => {
        const value = state.userConfig[key];
        const param = preset.argsMapping?.[key]?.param;
        if (param === "--directory" || param === "--db-path")
          return !validMcpPath(value);
        if (prop.type === "array") {
          const items = Array.isArray(value) ? value : [];
          return (
            items.length < (prop.minItems ?? (prop.required ? 1 : 0)) ||
            items.some((item) => !validMcpPath(item))
          );
        }
        return prop.type === "string" && prop.required && !value?.trim();
      },
    );
    if (invalid) {
      showToast(copy.Required);
      return;
    }
    try {
      updateLoadingState(editingServerId, copy.Operations.Updating);
      const serverConfig = buildConfiguredServerConfig(
        preset,
        state.userConfig,
      );
      const config = await addMcpServer(editingServerId, serverConfig);
      dispatch({ type: "set-config", config });
      useChatStore.getState().resetMcpCache();
      dispatch({ type: "close-config" });
      showToast(Locale.Mcp.Market.Errors.ConfigUpdateSuccess);
    } catch {
      showToast(copy.Errors.SaveFailed);
    } finally {
      updateLoadingState(editingServerId, null);
    }
  };

  const loadTools = async (id: string) => {
    const current = ++toolsRevision.current;
    try {
      dispatch({ type: "open-tools", viewingServerId: id });
      const tools = await getClientTools(id);
      if (current !== toolsRevision.current) return;
      if (tools) {
        dispatch({ type: "set-tools", tools });
      } else {
        throw new Error("Failed to load tools");
      }
    } catch {
      if (current !== toolsRevision.current) return;
      dispatch({
        type: "set-tools-error",
        toolsError: Locale.Mcp.Market.Errors.ToolsLoadFailed,
      });
    }
  };

  const addServer = async (preset: PresetServer) => {
    if (preset.configurable) {
      openConfigModal(preset.id);
      return;
    }

    try {
      updateLoadingState(preset.id, copy.Operations.Creating);
      const serverConfig = buildServerConfigFromPreset(preset);
      const config = await addMcpServer(preset.id, serverConfig);
      dispatch({ type: "set-config", config });
      useChatStore.getState().resetMcpCache();
    } catch {
      showToast(copy.Errors.SaveFailed);
    } finally {
      updateLoadingState(preset.id, null);
    }
  };

  const pauseServer = async (id: string) => {
    try {
      updateLoadingState(id, copy.Operations.Stopping);
      const config = await pauseMcpServer(id);
      dispatch({ type: "set-config", config });
      useChatStore.getState().resetMcpCache();
      showToast(Locale.Mcp.Market.Errors.StopSuccess);
    } catch {
      showToast(Locale.Mcp.Market.Errors.StopFailed);
    } finally {
      updateLoadingState(id, null);
    }
  };

  const restartServer = async (id: string) => {
    try {
      updateLoadingState(id, copy.Operations.Starting);
      await resumeMcpServer(id);
      useChatStore.getState().resetMcpCache();
    } catch {
      showToast(copy.Errors.StartFailed);
    } finally {
      updateLoadingState(id, null);
    }
  };

  const restartAllServers = async () => {
    if (!(await showConfirm(copy.RestartConfirm))) return;
    try {
      updateLoadingState("all", copy.Restarting);
      const config = await restartAllClients();
      dispatch({ type: "set-config", config });
      useChatStore.getState().resetMcpCache();
      showToast(Locale.Mcp.Market.Errors.RestartSuccess);
    } catch {
      showToast(Locale.Mcp.Market.Errors.RestartFailed);
    } finally {
      updateLoadingState("all", null);
    }
  };

  const navigateBack = () => {
    if (window.history.state?.idx) navigate(-1);
    else navigate(Path.Settings, { replace: true });
  };

  return {
    editingPreset,
    presetServers,
    state,
    addServer,
    closeConfig: () => dispatch({ type: "close-config" }),
    closeTools: () => {
      toolsRevision.current++;
      dispatch({ type: "close-tools" });
    },
    stale,
    retry: () =>
      state.config
        ? monitor.current?.refresh()
        : setAttempt((value) => value + 1),
    loadTools,
    navigateBack,
    openConfigModal,
    pauseServer,
    restartAllServers,
    restartServer,
    saveServerConfig,
    setSearchText: (searchText: string) =>
      dispatch({ type: "set-search-text", searchText }),
    setUserConfig: (userConfig: Record<string, any>) =>
      dispatch({ type: "set-user-config", userConfig }),
  };
}
