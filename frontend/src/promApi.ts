import { json, request, workspacePath } from "./api";

export type PromConnection = {
  configured: boolean;
  can_manage: boolean;
  supported_fields: string[];
  unchanged_fields: string[];
  can_create_products: boolean;
};
export type PromPreview = {
  card_id: string;
  sku: string;
  title: string;
  prom_product_id: string | null;
};
export type PromItem = {
  card_id: string;
  sku: string;
  status: "success" | "error" | "unknown";
  message: string;
  prom_product_id: string | null;
  http_status: number | null;
  retry_after: number | null;
};
export type PromResult = {
  run_id: string;
  status: "running" | "success" | "partial" | "error" | "unknown";
  items: PromItem[];
};
export const promPath = (workspaceId: string, suffix: string) =>
  workspacePath(workspaceId, "/prom" + suffix);

export const getPromConnection = (workspaceId: string, signal: AbortSignal) =>
  request<PromConnection>(promPath(workspaceId, "/connection"), { signal });
export const savePromToken = (workspaceId: string, token: string) =>
  request<{ configured: boolean }>(
    promPath(workspaceId, "/connection"),
    json("PUT", { prom_api_token: token.trim() }),
  );
export const testPromConnection = (workspaceId: string) =>
  request<{ message: string }>(
    promPath(workspaceId, "/connection/test"),
    json("POST"),
  );
export const getPromPreview = (
  workspaceId: string,
  cardIds: string[],
  signal: AbortSignal,
) =>
  request<{ items: PromPreview[] }>(promPath(workspaceId, "/preview"), {
    ...json("POST", { card_ids: cardIds }),
    signal,
  });

export function parsePromResult(value: unknown, cardIds: string[]): PromResult {
  const data = value as PromResult | null;
  const statuses = ["running", "success", "partial", "error", "unknown"];
  if (
    !data ||
    typeof data.run_id !== "string" ||
    !statuses.includes(data.status) ||
    !Array.isArray(data.items) ||
    data.items.some(
      (item) =>
        !item ||
        !cardIds.includes(item.card_id) ||
        typeof item.sku !== "string" ||
        !["success", "error", "unknown"].includes(item.status) ||
        typeof item.message !== "string",
    ) ||
    new Set(data.items.map((item) => item.card_id)).size !==
      data.items.length ||
    (data.status !== "running" && data.items.length !== cardIds.length)
  ) {
    throw new Error(
      "Сервер не підтвердив результат Prom API. Перевірте журнал перед повторним надсиланням",
    );
  }
  if (data.status !== "running") {
    const states = new Set(data.items.map((item) => item.status));
    const expected =
      states.size === 1 && states.has("success")
        ? "success"
        : states.has("success")
          ? "partial"
          : states.has("unknown")
            ? "unknown"
            : "error";
    if (data.status !== expected)
      throw new Error(
        "Сервер повернув суперечливий результат Prom API. Перевірте журнал",
      );
  }
  return data;
}

export async function pushToProm(
  workspaceId: string,
  cardIds: string[],
  requestKey: string,
  promIds: Record<string, string>,
) {
  const data = await request<unknown>(
    promPath(workspaceId, "/sync"),
    json("POST", {
      card_ids: cardIds,
      request_key: requestKey,
      prom_ids: promIds,
    }),
  );
  return parsePromResult(data, cardIds);
}

export async function recoverPromSync(
  workspaceId: string,
  requestKey: string,
  cardIds: string[],
) {
  const data = await request<unknown>(
    promPath(workspaceId, `/sync/${encodeURIComponent(requestKey)}`),
  );
  return parsePromResult(data, cardIds);
}
