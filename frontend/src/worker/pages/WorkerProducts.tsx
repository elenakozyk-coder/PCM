import { workerApi } from "../../api";
import { useEffect, useState } from "react";
import { Box, ChevronLeft, ChevronRight, Package, Search, Sparkles } from "lucide-react";
import { Spinner } from "../../components";

export function WorkerProducts() {
  const [products, setProducts] = useState<unknown[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    async function load() {
      setLoading(true);
      try {
        const data = await workerApi.products(search, pageSize, (page - 1) * pageSize);
        if (mounted) {
          setProducts(data.items);
          setTotal(data.total ?? data.items.length);
        }
      } catch {
        if (mounted) { setProducts([]); setTotal(0); }
      } finally {
        if (mounted) setLoading(false);
      }
    }
    load();
    return () => { mounted = false; };
  }, [page, search]);

  const totalPages = Math.ceil(total / pageSize);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Товари</h1>
          <p className="text-slate-400">Пошук та перегляд каталогу</p>
        </div>
        <div className="relative w-64">
          <Search size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            type="search"
            className="input w-full pl-10 bg-slate-800 border-slate-700 text-white placeholder-slate-500"
            placeholder="Пошук за SKU, назвою…"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          />
        </div>
      </div>

      <div className="panel bg-slate-800/50 border-slate-700 overflow-hidden">
        {loading ? (
          <div className="p-8 text-center"><Spinner /> Завантаження…</div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-slate-700 text-left text-sm text-slate-400">
                    <th className="p-4 w-16"></th>
                    <th className="p-4">SKU</th>
                    <th className="p-4">Назва</th>
                    <th className="p-4 text-right">Ціна</th>
                    <th className="p-4 text-right">Склад</th>
                    <th className="p-4">Статус</th>
                  </tr>
                </thead>
                <tbody>
                  {products.map((p: any) => (
                    <tr key={p.id} className="border-b border-slate-700/50 hover:bg-slate-700/30">
                      <td className="p-4">
                        <div className="w-10 h-10 rounded bg-slate-700 flex items-center justify-center">
                          {p.image_url ? <img src={p.image_url} alt="" className="w-full h-full object-cover rounded" /> : <Package size={20} className="text-slate-500" />}
                        </div>
                      </td>
                      <td className="p-4 font-mono text-sm">{p.sku}</td>
                      <td className="p-4">{p.name}</td>
                      <td className="p-4 text-right font-medium tabular-nums">{p.price?.toLocaleString("uk-UA") || "—"} грн</td>
                      <td className="p-4 text-right font-medium tabular-nums">
                        {p.stock_quantity !== null ? (
                          <span className={p.stock_quantity === 0 ? "text-red-400" : p.stock_quantity < 10 ? "text-amber-400" : "text-emerald-400"}>
                            {p.stock_quantity}
                          </span>
                        ) : "—"}
                      </td>
                      <td className="p-4">
                        <span className={`px-2 py-1 rounded text-xs font-medium ${p.status === "published" ? "bg-emerald-500/20 text-emerald-400" : p.status === "approved" ? "bg-cyan-500/20 text-cyan-400" : "bg-slate-500/20 text-slate-400"}`}>
                          {p.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {products.length === 0 && (
                    <tr><td colSpan={6} className="p-8 text-center text-slate-400">Товарів не знайдено</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            {totalPages > 1 && (
              <div className="p-4 border-t border-slate-700 flex items-center justify-between">
                <p className="text-sm text-slate-400">Сторінка {page} з {totalPages} · Всього {total}</p>
                <div className="flex gap-2">
                  <button className="btn-secondary text-sm" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}><ChevronLeft size={16} /></button>
                  <button className="btn-secondary text-sm" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages}><ChevronRight size={16} /></button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
