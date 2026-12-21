import { Copy, FileText, Sparkles, Trash2 } from "lucide-react";
import type { ProductCard } from "./types";
import { pluralizeUk } from "./formatters";
import { restrictedAction } from "./usePermissions";

interface BulkActionsToolbarProps {
  selectedCount: number;
  allowed: { status: boolean; duplicate: boolean; export: boolean; delete: boolean };
  onBulkUpdate: (updates: Partial<ProductCard>) => Promise<void>;
  onBulkDelete: () => Promise<void>;
  onBulkDuplicate: () => Promise<void>;
  onBulkExport: () => Promise<void>;
  onClearSelection: () => void;
  canAutofill?: boolean;
  onBulkAutofill?: () => void;
  busy: boolean;
}

export function BulkActionsToolbar({
  selectedCount,
  allowed,
  onBulkUpdate,
  onBulkDelete,
  onBulkDuplicate,
  onBulkExport,
  onClearSelection,
  canAutofill,
  onBulkAutofill,
  busy,
}: BulkActionsToolbarProps) {
  if (selectedCount === 0 || (!onBulkAutofill && !Object.values(allowed).some(Boolean))) return null;

  return (
    <div className="panel fixed bottom-3 left-3 right-3 z-30 flex flex-wrap items-center justify-between gap-3 p-3 shadow-lg sm:left-1/2 sm:right-auto sm:w-max sm:max-w-[calc(100vw-1.5rem)] sm:-translate-x-1/2">
      <div className="flex items-center gap-3">
        <span className="text-sm font-medium">
          Обрано <strong>{selectedCount}</strong> {pluralizeUk(selectedCount, ["товар", "товари", "товарів"])}
        </span>
        <button className="btn-ghost text-xs" onClick={onClearSelection} disabled={busy}>
          Скасувати вибір
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {onBulkAutofill && <button type="button" className="btn-secondary" disabled={busy || !canAutofill}
          title={!canAutofill ? restrictedAction : undefined} onClick={onBulkAutofill}>
          <Sparkles size={14} /> AI Автозаповнення
        </button>}
        {allowed.status && <select
          className="input w-auto min-w-[160px] max-w-full"
          aria-label="Змінити статус вибраних товарів"
          value=""
          disabled={busy}
          onChange={async (e) => {
            if (e.target.value) await onBulkUpdate({ status: e.target.value as ProductCard["status"] });
          }}
        >
          <option value="">Змінити статус…</option>
          <option value="active">Активний</option>
          <option value="draft">Чернетка</option>
          <option value="archived">Архів</option>
        </select>}
        {allowed.duplicate && <button className="btn-secondary" onClick={onBulkDuplicate} disabled={busy || selectedCount > 100}>
          <Copy size={14} className="mr-1" /> Дублювати
        </button>}
        {allowed.export && <button className="btn-secondary" onClick={onBulkExport} disabled={busy}>
          <FileText size={14} className="mr-1" /> Експортувати
        </button>}
        {allowed.delete && <button className="btn-secondary text-red-500 hover:text-red-600 border-red-200 dark:border-red-900" onClick={onBulkDelete} disabled={busy}>
          <Trash2 size={14} className="mr-1" /> Видалити
        </button>}
      </div>
    </div>
  );
}
