import type { CardInput, JsonValue } from "./types";

export type AttributeRow = {
  id: string;
  key: string;
  type: "text" | "number" | "boolean" | "json";
  value: string;
  suggested?: boolean;
  aiFilled?: boolean;
};
export const attributeRows = (
  values: Record<string, JsonValue>,
): AttributeRow[] =>
  Object.entries(values).map(([key, value]) => ({
    id: crypto.randomUUID(),
    key,
    type:
      typeof value === "string"
        ? "text"
        : typeof value === "number"
          ? "number"
          : typeof value === "boolean"
            ? "boolean"
            : "json",
    value: typeof value === "string" ? value : JSON.stringify(value, null, 2),
  }));
export function parseAttributes(
  rows: AttributeRow[],
): Record<string, JsonValue> {
  const seen = new Set<string>();
  const entries: [string, JsonValue][] = [];
  for (const row of rows) {
    const key = row.key.trim();
    if (row.suggested && !row.value.trim()) continue;
    if (!key && !row.value.trim()) continue;
    if (!key || key.length > 100 || seen.has(key))
      throw new Error(
        "Характеристики мають містити унікальні непорожні назви до 100 символів",
      );
    seen.add(key);
    let value: JsonValue = row.value;
    if (row.type === "number") {
      if (
        !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(
          row.value.trim(),
        ) ||
        !Number.isFinite(Number(row.value))
      )
        throw new Error(`«${key}»: вкажіть коректне число`);
      value = Number(row.value);
    } else if (row.type === "boolean") {
      if (!["true", "false"].includes(row.value))
        throw new Error(`«${key}»: виберіть Так або Ні`);
      value = row.value === "true";
    } else if (row.type === "json") {
      try {
        value = JSON.parse(row.value);
      } catch {
        throw new Error(`«${key}»: перевірте JSON`);
      }
    }
    entries.push([key, value]);
  }
  return Object.fromEntries(entries);
}
export function plainToHtml(text: string) {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
  return escaped
    .split(/\n\s*\n/)
    .map((part) => `<p>${part.replace(/\n/g, "<br>")}</p>`)
    .join("");
}
export function validateEditor(form: CardInput) {
  if (!form.sku.trim())
    throw new Error("Заповніть артикул на вкладці «Основне»");
  if (!form.title.trim() || form.title.length > 60)
    throw new Error("Назва має містити від 1 до 60 символів");
  for (const value of [form.price, form.cost_price]) {
    if (value != null && (!/^\d+(?:[.,]\d{1,2})?$/.test(value) || Number(value.replace(",", ".")) > 999999999999.99)) {
      throw new Error("Вкажіть невід’ємну ціну та собівартість до 2 знаків після коми");
    }
  }
  for (const field of [
    "height_cm",
    "width_cm",
    "length_cm",
    "weight_kg",
  ] as const)
    if (form[field] !== null && !/^\d+(?:[.,]\d{1,3})?$/.test(form[field]!))
      throw new Error(
        "Габарити й вага мають бути невід’ємними числами до 3 знаків після коми",
      );
  if (form.description.length > 4000)
    throw new Error("Основний опис перевищує 4000 символів");
  if (form.image_urls.length > 20)
    throw new Error("Доступно до 20 фотографій товару");
}
export function assetId(url: string, workspace: string) {
  const match = url.match(
    /^\/api\/v1\/workspaces\/([a-f0-9]{32})\/assets\/([a-f0-9]{32})$/,
  );
  return match?.[1] === workspace ? match[2] : null;
}
