import { useState, useRef } from "react";
import { ArrowLeft, ArrowRight, ArrowUp, ImagePlus, Trash2 } from "lucide-react";
import { uploadPhoto } from "./editorApi";
import { Spinner } from "./components";
import { assetId } from "./productEditorUtils";
import { validateImageFile } from "./imageProcessor";
import { useProductImage } from "./useProductImage";
import type { ImageMetadata } from "./types";

function GalleryImage({ url, label, productId }: { url: string; label: string; productId?: string }) {
  const src = useProductImage(url, productId);
  return <img className="w-full h-28 object-contain rounded-lg bg-white" src={src || undefined} alt={label} />;
}

function PhotoMetadataFields({ value, disabled, onChange }: {
  value?: ImageMetadata; disabled: boolean; onChange: (metadata: ImageMetadata) => void;
}) {
  const tags = value?.tags?.join(", ") || "";
  return <div className="mt-3 space-y-2">
    <label className="field-label text-xs">Альтернативний текст
      <input className="input min-w-0 text-xs" maxLength={160} disabled={disabled} value={value?.altText || ""}
        onChange={(event) => onChange({ ...value, altText: event.target.value })} />
    </label>
    <label className="field-label text-xs">Теги фото
      <input className="input min-w-0 text-xs" key={tags} defaultValue={tags} disabled={disabled} maxLength={600}
        placeholder="Теги через кому" onBlur={(event) => {
          if (event.target.value === tags) return;
          const next = [...new Set(event.target.value.split(",").map((tag) => tag.trim().slice(0, 100)).filter(Boolean))].slice(0, 15);
          onChange({ ...value, tags: next });
        }} />
    </label>
  </div>;
}

export function PhotoEditor({
  workspaceId,
  productId,
  urls,
  original,
  selectedAsset,
  onChoose,
  onChange,
  onRemoveOriginal,
  disabled,
  onBusy,
  metadata,
  onMetadata,
}: {
  workspaceId: string;
  productId?: string;
  urls: string[];
  original?: string | null;
  selectedAsset: string | null;
  onChoose: (id: string | null) => void;
  onChange: (urls: string[]) => void;
  onRemoveOriginal: () => void;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  metadata?: Record<string, ImageMetadata>;
  onMetadata?: (url: string, metadata: ImageMetadata) => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [url, setUrl] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const dragged = useRef<number | null>(null);
  function move(from: number, to: number) {
    if (from === to || to < 0 || to >= urls.length) return;
    const next = [...urls];
    next.splice(to, 0, next.splice(from, 1)[0]);
    onChange(next);
  }
  async function upload(files: File[]) {
    if (disabled || lock.current || !files.length) return;
    try {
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
    const failures: string[] = [];
    try {
      for (const file of files) {
        try {
          validateImageFile(file);
          const result = await uploadPhoto(workspaceId, file, productId);
          next.push(result.url);
          if (!result.savedLocally) failures.push("Браузер не зберіг резервну копію фото.");
          if (result.queued) failures.push("Фото збережено на пристрої. Воно синхронізується після збереження товару й відновлення зв’язку.");
          onChange([...next]);
        } catch (cause) {
          failures.push((cause as Error).message);
        }
      }
    } finally {
      setError(failures.join(" "));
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
        data-field="images-upload"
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
          JPG, PNG, WEBP · до 15 МБ на фото
        </span>
      </button>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-4">
        {original && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-2">
            <GalleryImage
              url={original}
              productId={productId}
              label={metadata?.[original]?.altText || "Оригінальне фото товару"}
            />
            {onMetadata && <PhotoMetadataFields value={metadata?.[original]} disabled={disabled || busy}
              onChange={(value) => onMetadata(original, value)} />}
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
              draggable={!disabled && !busy}
              onDragStart={(event) => { dragged.current = index; event.dataTransfer.setData("text/plain", String(index)); }}
              onDragEnd={() => { dragged.current = null; }}
              onDragOver={(event) => { if (dragged.current !== null) event.preventDefault(); }}
              onDrop={(event) => {
                if (disabled || busy || dragged.current === null) return;
                event.preventDefault();
                move(dragged.current, index);
                dragged.current = null;
              }}
              className={`rounded-xl border p-2 ${id && id === selectedAsset ? "border-emerald-500" : "border-slate-200 dark:border-slate-700"}`}
            >
              <GalleryImage url={image} productId={productId} label={metadata?.[image]?.altText || `Фото товару ${index + 1}`} />
              {onMetadata && <PhotoMetadataFields value={metadata?.[image]} disabled={disabled || busy}
                onChange={(value) => onMetadata(image, value)} />}
              {index === 0 && <span className="mt-2 block text-xs font-semibold text-brand">Головне фото</span>}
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
                  <button type="button" className="icon-btn text-muted" title="Вліво" aria-label={`Перемістити фото ${index + 1} вліво`}
                    disabled={disabled || busy || index === 0} onClick={() => move(index, index - 1)}><ArrowLeft size={13} /></button>
                  <button type="button" className="icon-btn text-muted" title="Вправо" aria-label={`Перемістити фото ${index + 1} вправо`}
                    disabled={disabled || busy || index === urls.length - 1} onClick={() => move(index, index + 1)}><ArrowRight size={13} /></button>
                  <button
                    type="button"
                    aria-label={`Зробити фото ${index + 1} основним`}
                    className="icon-btn text-muted"
                    disabled={disabled || busy || index === 0}
                    title="Зробити головним"
                    onClick={() => move(index, 0)}
                  >
                    <ArrowUp size={13} />
                  </button>
                  <button
                    type="button"
                    aria-label={`Видалити фото ${index + 1}`}
                    title="Видалити"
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
