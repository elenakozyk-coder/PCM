import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { getOpenRouterStatus, type OpenRouterStatus } from "./openrouterApi";
import { OPENROUTER_CONFIG_EVENT, OPENROUTER_CONFIG_KEY, openRouterConfigService, validModelId } from "./openRouterConfigService";
import { getOpenRouterProxyStatus } from "./openRouterService";
import type { User, Workspace } from "./types";
import type { OpenRouterConfig, OpenRouterConnection } from "./types/openrouter";

type OpenRouterContextValue = {
  connection: OpenRouterConnection;
  getConnection: () => OpenRouterConnection;
  ready: boolean;
  loading: boolean;
  serverStatus: OpenRouterStatus | null;
  setServerStatus: (status: OpenRouterStatus) => void;
  saveConfig: (partial: Partial<OpenRouterConfig>) => OpenRouterConfig;
};

const OpenRouterContext = createContext<OpenRouterContextValue | null>(null);

export function OpenRouterProvider({ workspace, user, children }: {
  workspace: Workspace;
  user: User;
  children: ReactNode;
}) {
  const scope = user.id + ":" + workspace.id;
  const [config, setConfig] = useState(() => openRouterConfigService.getConfig(scope));
  const [serverStatus, setServerStatus] = useState<OpenRouterStatus | null>(null);
  const [proxyEnabled, setProxyEnabled] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const sync = () => setConfig(openRouterConfigService.getConfig(scope));
    const onStorage = (event: StorageEvent) => {
      if (event.key === OPENROUTER_CONFIG_KEY || event.key === null) sync();
    };
    window.addEventListener(OPENROUTER_CONFIG_EVENT, sync);
    window.addEventListener("storage", onStorage);
    sync();
    return () => {
      window.removeEventListener(OPENROUTER_CONFIG_EVENT, sync);
      window.removeEventListener("storage", onStorage);
    };
  }, [scope]);

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    void Promise.allSettled([
      getOpenRouterStatus(workspace.id, signal),
      getOpenRouterProxyStatus(workspace.id, signal),
    ]).then(([status, proxy]) => {
      if (controller.signal.aborted) return;
      if (status.status === "fulfilled") setServerStatus(status.value);
      if (proxy.status === "fulfilled") setProxyEnabled(proxy.value);
      setLoading(false);
    });
    return () => controller.abort();
  }, [workspace.id]);

  function effective(value: OpenRouterConfig): OpenRouterConnection {
    const serverConfigured = serverStatus?.source === "workspace" || serverStatus?.source === "server";
    const serverModel = serverConfigured && validModelId(serverStatus.model) && !openRouterConfigService.hasSavedConfig(scope)
      ? serverStatus.model : null;
    return {
      scope, workspaceId: workspace.id,
      config: serverModel ? { ...value, selectedModel: serverModel } : value,
      proxyEnabled, serverConfigured, freeOnly: !!serverStatus?.free_only && serverStatus?.source === "server",
    };
  }

  const connection = effective(config);
  return <OpenRouterContext.Provider value={{
    connection, getConnection: () => effective(openRouterConfigService.getConfig(scope)),
    ready: !!(connection.config.apiKey || connection.serverConfigured && proxyEnabled),
    loading, serverStatus, setServerStatus,
    saveConfig(partial) {
      const next = openRouterConfigService.saveConfig(scope, { selectedModel: connection.config.selectedModel, ...partial });
      setConfig(next);
      return next;
    },
  }}>
    {children}
  </OpenRouterContext.Provider>;
}

export function useOpenRouter() {
  const value = useContext(OpenRouterContext);
  if (!value) throw new Error("OpenRouterProvider is required");
  return value;
}
