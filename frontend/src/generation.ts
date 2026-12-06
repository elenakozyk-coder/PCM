import { ApiError, request, workspacePath } from "./api";
import { compressImage } from "./compression";

export type GenerationField = "title" | "description" | "price";
export type GenerationOptions = {
  mode: "simplified" | "manual";
  fields: GenerationField[];
  prompt: string;
};
export type GenerationCapabilities = {
  provider: string;
  model: string;
  configured: boolean;
  ready: boolean;
  reason: string | null;
  message: string;
  max_images: number;
  price_currency: string;
};

export function validatePhotos(files: File[]) {
  for (const file of files) {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type))
      throw new Error(`«${file.name}»: підтримуються JPG, PNG та WEBP`);
    if (!file.size) throw new Error(`«${file.name}»: порожній файл`);
    if (file.size > 16 * 1024 * 1024)
      throw new Error(`«${file.name}»: файл перевищує 16 МБ`);
  }
}

export const generationCapabilities = (
  workspaceId: string,
  signal?: AbortSignal,
) =>
  request<GenerationCapabilities>(
    workspacePath(workspaceId, "/generation/capabilities"),
    { signal },
  );

export async function startGeneration(
  workspaceId: string,
  files: File[],
  options: GenerationOptions,
  onStage: (stage: string) => void,
) {
  validatePhotos(files);
  if (!files.length || !options.fields.length)
    throw new Error("Виберіть фото та хоча б одне поле");
  if (options.mode === "manual" && !options.prompt.trim())
    throw new Error("Напишіть завдання для ручного режиму");
  const form = new FormData();
  for (const [index, file] of files.entries()) {
    onStage(`Оптимізація фото ${index + 1} / ${files.length}`);
    form.append("files", await compressImage(file));
  }
  form.append(
    "options",
    JSON.stringify({
      ...options,
      fields: [...new Set(options.fields)],
      prompt: options.mode === "manual" ? options.prompt.trim() : "",
    }),
  );
  onStage(
    options.mode === "manual"
      ? "Завантаження та перевірка теми завдання…"
      : "Завантаження на сервер…",
  );
  let result: { batch_id: string; total: number };
  try {
    result = await request<{ batch_id: string; total: number }>(
      workspacePath(workspaceId, "/batches"),
      { method: "POST", body: form },
    );
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 0)
      throw new ApiError(
        0,
        "Зв’язок перервано. Перед повторним запуском перевірте каталог і журнал: сервер міг уже прийняти пакет.",
      );
    throw cause;
  }
  if (
    typeof result.batch_id !== "string" ||
    !/^[a-zA-Z0-9_-]{1,100}$/.test(result.batch_id) ||
    result.total !== files.length
  )
    throw new Error(
      "Сервер не підтвердив створення пакета. Перевірте журнал перед повторним запуском",
    );
  return result;
}
