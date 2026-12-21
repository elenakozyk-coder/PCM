import { ApiError, json, request, workspacePath } from "./api";
import { compressImageToDataUrl } from "./imageProcessor";
import { imageKey, imageStorageService, uploadCachedPhoto } from "./imageStorageService";
import type { CardInput } from "./types";

export type Tickets = {
  remaining: number;
  monthly_limit: number | null;
  monthly_used: number;
  monthly_reserved: number;
  monthly_remaining: number;
  pack_remaining: number;
  pack_reserved: number;
  renew_at: string;
  can_order: boolean;
  payment_connected: boolean;
  billing_enabled?: boolean;
  packs: number[];
  ready: boolean;
  configured: boolean;
  provider?: string;
  message: string;
  orders: {
    id: string;
    quantity: number;
    status: string;
    created_at: string;
  }[];
};
export type MagicPayload = {
  request_key: string;
  draft: CardInput;
  asset_id: string | null;
  card_id: string | null;
  version: number | null;
};
export type MagicAction = {
  id: string;
  request_key: string;
  status:
    | "queued"
    | "processing"
    | "awaiting_unlock"
    | "succeeded"
    | "failed"
    | "cancelled";
  message: string;
  result: { product: CardInput; warnings: string[] } | null;
};
export type PendingMagic = {
  payload: MagicPayload;
  id?: string;
  uncertain?: boolean;
};
export function parseMagicAction(value: unknown): MagicAction {
  const result = value as MagicAction;
  if (
    !result ||
    typeof result.id !== "string" ||
    typeof result.request_key !== "string" ||
    ![
      "queued",
      "processing",
      "awaiting_unlock",
      "succeeded",
      "failed",
      "cancelled",
    ].includes(result.status)
  )
    throw new Error("Сервер не підтвердив AI-дію. Перевірте її стан");
  if (
    result.status === "succeeded" &&
    (!result.result ||
      !result.result.product ||
      typeof result.result.product.title !== "string" ||
      typeof result.result.product.sku !== "string" ||
      !Array.isArray(result.result.warnings))
  )
    throw new Error("AI-чернетка не відповідає очікуваній структурі");
  return result;
}
export const getTickets = (wid: string, signal?: AbortSignal) =>
  request<Tickets>(workspacePath(wid, "/ai/tickets"), { signal });
export async function startMagic(wid: string, payload: MagicPayload) {
  return parseMagicAction(
    await request(workspacePath(wid, "/ai/actions"), json("POST", payload)),
  );
}
export async function getMagic(
  wid: string,
  pending: PendingMagic,
  signal?: AbortSignal,
) {
  return parseMagicAction(
    await request(
      workspacePath(
        wid,
        pending.id
          ? `/ai/actions/${pending.id}`
          : `/ai/actions/by-key/${pending.payload.request_key}`,
      ),
      { signal },
    ),
  );
}
export async function cancelMagic(wid: string, id: string) {
  return parseMagicAction(
    await request(workspacePath(wid, `/ai/actions/${id}/cancel`), json("POST")),
  );
}
export async function uploadPhoto(wid: string, file: File, productId?: string) {
  const compressed = await compressImageToDataUrl(file);
  const staged = "pcm-media:" + imageKey(productId || wid, crypto.randomUUID());
  const durable = await imageStorageService.save(staged, compressed).then(() => true).catch(() => false);
  try {
    const result = await uploadCachedPhoto(wid, compressed, productId);
    if (durable) await imageStorageService.remove(staged).catch(() => {});
    return { ...result, queued: false };
  } catch (cause) {
    if (durable && cause instanceof ApiError && (cause.status === 0 || cause.status >= 500)) {
      return { url: staged, savedLocally: true, queued: true };
    }
    if (durable) await imageStorageService.remove(staged).catch(() => {});
    throw cause;
  }
}
