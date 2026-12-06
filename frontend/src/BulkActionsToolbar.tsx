import { Check, Copy, FileText, Package, Sparkles, Trash2, Truck } from "lucide-react";
import type { ProductCard } from "./types";

interface BulkActionsToolbarProps {
  selectedCount: number;
  selectedProducts: ProductCard[];
  onBulkUpdate: (updates: Partial<ProductCard>) => Promise<void>;
  onBulkDelete: () => Promise<void>;
  onBulkDuplicate: () => Promise<void>;
  onBulkExport: () => Promise<void>;
  onClearSelection: () => void;
  busy: boolean;
}

export function BulkActionsToolbar({
  selectedCount,
  selectedProducts,
  onBulkUpdate,
  onBulkDelete,
  onBulkDuplicate,
  onBulkExport,
  onClearSelection,
  busy,
}: BulkActionsToolbarProps) {
  if (selectedCount === 0) return null;

  const statuses = [...new Set(selectedProducts.map((p) => p.status))];
  const canPublish = statuses.every((s) => s === "approved" || s === "draft");
  const canApprove = statuses.every((s) => s === "pending_review" || s === "draft");

  return (
    <div className="panel p-4 border-t border-slate-100 dark:border-slate-800 sticky bottom-0 z-10 bg-white dark:bg-slate-900 shadow-lg">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="text-sm font-medium">
            Обрано <strong>{selectedCount}</strong> товар{selectedCount === 1 ? "" : selectedCount < 5 ? "и" : "ів"}
          </span>
          <button className="btn-ghost text-xs" onClick={onClearSelection} disabled={busy}>
            Скасувати вибір
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            className="input w-auto min-w-[160px]"
            disabled={busy}
            onChange={async (e) => {
              if (e.target.value) await onBulkUpdate({ status: e.target.value as ProductCard["status"] });
            }}
          >
            <option value="">Змінити статус…</option>
            {canPublish && <option value="published">Опублікувати</option>}
            {canApprove && <option value="approved">Підтвердити</option>}
            <option value="pending_review">На відправку</option>
            <option value="draft">У чернетки</option>
            <option value="archived">Архівувати</option>
          </select>
          <button className="btn-secondary" onClick={onBulkDuplicate} disabled={busy || selectedCount > 50}>
            <Copy size={14} className="mr-1" /> Дублювати
          </button>
          <button className="btn-secondary" onClick={onBulkExport} disabled={busy}>
            <FileText size={14} className="mr-1" /> Експорт CSV
          </button>
          <button className="btn-secondary text-red-500 hover:text-red-600 border-red-200 dark:border-red-900" onClick={onBulkDelete} disabled={busy}>
            <Trash2 size={14} className="mr-1" /> Видалити
          </button>
        </div>
      </div>
    </div>
  );
}