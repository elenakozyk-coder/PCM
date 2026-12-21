import { useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, CheckCircle2, Clock3, LoaderCircle, X } from "lucide-react";
import { useDialog } from "./useDialog";
import type { Severity } from "./errorLevels";
import { MarketplaceChip } from "./components/MarketplaceChip";

export { MarketplaceChip };
export type { MarketplaceReadiness } from "./types";

export const Spinner = ({ size = 18 }: { size?: number }) => (
  <LoaderCircle className="animate-spin" size={size} aria-label="Завантаження" />
);

export function Status({ value, severity }: { value: string; severity?: Severity }) {
  const success = ["success", "confirmed", "synced", "completed"].includes(
    value,
  );
  const error = ["error", "missing", "unknown", "interrupted"].includes(value);
  const label: Record<string, string> = {
    active: "Активний",
    archived: "Архів",
    approved: "Підтверджено",
    published: "Опубліковано",
    pending_review: "Очікує перевірки",
    security_locked: "Блокування безпеки",
    success: "Готово",
    confirmed: "Підтверджено",
    synced: "Синхронізовано",
    draft: "На перевірці",
    error: "Помилка",
    missing: "Неповні дані",
    interrupted: "Перервано",
    unknown: "Перевірте доставку",
    pending: "В обробці",
    queued: "У черзі",
    processing: "Обробка",
    completed: "Завершено",
    cancelled: "Скасовано",
    skipped: "Пропущено",
  };
  return (
    <span
      data-severity={severity ?? (error ? "warning" : "info")}
      className={`status ${success ? "status-green" : severity === "security" ? "bg-black text-white" : severity === "critical" ? "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200" : error ? "status-amber" : "status-gray"}`}
    >
      {success ? <CheckCircle2 size={12} /> : <Clock3 size={12} />}{" "}
      {label[value] || value}
    </span>
  );
}

export function Modal({
  title,
  children,
  onClose,
  wide = false,
  busy = false,
  extraWide = false,
  fullScreenOnMobile = false,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
  busy?: boolean;
  extraWide?: boolean;
  fullScreenOnMobile?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, onClose, busy);
  return createPortal(
    <div
      className={`overlay ${fullScreenOnMobile ? "editor-overlay" : ""}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onClose();
      }}
    >
      <div
        className={`modal ${fullScreenOnMobile ? "w-full h-full sm:h-auto " : ""}${extraWide ? "sm:max-w-5xl" : wide ? "sm:max-w-3xl" : "max-w-lg"}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={ref}
      >
        <header className="flex items-center justify-between gap-4 mb-6">
          <h2 className="text-xl font-semibold">{title}</h2>
          <button
            type="button"
            className="icon-btn"
            aria-label="Закрити"
            disabled={busy}
            onClick={onClose}
          >
            <X size={20} />
          </button>
        </header>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function Library({
  onComplete,
  busy,
}: {
  onComplete?: () => void;
  busy?: boolean;
}) {
  return (
    <div className="max-w-4xl mx-auto">
      <div className="section-kicker">ЗНАННЯ, ЩО ЕКОНОМЛЯТЬ ЧАС</div>
      <h1 className="page-title mt-3">Ваш каталог. Ваші правила.</h1>
      <p className="text-muted mt-3 max-w-xl">
        Короткий маршрут від першого фото до перевіреної картки на маркетплейсі.
      </p>
      <div className="grid md:grid-cols-2 gap-5 mt-8">
        {[
          [
            "01",
            "Почніть з робочого простору",
            "Кожен простір має власні товари, журнал і підключення. Дані іншого простору недоступні без членства.",
          ],
          [
            "02",
            "AI готує — ви перевіряєте",
            "Завантажте чітке фото, оберіть поля та перевірте результат у таблиці. Припущення щодо матеріалів і цін потребують вашого підтвердження.",
          ],
          [
            "03",
            "Зберігайте контроль над експортом",
            "Підтверджуйте картки перед відправкою. Статус «В обробці» означає приймання завдання, а не завершену публікацію.",
          ],
          [
            "04",
            "Працюйте з перевіреними даними",
            "Не завантажуйте чужі персональні дані. Не видавайте оцінку AI за точну ціну чи сертифіковану характеристику. Ключі інтеграцій залишаються на сервері.",
          ],
        ].map(([number, title, text]) => (
          <article className="panel p-6" key={number}>
            <span className="step-number">{number}</span>
            <h2 className="font-semibold mt-4">{title}</h2>
            <p className="text-sm text-muted leading-7 mt-2">{text}</p>
          </article>
        ))}
      </div>
      <div className="panel p-5 mt-5 flex flex-wrap gap-4 items-center justify-between">
        <p className="text-sm text-muted">
          Гарячі клавіші: <kbd>Ctrl / ⌘ + Enter</kbd> — експорт вибраних.{" "}
          <kbd>Esc</kbd> — закрити вікно.
        </p>
        {onComplete && (
          <button className="btn-primary" disabled={busy} onClick={onComplete}>
            {busy ? <Spinner /> : <Check size={16} />} Ознайомився, перейти до
            каталогу
          </button>
        )}
      </div>
    </div>
  );
}
