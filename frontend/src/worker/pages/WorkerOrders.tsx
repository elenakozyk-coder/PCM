import { workerApi } from "../../api";
import { Link } from "react-router-dom";
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Package, Search, Truck } from "lucide-react";
import { Spinner } from "../../components";

const statusLabels: Record<string, { label: string; color: string }> = {
  pending: { label: "Очікує", color: "bg-amber-500/20 text-amber-400" },
  packing: { label: "Упаковується", color: "bg-cyan-500/20 text-cyan-400" },
  packed: { label: "Упаковано", color: "bg-emerald-500/20 text-emerald-400" },
  shipped: { label: "Відправлено", color: "bg-blue-500/20 text-blue-400" },
  cancelled: { label: "Скасовано", color: "bg-red-500/20 text-red-400" },
};

export function WorkerOrders() {
  const [orders, setOrders] = useState<unknown[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(20);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    async function load() {
      setLoading(true);
      try {
        const data = await workerApi.orders({ status, limit: pageSize, offset: (page - 1) * pageSize });
        if (mounted) {
          setOrders(data.items);
          setTotal(data.total);
        }
      } catch {
        if (mounted) {
          setOrders([]);
          setTotal(0);
        }
      } finally {
        if (mounted) setLoading(false);
      }
    }
    load();
    return () => { mounted = false; };
  }, [page, status]);

  const totalPages = Math.ceil(total / pageSize);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Замовлення</h1>
          <p className="text-slate-400">Управління та відстеження замовлень</p>
        </div>
        <div className="flex items-center gap-3">
          <select
            value={status}
            onChange={(e) => { setStatus(e.target.value); setPage(1); }}
            className="input bg-slate-800 border-slate-700 text-white w-48"
          >
            <option value="">Всі статуси</option>
            <option value="pending">Очікує</option>
            <option value="packing">Упаковується</option>
            <option value="packed">Упаковано</option>
            <option value="shipped">Відправлено</option>
            <option value="cancelled">Скасовано</option>
          </select>
        </div>
      </div>

      <div className="panel bg-slate-800/50 border-slate-700 overflow-hidden">
        {loading ? (
          <div className="p-8 text-center"><Spinner /> Завантаження замовлень…</div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b border-slate-700 text-left text-sm text-slate-400">
                    <th className="p-4 w-10"></th>
                    <th className="p-4">ID</th>
                    <th className="p-4">Клієнт</th>
                    <th className="p-4">Статус</th>
                    <th className="p-4">Товари</th>
                    <th className="p-4">Сума</th>
                    <th className="p-4">Створено</th>
                    <th className="p-4 w-36">Дії</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.map((order: any) => (
                    <tr key={order.id} className="border-b border-slate-700/50 hover:bg-slate-700/30">
                      <td className="p-4">
                        <input type="checkbox" className="rounded border-slate-600" />
                      </td>
                      <td className="p-4 font-mono text-sm">{order.id.slice(0, 8)}…</td>
                      <td className="p-4">{order.customer_name || "—"}</td>
                      <td className="p-4">
                        {(() => {
                          const s = statusLabels[order.status] || { label: order.status, color: "bg-slate-500/20 text-slate-400" };
                          return <span className={`px-2 py-1 rounded text-xs font-medium ${s.color}`}>{s.label}</span>;
                        })()}
                      </td>
                      <td className="p-4 text-sm">{order.items_count || 0} тов.</td>
                      <td className="p-4 font-medium tabular-nums">{order.total_amount?.toLocaleString("uk-UA") || "—"} грн</td>
                      <td className="p-4 text-sm text-slate-400">{order.created_at ? new Date(order.created_at).toLocaleDateString("uk-UA") : "—"}</td>
                      <td className="p-4">
                        <Link to={`/orders/${order.id}/pack`} className="btn-secondary text-sm">Упакувати</Link>
                      </td>
                    </tr>
                  ))}
                  {orders.length === 0 && (
                    <tr>
                      <td colSpan={8} className="p-8 text-center text-slate-400">Замовлень не знайдено</td>
                    </tr>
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
