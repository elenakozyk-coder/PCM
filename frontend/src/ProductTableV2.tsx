import { Check, ChevronDown, ChevronUp, Search, Sparkles, Truck } from "lucide-react";
import { useMemo, useState } from "react";
import type { ProductCard } from "./types";

interface ProductTableV2Props {
  products: ProductCard[];
  selectedIds: Set<string>;
  onSelect: (id: string, selected: boolean) => void;
  onSelectAll: (selected: boolean) => void;
  onEdit: (id: string) => void;
  onView: (id: string) => void;
  onDelete: (id: string) => void;
  sortKey: string;
  sortDir: "asc" | "desc";
  onSort: (key: string) => void;
  filter: string;
  onFilter: (value: string) => void;
}

const statusOrder = { published: 0, approved: 1, pending_review: 2, draft: 3, archived: 4 };

export function ProductTableV2({
  products,
  selectedIds,
  onSelect,
  onSelectAll,
  onEdit,
  onView,
  onDelete,
  sortKey,
  sortDir,
  onSort,
  filter,
  onFilter,
}: ProductTableV2Props) {
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    let result = products;
    if (filter) {
      const q = filter.toLowerCase();
      result = result.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q) ||
          (p.description || "").toLowerCase().includes(q),
      );
    }
    result = [...result].sort((a, b) => {
      const aVal = (a as Record<string, unknown>)[sortKey];
      const bVal = (b as Record<string, unknown>)[sortKey];
      if (aVal === bVal) return 0;
      const dir = sortDir === "asc" ? 1 : -1;
      if (typeof aVal === "number" && typeof bVal === "number") return (aVal - bVal) * dir;
      if (aVal instanceof Date && bVal instanceof Date) return (aVal.getTime() - bVal.getTime()) * dir;
      return String(aVal).localeCompare(String(bVal)) * dir;
    });
    return result;
  }, [products, filter, sortKey, sortDir]);

  const allSelected = products.length > 0 && products.every((p) => selectedIds.has(p.id));
  const someSelected = products.some((p) => selectedIds.has(p.id));

  return (
    <div className="panel overflow-hidden">
      <div className="p-4 border-b border-slate-100 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-3">
          <label className="relative flex-1 min-w-[200px] max-w-md">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
            <input
              type="search"
              className="input w-full pl-10"
              placeholder="Пошук за назвою, SKU, описом…"
              value={filter}
              onChange={(e) => onFilter(e.target.value)}
            />
          </label>
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="data-table w-full" role="grid">
          <thead>
            <tr>
              <th className="w-10">
                <input
                  type="checkbox"
                  checked={allSelected}
                  ref={(input) => {
                    if (input) input.indeterminate = someSelected && !allSelected;
                  }}
                  onChange={(e) => onSelectAll(e.target.checked)}
                  aria-label="Обрати всі товари"
                />
              </th>
              <th onClick={() => onSort("name")} className="cursor-pointer select-none">
                <div className="flex items-center gap-1">
                  Товар
                  {sortKey === "name" && (sortDir === "asc" ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
                </div>
              </th>
              <th onClick={() => onSort("sku")} className="cursor-pointer select-none w-32">
                <div className="flex items-center gap-1">
                  SKU
                  {sortKey === "sku" && (sortDir === "asc" ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
                </div>
              </th>
              <th onClick={() => onSort("status")} className="cursor-pointer select-none w-32">
                <div className="flex items-center gap-1">
                  Статус
                  {sortKey === "status" && (sortDir === "asc" ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
                </div>
              </th>
              <th onClick={() => onSort("price")} className="cursor-pointer select-none w-28 text-right">
                <div className="flex items-center gap-1 justify-end">
                  Ціна
                  {sortKey === "price" && (sortDir === "asc" ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
                </div>
              </th>
              <th onClick={() => onSort("stock_quantity")} className="cursor-pointer select-none w-28 text-right">
                <div className="flex items-center gap-1 justify-end">
                  Склад
                  {sortKey === "stock_quantity" && (sortDir === "asc" ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
                </div>
              </th>
              <th className="w-36">Маркетплейси</th>
              <th className="w-28">Дії</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((product) => (
              <tr key={product.id} className={expandedId === product.id ? "bg-slate-50 dark:bg-slate-900" : ""}>
                <td>
                  <input
                    type="checkbox"
                    checked={selectedIds.has(product.id)}
                    onChange={(e) => onSelect(product.id, e.target.checked)}
                    aria-label={`Обрати ${product.name}`}
                  />
                </td>
                <td>
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 flex-shrink-0 rounded bg-slate-100 dark:bg-slate-800 flex items-center justify-center overflow-hidden">
                      {product.image_url ? (
                        <img src={product.image_url} alt="" className="w-full h-full object-cover" loading="lazy" />
                      ) : (
                        <Truck size={20} className="text-muted" />
                      )}
                    </div>
                    <div>
                      <div className="font-medium text-sm">{product.name}</div>
                      <div className="text-xs text-muted">{product.description || "Опис відсутній"}</div>
                    </div>
                  </div>
                </td>
                <td className="font-mono text-sm">{product.sku}</td>
                <td>
                  <span className={`status status-${product.status === "published" ? "green" : product.status === "approved" ? "emerald" : product.status === "pending_review" ? "amber" : product.status === "archived" ? "red" : "gray"}`}>
                    {product.status}
                  </span>
                </td>
                <td className="text-right font-medium tabular-nums">
                  {product.price ? `${product.price.toLocaleString("uk-UA")} грн` : "—"}
                </td>
                <td className="text-right font-medium tabular-nums">
                  {product.stock_quantity !== null ? (
                    <span className={product.stock_quantity === 0 ? "text-red-500" : product.stock_quantity < 10 ? "text-amber-500" : "text-emerald-500"}>
                      {product.stock_quantity}
                    </span>
                  ) : (
                    "—"
                  )}
                </td>
                <td>
                  {product.marketplace_readiness && Object.keys(product.marketplace_readiness).length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {Object.entries(product.marketplace_readiness).map(([marketplace, ready]) => (
                        <span
                          key={marketplace}
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium ${
                            ready
                              ? "bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300"
                              : "bg-red-50 dark:bg-red-950 text-red-700 dark:text-red-300"
                          }`}
                        >
                          {ready ? <Check size={10} className="text-emerald-500" /> : <Sparkles size={10} className="text-amber-500" />}
                          {marketplace.slice(0, 3).toUpperCase()}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-xs text-muted">—</span>
                  )}
                </td>
                <td>
                  <div className="flex items-center gap-1">
                    <button className="btn-ghost text-xs" onClick={() => onView(product.id)} aria-label="Перегляд">
                      <Sparkles size={14} />
                    </button>
                    <button className="btn-ghost text-xs" onClick={() => onEdit(product.id)} aria-label="Редагування">
                      <Check size={14} />
                    </button>
                    <button className="btn-ghost text-xs text-red-500" onClick={() => onDelete(product.id)} aria-label="Видалення">
                      <Truck size={14} />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={8} className="p-10 text-center text-muted">
                  Товари не знайдено
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {expandedId && (
        <tr className="bg-slate-50 dark:bg-slate-900">
          <td colSpan={8} className="p-4 border-t border-slate-100 dark:border-slate-800">
            <div className="text-sm text-muted">Детальна інформація для {expandedId}</div>
          </td>
        </tr>
      )}
    </div>
  );
}
