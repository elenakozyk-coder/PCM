import { json, request, workspacePath } from "./api";
import { fetchCatalog } from "./catalogApi";
import { toProduct } from "./pcmProduct";
import { PCM_STORAGE_KEYS } from "./storageKeys";
import type { MarketplaceId, MarketplaceSyncStatus } from "./types";
import { validateProductForMarketplaces } from "./validateProductForMarketplaces";

export const SANDBOX_TOKENS: Record<MarketplaceId, string> = {
  rozetka: "SANDBOX-ROZETKA-2026",
  prom: "SANDBOX-PROM-2026",
  monomarket: "SANDBOX-MONO-2026",
};

export const MARKETPLACE_LABELS: Record<MarketplaceId, string> = {
  rozetka: "Rozetka", prom: "Prom.ua", monomarket: "Monomarket",
};

export type ConnectorStatus = {
  oauth: { google: boolean; apple: boolean; sandbox: boolean };
  smtp: boolean;
  ai: "openai" | "gemini" | null;
  marketplaces: Record<MarketplaceId, { configured: boolean; live: boolean; gateway: boolean }>;
};

export const syncStatusLabels: Record<MarketplaceSyncStatus, string> = {
  synced: "Успішно синхронізовано", validation_error: "Помилка валідації",
  not_configured: "Немає підтвердження", ready: "Готовий до синхронізації",
};

type Outcome = { id: string; sku: string; title: string; version: number; status: MarketplaceSyncStatus; reasons: string[] };
export interface SyncLogEntry {
  id: string;
  timestamp: string;
  marketplace: MarketplaceId;
  mode: "live_api" | "sandbox";
  totalChecked: number;
  syncedCount: number;
  failedCount: number;
  outcomes: Outcome[];
  warnings: Array<{ sku: string; title: string; reasons: string[] }>;
}

function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") as T ?? fallback;
  } catch {
    return fallback;
  }
}

const sandboxKey = (workspaceId: string) => PCM_STORAGE_KEYS.INTEGRATION_CONFIG + ":" + workspaceId;
const syncKey = (workspaceId: string) => PCM_STORAGE_KEYS.SYNC_HISTORY_LOG + ":" + workspaceId;

export function loadSandboxConnections(workspaceId: string): MarketplaceId[] {
  const data = read<MarketplaceId[]>(sandboxKey(workspaceId), []);
  return Array.isArray(data) ? data : [];
}

export function setSandboxConnection(workspaceId: string, channel: MarketplaceId, enabled: boolean) {
  const channels = new Set(loadSandboxConnections(workspaceId));
  if (enabled) channels.add(channel);
  else channels.delete(channel);
  localStorage.setItem(sandboxKey(workspaceId), JSON.stringify([...channels]));
  return [...channels];
}

export function loadSyncLogs(workspaceId: string): SyncLogEntry[] {
  const logs = read<SyncLogEntry[]>(syncKey(workspaceId), []);
  return Array.isArray(logs) ? logs : [];
}

export function latestSyncResults(workspaceId: string, id: string, version: number) {
  const statuses = new Map<MarketplaceId, { mode: SyncLogEntry["mode"]; status: MarketplaceSyncStatus }>();
  for (const log of loadSyncLogs(workspaceId)) {
    if (statuses.has(log.marketplace)) continue;
    const outcome = log.outcomes.find((entry) => entry.id === id && entry.version === version);
    if (outcome) statuses.set(log.marketplace, { mode: log.mode, status: outcome.status });
  }
  return statuses;
}

export function connectorStatus(workspaceId: string, signal?: AbortSignal) {
  return request<ConnectorStatus>(workspacePath(workspaceId, "/hybrid/connectors"), { signal });
}

export function saveConnector(workspaceId: string, connector: MarketplaceId | "openai" | "gemini", token: string) {
  return request(workspacePath(workspaceId, "/hybrid/connectors"), json("PUT", { connector, token }));
}

export async function syncMarketplace(
  workspaceId: string, channel: MarketplaceId, mode: SyncLogEntry["mode"],
  onProgress: (percent: number) => void,
) {
  const catalog = await fetchCatalog(workspaceId);
  const items = catalog.map((card) => ({ card, product: toProduct(card) })).filter(({ product }) => product.status === "active");
  const outcomes: Outcome[] = [];
  const limit = 20;
  for (let offset = 0; offset < items.length; offset += limit) {
    const ready: Outcome[] = [];
    for (const { card, product } of items.slice(offset, offset + limit)) {
      const listing = product.marketplaces[channel];
      const issues = validateProductForMarketplaces({
        ...product, title: listing.customTitle || product.title, price: listing.customPrice ?? product.price,
      }).map(({ message }) => message);
      if (!listing.enabled) issues.push("Увімкніть цей канал у картці товару");
      const result: Outcome = {
        id: card.id, sku: card.sku, title: card.title, version: card.version,
        status: issues.length ? "validation_error" : "ready", reasons: issues,
      };
      outcomes.push(result);
      if (!issues.length) ready.push(result);
    }
    if (mode === "sandbox") {
      await new Promise((resolve) => window.setTimeout(resolve, 350));
      for (const item of ready) item.status = "synced";
    } else if (ready.length) {
      try {
        const { results } = await request<{ results: { card_id: string; status: string; message: string }[] }>(
          workspacePath(workspaceId, `/hybrid/marketplaces/${channel}/sync`), json("POST", {
            card_ids: ready.map(({ id }) => id),
            versions: Object.fromEntries(ready.map(({ id, version }) => [id, version])),
          }),
        );
        const receipts = new Map(results.map((result) => [result.card_id, result]));
        for (const item of ready) {
          const receipt = receipts.get(item.id);
          item.status = receipt?.status === "success" ? "synced" : receipt?.status === "validation_error" ? "validation_error" : "not_configured";
          if (item.status !== "synced") item.reasons = [receipt?.message || "Провайдер не підтвердив доставку"];
        }
      } catch (cause) {
        for (const item of ready) {
          item.status = "not_configured";
          item.reasons = [(cause as Error).message];
        }
      }
    }
    onProgress(Math.min(100, Math.round((offset + limit) / items.length * 100)));
  }
  const warnings = outcomes.filter(({ status }) => status !== "synced")
    .map(({ sku, title, reasons }) => ({ sku, title, reasons }));
  const entry: SyncLogEntry = {
    id: crypto.randomUUID(), timestamp: new Date().toISOString(), marketplace: channel, mode,
    totalChecked: items.length, syncedCount: items.length - warnings.length, failedCount: warnings.length,
    warnings, outcomes,
  };
  onProgress(100);
  localStorage.setItem(syncKey(workspaceId), JSON.stringify([entry, ...loadSyncLogs(workspaceId)].slice(0, 25)));
  return entry;
}
