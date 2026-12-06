import { openDB } from "idb";

const database = () =>
  openDB("sku-prim-drafts", 1, {
    upgrade(db) {
      db.createObjectStore("drafts");
    },
  });
export const draftKey = (
  user: string,
  workspace: string,
  card: string,
  field: string,
) => [user, workspace, card, field].join(":");
export async function readDraft<T>(key: string): Promise<T | undefined> {
  return (await database()).get("drafts", key);
}
export async function writeDraft(key: string, value: unknown) {
  await (await database()).put("drafts", value, key);
}
export async function deleteDraft(key: string) {
  await (await database()).delete("drafts", key);
}
