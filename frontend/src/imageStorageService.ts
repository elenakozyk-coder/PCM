import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { PCM_STORAGE_KEYS } from "./storageKeys";
import { request, workspacePath } from "./api";

interface ProductImageRow {
  key: string;
  dataUrl: string;
  fileName: string;
  sizeBytes: number;
  updatedAt: number;
}

interface ProductImageDB extends DBSchema {
  product_images: {
    key: string;
    value: ProductImageRow;
    indexes: { byProduct: string };
  };
}

const DB_NAME = PCM_STORAGE_KEYS.MEDIA_INDEXED_DB_NAME;
const STORE_NAME = PCM_STORAGE_KEYS.MEDIA_INDEXED_DB_STORE;

let dbPromise: Promise<IDBPDatabase<ProductImageDB>> | null = null;

function getDb(): Promise<IDBPDatabase<ProductImageDB>> {
  if (!dbPromise) {
    dbPromise = openDB<ProductImageDB>(DB_NAME, 1, {
      upgrade(db) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "key" });
        store.createIndex("byProduct", "key", { multiEntry: false });
      },
    }).catch((error) => {
      dbPromise = null;
      throw error;
    });
  }
  return dbPromise;
}

export const imageStorageService = {
  async save(
    key: string,
    payload: { dataUrl: string; fileName: string; sizeBytes: number },
  ): Promise<void> {
    const db = await getDb();
    await db.put(STORE_NAME, { key, ...payload, updatedAt: Date.now() });
  },

  async get(
    key: string,
  ): Promise<{ dataUrl: string; fileName: string; sizeBytes: number } | undefined> {
    const db = await getDb();
    const row = await db.get(STORE_NAME, key);
    if (!row) return undefined;
    return { dataUrl: row.dataUrl, fileName: row.fileName, sizeBytes: row.sizeBytes };
  },

  async remove(key: string): Promise<void> {
    const db = await getDb();
    await db.delete(STORE_NAME, key);
  },

  async clearForProduct(productId: string): Promise<void> {
    const db = await getDb();
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.store;
    const index = store.index("byProduct");
    const range = IDBKeyRange.bound(productId, productId + "\uffff");
    const keys = await index.getAllKeys(range);
    for (const key of keys) {
      await store.delete(key as string);
    }
    await tx.done;
  },
};

export function imageKey(productId: string, imageId: string): string {
  return `${productId}_${imageId}`;
}

export function extractAssetId(url: string): string | null {
  const match = url.match(/\/api\/v1\/workspaces\/[^/]+\/assets\/([^/?#]+)$/);
  return match?.[1] ?? null;
}

export function isPrivatePhoto(url: string): boolean {
  return isStagedPhoto(url) || /^\/api\/v1\/workspaces\/[^/]+\/(?:assets\/|products\/[^/]+\/image$)/.test(url);
}

export function isStagedPhoto(url: string): boolean {
  return /^pcm-media:(?:img_)?[A-Za-z0-9_-]+$/.test(url);
}

export async function uploadCachedPhoto(
  workspaceId: string,
  image: { dataUrl: string; fileName: string; sizeBytes: number },
  productId?: string,
) {
  const body = new FormData();
  body.append("file", await (await fetch(image.dataUrl)).blob(), image.fileName);
  const result = await request<{ id: string; url: string; label: string }>(
    workspacePath(workspaceId, "/assets"), { method: "POST", body },
  );
  if (!result || typeof result.id !== "string" || typeof result.url !== "string" ||
      !result.url.startsWith(`/api/v1/workspaces/${workspaceId}/assets/`)) {
    throw new Error("Сервер не підтвердив збереження фото");
  }
  const savedUrl = await imageStorageService.save(result.url, image).then(() => true).catch(() => false);
  const savedProductKey = productId
    ? await imageStorageService.save(imageKey(productId, result.id), image).then(() => true).catch(() => false)
    : true;
  return { ...result, savedLocally: savedUrl && savedProductKey };
}

export async function indexProductPhotos(productId: string, urls: string[], previousProductId?: string) {
  await Promise.allSettled(urls.map(async (url) => {
    const assetId = extractAssetId(url);
    if (!assetId) return;
    const key = imageKey(productId, assetId);
    const existing = await imageStorageService.get(key);
    if (existing) return;
    const byUrl = await imageStorageService.get(url);
    const byPrevious = byUrl || !previousProductId ? undefined : await imageStorageService.get(imageKey(previousProductId, assetId));
    const source = byUrl || byPrevious;
    if (source) await imageStorageService.save(key, source);
  }));
}

export async function copyCachedPhotos(source: string[], target: string[]) {
  await Promise.allSettled(source.map(async (url, index) => {
    if (!isPrivatePhoto(url) || !target[index] || !isPrivatePhoto(target[index])) return;
    const image = await imageStorageService.get(url);
    if (image) await imageStorageService.save(target[index], image);
  }));
}

export async function removeCachedPhotos(urls: string[]) {
  await Promise.allSettled(urls.filter(isPrivatePhoto).map((url) => imageStorageService.remove(url)));
}
