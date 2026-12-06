import { useState, useRef } from "react";
import { ArrowUp, ImagePlus, Trash2 } from "lucide-react";
import { uploadPhoto } from "./editorApi";
import { validatePhotos } from "./generation";
import { Spinner } from "./components";
import { assetId } from "./productEditorUtils";

export function PhotoEditor({
  workspaceId,
  urls,
  original,
  selectedAsset,
  onChoose,
  onChange,
  onRemoveOriginal,
  disabled,
  onBusy,
}: {
  workspaceId: string;
  urls: string[];
  original?: string | null;
  selectedAsset: string | null;
  onChoose: (id: string | null) => void;
  onChange: (urls: string[]) => void;
  onRemoveOriginal: () => void;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [url, setUrl] = useState("");
  const input = useRef<HTMLInputElement>(null);
  async function upload(files: File[]) {
    if (disabled || lock.current || !files.length) return;
    try {
      validatePhotos(files);
      if (urls.length + files.length > 20)
        throw new Error("Доступно до 20 фото товару");
    } catch (cause) {
      setError((cause as Error).message);
      return;
    }
    lock.current = true;
    setBusy(true);
    onBusy(true);
    setError("");
    const next = [...urls];
    try {
      for (const file of files) {
        const result = await uploadPhoto(workspaceId, file);
        next.push(result.url);
        onChange([...next]);
      }
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
      onBusy(false);
    }
  }
  function addUrl() {
    if (!url.trim()) return;
    try {
      const parsed = new URL(url);
      if (
        !["http:", "https:"].includes(parsed.protocol) ||
        parsed.username ||
        parsed.password
      )
        throw new Error();
      if (urls.length >= 20) {
        setError("Доступно до 20 фото");
        return;
      }
      onChange([...new Set([...urls, parsed.href])]);
      setUrl("");
      setError("");
    } catch {
      setError("Вкажіть HTTP або HTTPS URL фото");
    }
  }
  return (
    <section>
      <div className="flex justify-between items-center mb-3">
        <h3 className="font-semibold text-sm">Фото товару</h3>
        <span className="text-xs text-muted">
          {urls.length + Number(!!original)} фото
        </span>
      </div>
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        hidden
        aria-label="Завантажити фото товару"
        disabled={disabled || busy}
        onChange={(event) => {
          void upload(Array.from(event.target.files || []));
          event.target.value = "";
        }}
      />
      <button
        type="button"
        className="w-full rounded-2xl border-2 border-dashed border-emerald-200 dark:border-emerald-900 p-6 flex flex-col gap-2 items-center text-brand hover:bg-emerald-50 dark:hover:bg-emerald-950/30"
        disabled={disabled || busy}
        onClick={() => input.current?.click()}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          void upload(Array.from(event.dataTransfer.files));
        }}
      >
        {busy ? <Spinner /> : <ImagePlus size={28} />}
        <span className="text-sm font-semibold">
          {busy
            ? "Оптимізуємо та зберігаємо фото…"
            : "Завантажте або перетягніть фото"}
        </span>
        <span className="text-xs text-muted">
          JPG, PNG, WEBP · фото зберігається приватно
        </span>
      </button>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-4">
        {original && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-2">
            <img
              className="w-full h-28 object-contain rounded-lg bg-white"
              src={original}
              alt="Оригінальне фото товару"
            />
            <div className="flex items-center justify-between mt-2">
              <button
                className="text-[10px] text-brand"
                type="button"
                disabled={disabled || busy}
                onClick={() => onChoose(null)}
              >
                {selectedAsset === null
                  ? "Обране для AI"
                  : "Аналізувати оригінал"}
              </button>
              <button
                type="button"
                aria-label="Приховати оригінальне фото"
                className="icon-btn text-muted"
                disabled={disabled || busy}
                onClick={onRemoveOriginal}
              >
                <Trash2 size={13} />
              </button>
            </div>
          </div>
        )}
        {urls.map((image, index) => {
          const id = assetId(image, workspaceId);
          return (
            <div
              key={image}
              className={`rounded-xl border p-2 ${id && id === selectedAsset ? "border-emerald-500" : "border-slate-200 dark:border-slate-700"}`}
            >
              <img
                className="w-full h-28 object-contain rounded-lg bg-white"
                src={image}
                alt={`Фото товару ${index + 1}`}
              />
              <div className="flex flex-wrap items-center justify-between gap-1 mt-2">
                <button
                  type="button"
                  className="text-[10px] text-brand"
                  disabled={disabled || busy || !id}
                  onClick={() => onChoose(id)}
                >
                  {id && id === selectedAsset
                    ? "Обране для AI"
                    : id
                      ? "Аналізувати фото"
                      : "Зовнішній URL"}
                </button>
                <span className="flex">
                  <button
                    type="button"
                    aria-label={`Зробити фото ${index + 1} основним`}
                    className="icon-btn text-muted"
                    disabled={disabled || busy || index === 0}
                    onClick={() =>
                      onChange([
                        image,
                        ...urls.filter((item) => item !== image),
                      ])
                    }
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Видалити фото ${index + 1}`}
                    className="icon-btn text-muted"
                    disabled={disabled || busy}
                    onClick={() =>
                      onChange(urls.filter((item) => item !== image))
                    }
                  >
                    <Trash2 size={13} />
                  </button>
                </span>
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex gap-2 mt-4">
        <input
          className="input min-w-0 flex-1"
          aria-label="URL фото товару"
          placeholder="https://…"
          value={url}
          disabled={disabled || busy}
          maxLength={2000}
          onChange={(event) => setUrl(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              addUrl();
            }
          }}
        />
        <button
          className="btn-secondary text-xs"
          type="button"
          disabled={disabled || busy || !url.trim()}
          onClick={addUrl}
        >
          Додати URL
        </button>
      </div>
      <p className="text-xs text-muted mt-3">
        AI аналізує завантажене фото. Зовнішні URL доступні для ручної картки.
        Незбережені фото доступні 24 години.
      </p>
      {error && (
        <p
          className="text-xs text-amber-700 dark:text-amber-300 mt-3"
          role="alert"
        >
          {error}
        </p>
      )}
    </section>
  );
}
