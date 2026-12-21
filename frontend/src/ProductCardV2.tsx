import { CheckCircle2, ExternalLink, Globe, Package, ShieldCheck, Sparkles, Truck, XCircle } from "lucide-react";
import { calculateProductMetrics } from "./financeUtils";
import type { ProductCard } from "./types";

interface ProductCardV2Props {
  product: ProductCard;
  onEdit?: (id: string) => void;
  onDelete?: (id: string) => void;
  onView?: (id: string) => void;
}

const statusIcons = {
  draft: <Package size={14} className="text-muted" />,
  pending_review: <Sparkles size={14} className="text-amber-500" />,
  approved: <CheckCircle2 size={14} className="text-emerald-500" />,
  published: <Globe size={14} className="text-brand" />,
  archived: <XCircle size={14} className="text-muted" />,
};

const marketplaceIcons = {
  rozetka: <Truck size={14} className="text-brand" />,
  prom: <ShieldCheck size={14} className="text-amber-500" />,
  epicentr: <Globe size={14} className="text-emerald-500" />,
};

export function ProductCardV2({ product, onEdit, onDelete, onView }: ProductCardV2Props) {
  const price = product.price == null ? null : Number(product.price);
  const metrics = calculateProductMetrics(price ?? 0, null);
  const readiness = product.marketplace_readiness;
  const hasReadiness = readiness && Object.keys(readiness).length > 0;
  const readyCount = hasReadiness ? Object.values(readiness).filter(Boolean).length : 0;
  const totalCount = hasReadiness ? Object.keys(readiness).length : 0;

  return (
    <article className="product-card-v2 panel relative overflow-hidden flex flex-col h-full">
      <div className="flex items-start gap-4 p-4">
        <div className="w-16 h-16 flex-shrink-0 rounded-lg bg-slate-100 dark:bg-slate-800 flex items-center justify-center overflow-hidden group relative">
          {product.image_url ? (
            <img src={product.image_url} alt="" className="w-full h-full object-cover" loading="lazy" />
          ) : (
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <Package size={22} className="mb-1 text-slate-400" />
              <span className="text-[10px] text-slate-400 text-center leading-tight">Без фото · Натисніть, щоб додати</span>
            </div>
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-start justify-between gap-2 mb-1">
            <h3 className="font-medium text-sm line-clamp-2 min-h-[2.5rem] pr-2" title={product.name}>
              {product.name}
            </h3>
            <span className="text-xs font-mono text-muted truncate max-w-[140px]" title={product.sku}>
              {product.sku}
            </span>
          </div>
          <p className="text-xs text-muted mt-1 line-clamp-2">{product.description || "Опис відсутній"}</p>
          <div className="flex flex-wrap items-center gap-2 mt-3">
            <span className={`status status-${product.status === "published" ? "green" : product.status === "approved" ? "emerald" : product.status === "pending_review" ? "amber" : "gray"}`}>
              {product.status}
            </span>
            {product.price && (
              <span className="text-sm font-semibold tabular-nums text-brand">
                {product.price.toLocaleString("uk-UA")} грн
              </span>
            )}
            {product.stock_quantity !== null && (
              <span className={`text-xs font-medium ${product.stock_quantity === 0 ? "text-red-500" : product.stock_quantity < 10 ? "text-amber-500" : "text-emerald-500"}`}>
                На складі: {product.stock_quantity}
              </span>
            )}
          </div>
          {metrics.marginPercent !== null && (
            <div className={`mt-2 text-xs font-medium ${metrics.isLoss ? "text-red-600" : "text-emerald-600"}`}>
              Маржа {metrics.formattedMargin} · Націнка {metrics.formattedMarkup}
            </div>
          )}
          {hasReadiness && (
            <div className="mt-3 flex items-center gap-2">
              <span className="text-xs text-muted">Готовність:</span>
              <div className="flex-1 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div
                  className="h-full rounded-full transition-all"
                  style={{
                    width: `${(readyCount / totalCount) * 100}%`,
                    background: readyCount === totalCount ? "#22c55e" : readyCount > 0 ? "#eab308" : "#ef4444",
                  }}
                />
              </div>
              <span className="text-xs font-medium tabular-nums">
                {readyCount}/{totalCount}
              </span>
            </div>
          )}
        </div>
        <div className="flex flex-col items-end gap-1 p-4 flex-shrink-0">
          {onView && (
            <button
              className="btn-ghost text-xs"
              onClick={() => onView(product.id)}
              aria-label={`Переглянути ${product.name}`}
            >
              <ExternalLink size={14} />
            </button>
          )}
          {onEdit && (
            <button
              className="btn-ghost text-xs"
              onClick={() => onEdit(product.id)}
              aria-label={`Редагувати ${product.name}`}
            >
              <Sparkles size={14} />
            </button>
          )}
          {onDelete && (
            <button
              className="btn-ghost text-xs text-red-500 hover:text-red-600"
              onClick={() => onDelete(product.id)}
              aria-label={`Видалити ${product.name}`}
            >
              <XCircle size={14} />
            </button>
          )}
        </div>
      </div>
      {hasReadiness && (
        <div className="px-4 pb-4 border-t border-slate-100 dark:border-slate-800">
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(readiness).map(([marketplace, ready]) => (
              <span
                key={marketplace}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-medium ${
                  ready
                    ? "bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300"
                    : "bg-red-50 dark:bg-red-950 text-red-700 dark:text-red-300"
                }`}
              >
                {marketplaceIcons[marketplace as keyof typeof marketplaceIcons] || <Globe size={10} />}
                {marketplace}
              </span>
            ))}
          </div>
        </div>
      )}
    </article>
  );
}