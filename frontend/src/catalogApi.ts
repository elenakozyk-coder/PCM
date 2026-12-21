import { request, workspacePath } from "./api";
import type { Card } from "./types";

export async function fetchCatalog(workspaceId: string, signal?: AbortSignal) {
  const cards = new Map<string, Card>();
  const limit = 200;
  for (let offset = 0; ; offset += limit) {
    const page = await request<{ items: Card[]; total: number }>(
      workspacePath(workspaceId, `/products?offset=${offset}&limit=${limit}`), { signal },
    );
    for (const card of page.items) cards.set(card.id, card);
    if (offset + page.items.length >= page.total || page.items.length < limit) break;
  }
  return [...cards.values()];
}
