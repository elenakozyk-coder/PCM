import { useState } from "react";
import { X } from "lucide-react";

export function SeoTags({
  value,
  onChange,
  disabled,
}: {
  value: string[];
  onChange: (tags: string[]) => void;
  disabled: boolean;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  function add() {
    const incoming = text
      .split(/[,\n]/)
      .map((value) => value.trim())
      .filter(Boolean);
    const next = [...new Set([...value, ...incoming])];
    if (next.length > 100 || next.some((tag) => tag.length > 100)) {
      setError("Доступно до 100 тегів, кожен — до 100 символів");
      return;
    }
    onChange(next);
    setText("");
    setError("");
  }
  return (
    <section>
      <h3 className="font-semibold text-sm">SEO-теги</h3>
      <p className="text-xs text-muted mt-2 mb-4">
        Додайте точні пошукові фрази. Enter або кома додає тег.
      </p>
      <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 flex flex-wrap items-center gap-2 min-h-20">
        {value.map((tag) => (
          <span
            key={tag}
            className="flex items-center gap-1.5 text-xs bg-emerald-50 dark:bg-emerald-950 text-brand rounded-full px-3 py-1.5"
          >
            {tag}
            <button
              type="button"
              aria-label={`Видалити тег ${tag}`}
              disabled={disabled}
              onClick={() => onChange(value.filter((item) => item !== tag))}
            >
              <X size={12} />
            </button>
          </span>
        ))}
        <input
          className="input flex-1 min-w-40 border-0 shadow-none"
          aria-label="Новий SEO-тег"
          value={text}
          disabled={disabled}
          onChange={(event) => setText(event.target.value)}
          onBlur={add}
          onKeyDown={(event) => {
            if (["Enter", ","].includes(event.key)) {
              event.preventDefault();
              add();
            }
          }}
          placeholder="Наприклад, футболка бавовняна"
        />
      </div>
      <p className="text-xs text-muted mt-2">{value.length} / 100 тегів</p>
      {error && (
        <p role="alert" className="text-amber-700 text-xs mt-2">
          {error}
        </p>
      )}
    </section>
  );
}
