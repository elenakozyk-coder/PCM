import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import {
  CircleAlert,
  Image as ImageIcon,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  X,
} from "lucide-react";
import toast from "react-hot-toast";
import { useNavigate } from "react-router-dom";
import { Modal, Spinner } from "./components";
import {
  generationCapabilities,
  startGeneration,
  validatePhotos,
  type GenerationCapabilities,
  type GenerationField,
} from "./generation";
import { emptyCard, type Card, type User, type Workspace } from "./types";
import { useMobile } from "./useMobile";
import { useOpenRouter } from "./OpenRouterContext";
import { applyAutofillToDraft, makeAutofillOptions, mergeAutofill, productFromDraft, recognizeProductPhoto } from "./aiAutofillOrchestrator";
import { compressImageToDataUrl } from "./imageProcessor";
import { uploadCachedPhoto } from "./imageStorageService";
import { persistProduct } from "./productStorageService";
import { parseAttributes } from "./productEditorUtils";

function Photo({ file }: { file: File }) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const source = URL.createObjectURL(file);
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [file]);
  return (
    <div className="h-16 w-16 rounded-lg bg-slate-100 dark:bg-slate-800 overflow-hidden shrink-0 grid place-items-center text-muted">
      {url && !failed ? (
        <img
          className="w-full h-full min-h-0 object-contain"
          src={url}
          alt={`Фото ${file.name}`}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <ImageIcon size={22} />
      )}
    </div>
  );
}

export function GenerationModal({
  user,
  workspace,
  onClose,
  onStarted,
  onGenerated,
}: {
  user: User;
  workspace: Workspace;
  onClose: () => void;
  onStarted: (id: string) => void;
  onGenerated: (card: Card) => void;
}) {
  const ai = useOpenRouter();
  const navigate = useNavigate();
  const photoAbort = useRef<AbortController | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const fileRef = useRef(files);
  const [mode, setMode] = useState<"simplified" | "manual">("simplified");
  const [fields, setFields] = useState<GenerationField[]>([
    "title",
    "description",
  ]);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  const [serverCapabilities, setCapabilities] =
    useState<GenerationCapabilities | null>(null);
  const [checking, setChecking] = useState(true);
  const [connectionError, setConnectionError] = useState("");
  const tabs = useId();
  const check = useCallback(
    async (signal?: AbortSignal) => {
      setChecking(true);
      setConnectionError("");
      try {
        const next = await generationCapabilities(workspace.id, signal);
        if (!signal?.aborted) setCapabilities(next);
      } catch (cause) {
        if (!signal?.aborted) {
          setCapabilities(null);
          setConnectionError((cause as Error).message);
        }
      } finally {
        if (!signal?.aborted) setChecking(false);
      }
    },
    [workspace.id],
  );
  useEffect(() => {
    const controller = new AbortController();
    void check(controller.signal);
    return () => controller.abort();
  }, [check]);
  useEffect(() => () => photoAbort.current?.abort(), []);
  const checkingAi = !ai.ready && (checking || ai.loading);
  const capabilities: GenerationCapabilities = {
    provider: "OpenRouter",
    model: ai.connection.config.selectedModel,
    configured: ai.ready,
    ready: ai.ready,
    reason: ai.ready ? null : "missing_key",
    message: ai.ready ? "Генерує картки з фото через OpenRouter" : "Підключіть OpenRouter у налаштуваннях.",
    max_images: serverCapabilities?.max_images ?? (user.is_guest ? 5 : 60),
    price_currency: "UAH",
    ...(!ai.ready && serverCapabilities?.provider === "OpenRouter" ? serverCapabilities : {}),
  };
  const mobile = useMobile();
  const maximum = Math.min(
    capabilities?.max_images ?? (user.is_guest ? 5 : 60),
    mobile ? 5 : 60,
  );
  function updateFiles(next: File[]) {
    fileRef.current = next;
    setFiles(next);
  }
  function addFiles(incoming: File[]) {
    if (lock.current) return;
    try {
      validatePhotos(incoming);
      const next = [...fileRef.current, ...incoming];
      if (next.length > maximum)
        throw new Error(`Доступно до ${maximum} фото за запуск`);
      updateFiles(next);
      setError("");
    } catch (cause) {
      setError((cause as Error).message);
    }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (
      lock.current ||
      !capabilities?.ready ||
      checkingAi ||
      !files.length ||
      !fields.length ||
      files.length > maximum
    )
      return;
    if (mode === "manual" && !prompt.trim()) {
      setError("Напишіть завдання для ручного режиму");
      return;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (ai.ready) {
        await generateWithOpenRouter();
        return;
      }
      const result = await startGeneration(
        workspace.id,
        files,
        { mode, fields, prompt },
        setStage,
      );
      onStarted(result.batch_id);
      toast.success("Пакет прийнято. Картки з’являться після обробки");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function generateWithOpenRouter() {
    const controller = new AbortController();
    photoAbort.current = controller;
    const connection = ai.getConnection();
    const options = makeAutofillOptions(connection, true, true);
    const failures: Array<{ file: File; message: string }> = [];
    let saved = 0;
    try {
      for (const [index, file] of files.entries()) {
        if (controller.signal.aborted) break;
        setStage("OpenRouter обробляє фото " + (index + 1) + " з " + files.length);
        try {
          const photo = await compressImageToDataUrl(file);
          controller.signal.throwIfAborted();
          const form = { ...emptyCard(), sku: "AI-" + crypto.randomUUID().slice(0, 12) };
          const placeholder = "pcm-photo:0";
          const product = productFromDraft({ ...form, image_urls: [placeholder] }, []);
          const task = (mode === "manual" ? prompt : "") + (fields.includes("price") ? "\nОціни роздрібну ціну в гривнях." : "");
          const { value } = await recognizeProductPhoto(product, photo.dataUrl, { connection, signal: controller.signal }, task);
          controller.signal.throwIfAborted();
          const updated = mergeAutofill(product, value, options);
          if (!fields.includes("title")) updated.title = "Чернетка з фото";
          if (!fields.includes("description")) updated.description = "";
          if (fields.includes("price") && value.suggestedRetailPriceUAH) updated.price = value.suggestedRetailPriceUAH;
          const draft = applyAutofillToDraft(form, [], product, updated, options);
          const asset = await uploadCachedPhoto(workspace.id, photo);
          const result = await persistProduct({ workspaceId: workspace.id, userId: user.id, role: workspace.role }, {
            ...draft.form, attributes: parseAttributes(draft.rows), image_urls: [asset.url],
            image_metadata: draft.form.image_metadata?.[placeholder] ? { [asset.url]: draft.form.image_metadata[placeholder] } : {},
          });
          saved++;
          onGenerated(result.card);
        } catch (cause) {
          if (controller.signal.aborted) break;
          failures.push({ file, message: cause instanceof Error ? cause.message : "Не вдалося розпізнати фото." });
        }
      }
      if (saved) toast.success("Збережено карток з фото: " + saved);
      if (controller.signal.aborted) return;
      if (failures.length) {
        updateFiles(failures.map(({ file }) => file));
        setError(failures.map(({ file, message }) => file.name + " · " + message).join("\n"));
      } else onClose();
    } finally {
      photoAbort.current = null;
    }
  }
  return (
    <Modal title="Створіть картки з фото" onClose={onClose} busy={busy} wide>
      <form onSubmit={submit}>
        <div
          className="segmented mb-5"
          role="tablist"
          aria-label="Режим генерації"
        >
          {(
            [
              ["simplified", "Спрощений режим"],
              ["manual", "Власне завдання"],
            ] as const
          ).map(([id, label]) => (
            <button
              type="button"
              role="tab"
              id={`${tabs}-${id}`}
              aria-controls={`${tabs}-panel`}
              aria-selected={mode === id}
              tabIndex={mode === id ? 0 : -1}
              key={id}
              className={mode === id ? "active" : ""}
              disabled={busy}
              onClick={() => {
                setMode(id);
                setError("");
              }}
              onKeyDown={(event) => {
                if (["ArrowLeft", "ArrowRight"].includes(event.key) && !busy) {
                  event.preventDefault();
                  const next = mode === "simplified" ? "manual" : "simplified";
                  setMode(next);
                  document.getElementById(`${tabs}-${next}`)?.focus();
                }
              }}
            >
              {label}
            </button>
          ))}
        </div>
        {checkingAi ? (
          <p
            role="status"
            className="flex gap-2 items-center text-xs text-muted mb-4"
          >
            <Spinner />
            Перевіряємо підключення AI…
          </p>
        ) : (
          capabilities && (
            <div
              className={`rounded-xl p-4 mb-5 text-xs leading-6 flex gap-3 ${capabilities.ready ? "bg-emerald-50 dark:bg-emerald-950/40" : "bg-amber-50 dark:bg-amber-950/30"}`}
              role="status"
            >
              {capabilities.ready ? (
                <ShieldCheck className="text-brand shrink-0 mt-1" size={18} />
              ) : (
                <CircleAlert
                  className="text-amber-600 shrink-0 mt-1"
                  size={18}
                />
              )}
              <div>
                <strong className="block">
                  {capabilities.ready
                    ? `${capabilities.provider} для вашого каталогу`
                    : "Підключення AI потребує налаштування"}
                </strong>
                <p>{capabilities.message}</p>
                <span className="text-muted">Модель: {capabilities.model}</span>
                {!capabilities.ready && (
                  <>
                    <button
                      type="button"
                      className="text-brand underline ml-3"
                      onClick={() => {
                        void check();
                      }}
                    >
                      Перевірити ще раз
                    </button>
                    <button
                      type="button"
                      className="text-brand underline ml-3"
                      onClick={() => {
                        onClose();
                        navigate("/settings?section=openrouter");
                      }}
                    >
                      Додати ключ OpenRouter
                    </button>
                  </>
                )}
              </div>
            </div>
          )
        )}
        {connectionError && !ai.ready && (
          <p role="alert" className="error-banner mb-4">
            {connectionError}
            <button
              type="button"
              className="underline ml-2"
              onClick={() => {
                void check();
              }}
            >
              Повторити перевірку
            </button>
          </p>
        )}
        <div
          role="tabpanel"
          id={`${tabs}-panel`}
          aria-labelledby={`${tabs}-${mode}`}
        >
          <p className="text-xs text-muted mb-4">
            Одне фото — одна картка товару. До {maximum} фото за запуск.{" "}
            {mode === "manual"
              ? "Додайте власне завдання з e-commerce та позначте потрібні поля."
              : "Завантажте фото, позначте потрібні поля й запустіть генерацію."}
          </p>
          <label
            className={`drop-zone ${drag ? "dragging" : ""}`}
            onDragOver={(event) => {
              event.preventDefault();
              if (!busy) setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDrag(false);
              addFiles([...event.dataTransfer.files]);
            }}
          >
            <UploadCloud size={32} className="text-brand mx-auto" />
            <strong className="block mt-3">Перетягніть фото сюди</strong>
            <span className="block text-xs text-muted mt-2">
              або натисніть для вибору · JPG, PNG, WEBP · до 16 МБ на фото
            </span>
            <input
              aria-label="Вибрати фото товарів"
              type="file"
              multiple
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              disabled={busy}
              onChange={(event) => {
                addFiles([...(event.target.files || [])]);
                event.target.value = "";
              }}
            />
          </label>
          {!!files.length && (
            <ul
              className="max-h-44 overflow-auto mt-4 space-y-2"
              aria-label="Вибрані фото"
            >
              {files.map((file, index) => (
                <li
                  key={`${file.name}-${file.lastModified}-${index}`}
                  className="flex gap-3 items-center text-xs p-2 rounded-lg border border-slate-100 dark:border-slate-800"
                >
                  <Photo file={file} />
                  <div className="min-w-0 flex-1">
                    <strong className="block truncate">{file.name}</strong>
                    <span className="text-muted block mt-1">
                      {Math.max(1, Math.round(file.size / 1024))} КБ
                    </span>
                  </div>
                  <button
                    type="button"
                    className="icon-btn shrink-0"
                    disabled={busy}
                    aria-label={`Прибрати фото ${index + 1}`}
                    onClick={() =>
                      updateFiles(
                        fileRef.current.filter(
                          (_, position) => position !== index,
                        ),
                      )
                    }
                  >
                    <X size={16} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <fieldset className="mt-6" disabled={busy}>
            <legend className="text-sm font-semibold mb-3">
              Що згенерувати?
            </legend>
            <div className="flex flex-wrap gap-4">
              {(
                [
                  ["title", "Назва"],
                  ["description", "Опис"],
                  ["price", "Оцінити ціну (UAH)"],
                ] as const
              ).map(([id, label]) => (
                <label key={id} className="flex gap-2 items-center text-sm">
                  <input
                    type="checkbox"
                    checked={fields.includes(id)}
                    onChange={() =>
                      setFields((previous) =>
                        previous.includes(id)
                          ? previous.filter((field) => field !== id)
                          : [...previous, id],
                      )
                    }
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          {fields.includes("price") && (
            <p className="text-xs text-amber-700 dark:text-amber-400 mt-3">
              Ціна з фото є приблизною оцінкою. Якщо AI не може її визначити,
              поле залишиться порожнім. Перевірте ціну перед експортом.
            </p>
          )}
          {mode === "manual" && (
            <label className="field-label mt-5">
              Завдання для AI
              <textarea
                className="input min-h-28"
                required
                maxLength={2000}
                disabled={busy}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                placeholder="Наприклад: підготуй SEO-назву й опис цієї футболки українською, зверни увагу на колір і крій."
              />
              <span className="block text-xs text-muted font-normal">
                {prompt.length} / 2000 · Генеруються лише позначені поля.
              </span>
            </label>
          )}
          <p className="text-xs text-muted leading-6 mt-5 flex items-start gap-2">
            <ShieldCheck size={15} className="text-brand shrink-0 mt-1" />
            AI працює з товарами та e-commerce. Усі результати створюються як
            чернетки для вашої перевірки.
          </p>
        </div>
        {error && (
          <p className="error-banner mt-4" role="alert">
            {error}
          </p>
        )}
        <footer className="flex flex-wrap justify-between gap-3 items-center mt-6 border-t border-slate-100 dark:border-slate-800 pt-5">
          <span className="text-xs text-muted" role="status" aria-live="polite">
            {busy ? stage : `${files.length} фото вибрано`}
          </span>
          <button
            className="btn-primary"
            disabled={
              busy ||
              checkingAi ||
              !capabilities?.ready ||
              !files.length ||
              !fields.length ||
              files.length > maximum ||
              (mode === "manual" && !prompt.trim())
            }
          >
            {busy ? <Spinner /> : <Sparkles size={16} />}
            {busy ? "Обробляємо…" : "Згенерувати"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}
