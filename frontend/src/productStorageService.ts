import { ApiError, json, request, workspacePath } from "./api";
import { imageStorageService, isPrivatePhoto, isStagedPhoto, removeCachedPhotos, uploadCachedPhoto } from "./imageStorageService";
import { PCM_STORAGE_KEYS } from "./storageKeys";
import { cardInput, type Card, type CardInput } from "./types";

export type CatalogScope = { workspaceId: string; userId: string; role?: string };
type PendingWrite = {
  id: string;
  card: Card;
  version?: number;
  removeOriginal?: boolean;
};
type CatalogCache = { cards: Card[]; pending: PendingWrite[] };

export function storageKey(scope: CatalogScope): string {
  return `${PCM_STORAGE_KEYS.PRODUCTS_PREFIX}${scope.workspaceId}:${scope.userId}:${scope.role || "viewer"}`;
}

function read(scope: CatalogScope): CatalogCache {
  try {
    const raw = localStorage.getItem(storageKey(scope));
    const data: unknown = raw ? JSON.parse(raw) : null;
    if (data && typeof data === "object" && "cards" in data && "pending" in data &&
        Array.isArray(data.cards) && Array.isArray(data.pending)) {
      const cards = (data.cards as Card[]).filter((card) => card?.workspace_id === scope.workspaceId);
      const pending = (data.pending as PendingWrite[]).filter((write) => write?.card?.workspace_id === scope.workspaceId);
      return { cards, pending };
    }
  } catch {
    // The online catalog remains available when browser storage is restricted.
  }
  return { cards: [], pending: [] };
}

function write(scope: CatalogScope, cache: CatalogCache): boolean {
  try {
    localStorage.setItem(storageKey(scope), JSON.stringify(cache));
    window.dispatchEvent(new Event("pcm-catalog-cache"));
    return true;
  } catch {
    return false;
  }
}

export function loadProducts(scope: CatalogScope): Card[] {
  const cache = read(scope);
  const pending = cache.pending.map((item) => item.card);
  return merge(pending, cache.cards);
}

export function cachedServerProducts(scope: CatalogScope): Card[] {
  return read(scope).cards;
}

function merge(fresh: Card[], existing: Card[]) {
  const ids = new Set(fresh.map((item) => item.id));
  return [...fresh, ...existing.filter((item) => !ids.has(item.id))];
}

export function saveProducts(scope: CatalogScope, products: Card[], replace = false): boolean {
  const cache = read(scope);
  return write(scope, { ...cache, cards: replace ? products : merge(products, cache.cards) });
}

export function removeProducts(scope: CatalogScope, ids: string[]) {
  const selected = new Set(ids);
  const cache = read(scope);
  write(scope, {
    cards: cache.cards.filter((item) => !selected.has(item.id)),
    pending: cache.pending.filter((item) => !selected.has(item.card.id)),
  });
}

export function pendingProducts(scope: CatalogScope) {
  return read(scope).pending.map((item) => item.card);
}

export function discardPendingProduct(scope: CatalogScope, id: string) {
  const cache = read(scope);
  write(scope, { ...cache, pending: cache.pending.filter((item) => item.card.id !== id) });
}

function settle(scope: CatalogScope, mutation: PendingWrite, saved?: Card) {
  const cache = read(scope);
  write(scope, {
    pending: cache.pending.filter((item) => item.id !== mutation.id),
    cards: saved ? merge([saved], cache.cards) : cache.cards,
  });
}

const id = () => crypto.randomUUID().replaceAll("-", "");
const retryable = (cause: unknown) => cause instanceof ApiError && (cause.status === 0 || cause.status >= 500);

async function send(scope: CatalogScope, mutation: PendingWrite) {
  const input = cardInput(mutation.card);
  const staged = input.image_urls.filter(isStagedPhoto);
  if (staged.length) {
    const remotes = new Map<string, string>();
    for (const url of staged) {
      const image = await imageStorageService.get(url);
      if (!image) throw new Error("Локальне фото не знайдено. Додайте його до товару повторно");
      const remote = await uploadCachedPhoto(scope.workspaceId, image);
      remotes.set(url, remote.url);
    }
    input.image_urls = input.image_urls.map((url) => remotes.get(url) || url);
    input.image_metadata = Object.fromEntries(Object.entries(input.image_metadata || {}).map(([url, value]) =>
      [remotes.get(url) || url, value],
    ));
  }
  const path = workspacePath(scope.workspaceId, "/products");
  const saved = mutation.version == null
    ? await request<Card>(path, json("POST", { ...input, client_id: mutation.card.id }))
    : await request<Card>(`${path}/${mutation.card.id}`, json("PUT", {
        ...input, version: mutation.version, client_mutation_id: mutation.id,
        remove_original_image: mutation.removeOriginal || false,
      }));
  if (staged.length) void removeCachedPhotos(staged);
  return saved;
}

export async function persistProduct(
  scope: CatalogScope, input: CardInput, initial?: Card, version?: number, removeOriginal = false,
): Promise<{ card: Card; queued: boolean }> {
  const cache = read(scope);
  const now = new Date().toISOString();
  const existing = initial && cache.pending.find((item) => item.card.id === initial.id);
  if (existing) throw new Error("Попередня зміна цього товару ще очікує на синхронізацію");
  const card: Card = {
    ...input,
    workspace_id: scope.workspaceId, id: initial?.id ?? id(),
    status: "draft", version: version ?? initial?.version ?? 1,
    created_at: initial?.created_at ?? now, updated_at: now,
    image_url: input.image_urls[0] ?? (removeOriginal ? null : initial?.image_url ?? null),
    origin: initial?.origin || "manual",
  };
  const mutation: PendingWrite = { id: id(), card, version, removeOriginal };
  const durable = write(scope, { ...cache, pending: [...cache.pending, mutation] });
  try {
    const saved = await send(scope, mutation);
    settle(scope, mutation, saved);
    return { card: saved, queued: false };
  } catch (cause) {
    if (durable && retryable(cause)) return { card, queued: true };
    settle(scope, mutation);
    throw cause;
  }
}

export async function retryPendingProducts(scope: CatalogScope): Promise<string[]> {
  const retry = async () => {
    const warnings: string[] = [];
    for (const pending of read(scope).pending) {
      try {
        settle(scope, pending, await send(scope, pending));
      } catch (cause) {
        if (retryable(cause)) break;
        // Keep unsuccessful changes available until the user discards them.
        warnings.push(`${pending.card.sku} · ${(cause as Error).message}`);
      }
    }
    return warnings;
  };
  return navigator.locks ? navigator.locks.request(storageKey(scope), retry) : retry();
}

export async function restoreCatalog(scope: CatalogScope, candidates: Card[]) {
  const cards = await Promise.all(candidates.map(async (card) => {
    const input = cardInput(card);
    const images = await Promise.all(input.image_urls.map(async (url) => {
      if (!isPrivatePhoto(url)) return url.startsWith("https://") || url.startsWith("http://") ? url : null;
      const saved = await imageStorageService.get(url).catch(() => undefined);
      if (!saved) return null;
      const uploaded = await uploadCachedPhoto(scope.workspaceId, saved);
      return uploaded.url;
    }));
    return {
      ...input, id: card.id, image_urls: images.filter((url): url is string => !!url),
      image_metadata: Object.fromEntries(input.image_urls.flatMap((url, index) =>
        images[index] && input.image_metadata?.[url] ? [[images[index], input.image_metadata[url]]] : [],
      )),
      status: card.status === "archived" ? "archived" : ["confirmed", "synced", "active", "approved", "published"].includes(card.status) ? "confirmed" : "draft",
    };
  }));
  return request<{ restored: boolean; items: Card[] }>(
    workspacePath(scope.workspaceId, "/products/catalog/recover"), json("POST", { cards }),
  );
}
