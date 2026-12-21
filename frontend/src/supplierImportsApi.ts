import { download, json, request, workspacePath } from "./api";

export type ImportMode = "create_only" | "update_only" | "upsert";
export type ImportState =
  | "uploaded"
  | "ready"
  | "queued"
  | "processing"
  | "completed"
  | "failed"
  | "cancelled";
export type ImportOverview = {
  id: string;
  supplier_name: string;
  filename: string;
  source_note: string;
  status: ImportState;
  total: number;
  done: number;
  created: number;
  updated: number;
  skipped: number;
  errors: number;
  message: string;
  revision: number;
  summary: { create: number; update: number; skip: number; error: number };
  sku_remaining: number;
  can_manage: boolean;
  created_at: string;
  finished_at: string | null;
};
export type ImportJob = ImportOverview & {
  columns: { key: string; label: string; sample: string }[];
  fields: { key: string; label: string }[];
  mapping: Record<string, string>;
  mode: ImportMode;
  currency: string;
};
export type ImportRow = {
  row_number: number;
  sku: string;
  title: string;
  price: string | null;
  currency: string | null;
  action: string;
  status: string;
  message: string;
  card_id: string | null;
};
export type ImportHistory = {
  items: ImportOverview[];
  active: ImportOverview | null;
  limits: { max_bytes: number; max_rows: number; formats: string[] };
};

const scope = (id: string) => workspacePath(id, "/supplier-imports");
export const isImportActive = (status: string) =>
  ["queued", "processing"].includes(status);
export const isImportEditable = (status: string) =>
  ["uploaded", "ready"].includes(status);
export function mappingSignature(
  mapping: Record<string, string>,
  mode: ImportMode,
  currency: string,
) {
  return JSON.stringify([
    Object.entries(mapping).sort(([a], [b]) => a.localeCompare(b)),
    mode,
    currency,
  ]);
}
export function validateSupplierFile(file: File): string | null {
  if (!/\.(xlsx|csv|xml|yml)$/i.test(file.name))
    return "Оберіть XLSX, CSV або XML/YML. Старий XLS збережіть як XLSX";
  if (!file.size || file.size > 10 * 1024 * 1024)
    return "Оберіть непорожній файл розміром до 10 МБ";
  return null;
}
export function parseImportJob(value: unknown): ImportJob {
  const data = value as ImportJob | null;
  if (
    !data ||
    typeof data.id !== "string" ||
    ![
      "uploaded",
      "ready",
      "queued",
      "processing",
      "completed",
      "failed",
      "cancelled",
    ].includes(data.status) ||
    !Array.isArray(data.columns) ||
    !Array.isArray(data.fields) ||
    !data.mapping ||
    typeof data.mapping !== "object" ||
    !data.summary ||
    ![
      data.summary.create,
      data.summary.update,
      data.summary.skip,
      data.summary.error,
    ].every((count) => Number.isSafeInteger(count) && count >= 0) ||
    typeof data.filename !== "string" ||
    typeof data.supplier_name !== "string" ||
    typeof data.can_manage !== "boolean" ||
    data.columns.some(
      (column) =>
        !column ||
        typeof column.key !== "string" ||
        !/^c\d+$/.test(column.key) ||
        typeof column.label !== "string" ||
        typeof column.sample !== "string",
    ) ||
    data.fields.some(
      (field) =>
        !field ||
        typeof field.key !== "string" ||
        typeof field.label !== "string",
    ) ||
    Object.values(data.mapping).some(
      (column) =>
        typeof column !== "string" ||
        !data.columns.some((item) => item.key === column),
    ) ||
    ![
      data.total,
      data.done,
      data.created,
      data.updated,
      data.skipped,
      data.errors,
      data.revision,
      data.sku_remaining,
    ].every((count) => Number.isSafeInteger(count) && count >= 0) ||
    data.done > data.total ||
    data.done !== data.created + data.updated + data.skipped + data.errors ||
    !["create_only", "update_only", "upsert"].includes(data.mode)
  ) {
    throw new Error(
      "Сервер повернув некоректний стан імпорту. Перевірте історію операцій",
    );
  }
  return data;
}
export async function importHistory(id: string, signal?: AbortSignal) {
  return request<ImportHistory>(scope(id), { signal });
}
export async function getImport(
  id: string,
  jobId: string,
  signal?: AbortSignal,
) {
  return parseImportJob(
    await request<unknown>(`${scope(id)}/${encodeURIComponent(jobId)}`, {
      signal,
    }),
  );
}
export async function uploadSupplierFile(
  id: string,
  file: File,
  supplier: string,
  headerRow: number,
  sheetName: string,
) {
  const body = new FormData();
  body.append("file", file);
  body.append("supplier_name", supplier);
  body.append("header_row", String(headerRow));
  body.append("sheet_name", sheetName);
  return parseImportJob(
    await request<unknown>(scope(id), { method: "POST", body }),
  );
}
export async function importGoogleSheets(id: string, headerRow: number) {
  return parseImportJob(
    await request<unknown>(
      `${scope(id)}/google-sheets`,
      json("POST", { header_row: headerRow }),
    ),
  );
}
export async function previewImport(
  id: string,
  jobId: string,
  mapping: Record<string, string>,
  mode: ImportMode,
  currency: string,
) {
  return parseImportJob(
    await request<unknown>(
      `${scope(id)}/${jobId}/preview`,
      json("POST", { mapping, mode, currency }),
    ),
  );
}
export async function startImport(
  id: string,
  job: ImportJob,
  requestKey: string,
  skipInvalid: boolean,
) {
  return parseImportJob(
    await request<unknown>(
      `${scope(id)}/${job.id}/start`,
      json("POST", {
        revision: job.revision,
        request_key: requestKey,
        skip_invalid: skipInvalid,
      }),
    ),
  );
}
export async function cancelImport(id: string, jobId: string) {
  return parseImportJob(
    await request<unknown>(`${scope(id)}/${jobId}/cancel`, json("POST")),
  );
}
export async function deleteImport(id: string, jobId: string) {
  await request(`${scope(id)}/${jobId}`, json("DELETE"));
}
export async function importRows(
  id: string,
  jobId: string,
  errorsOnly: boolean,
  offset: number,
  signal?: AbortSignal,
) {
  return request<{ items: ImportRow[]; total: number }>(
    `${scope(id)}/${jobId}/rows?errors_only=${errorsOnly}&offset=${offset}&limit=20`,
    { signal },
  );
}
export const downloadImportReport = (
  id: string,
  jobId: string,
  errorsOnly: boolean,
  format: "csv" | "xlsx" = "csv",
) =>
  download(
    `${scope(id)}/${jobId}/report?errors_only=${errorsOnly}&format=${format}`,
    `SKU-PRIM-Import-${jobId}${errorsOnly ? "-Errors" : ""}.${format}`,
  );
export const downloadSupplierTemplate = (id: string) =>
  download(scope(id) + "/template", "SKU-PRIM-Supplier-Template.csv");

export const importLabels: Record<string, string> = {
  uploaded: "Файл завантажено",
  ready: "Перевірено",
  queued: "У черзі",
  processing: "Обробка",
  completed: "Завершено",
  failed: "Перервано",
  cancelled: "Скасовано",
  pending: "Очікує",
  created: "Додано",
  updated: "Оновлено",
  skipped: "Пропущено",
  error: "Помилка",
  create: "Додавання",
  update: "Оновлення",
  skip: "Пропуск",
};
