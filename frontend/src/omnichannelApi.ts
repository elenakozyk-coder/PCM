import { json, request, workspacePath } from "./api";

export type PromImport = {
  id: string;
  request_key: string;
  status:
    "queued" | "fetching" | "waiting" | "completed" | "failed" | "cancelled";
  scanned: number;
  created: number;
  skipped: number;
  errors: number;
  pages: number;
  message: string;
  next_attempt: string;
};
export type Feed = {
  id: string;
  destination: string;
  currency: string;
  enabled: boolean;
  url: string;
  ready: boolean;
  pending_changes: boolean;
  generated_at: string | null;
  next_refresh_at: string;
  message: string;
  summary: {
    included?: number;
    excluded?: number;
    reasons?: Record<string, number>;
    warnings?: Record<string, number>;
    examples?: { sku: string; reason: string }[];
  };
};
export type Feeds = {
  items: Feed[];
  can_manage: boolean;
  cache: "redis" | "database";
  interval_seconds: number;
  workers_enabled: boolean;
  local_only: boolean;
};
export const importActive = (job: PromImport | null) =>
  !!job && ["queued", "fetching", "waiting"].includes(job.status);
export const listPromImports = (wid: string, signal?: AbortSignal) =>
  request<{ items: PromImport[] }>(workspacePath(wid, "/prom/imports"), {
    signal,
  });
export const startPromImport = (wid: string, key: string) =>
  request<PromImport>(
    workspacePath(wid, "/prom/imports"),
    json("POST", { request_key: key }),
  );
export const controlPromImport = (
  wid: string,
  id: string,
  action: "cancel" | "resume",
) =>
  request<PromImport>(
    workspacePath(wid, `/prom/imports/${id}/${action}`),
    json("POST"),
  );
export const listFeeds = (wid: string, signal?: AbortSignal) =>
  request<Feeds>(workspacePath(wid, "/feeds"), { signal });
export const createFeed = (
  wid: string,
  destination: string,
  currency: string,
) =>
  request<Feed>(
    workspacePath(wid, "/feeds"),
    json("POST", { destination, currency }),
  );
export const updateFeed = (
  wid: string,
  feed: Feed,
  enabled: boolean,
  currency = feed.currency,
) =>
  request<Feed>(
    workspacePath(wid, `/feeds/${feed.id}`),
    json("PATCH", { enabled, currency }),
  );
export const rotateFeed = (wid: string, id: string) =>
  request<Feed>(workspacePath(wid, `/feeds/${id}/rotate`), json("POST"));
