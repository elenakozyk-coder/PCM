import { workerApi } from "../../api";
import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Filter, Search, User } from "lucide-react";
import { Spinner } from "../../components";

const actionLabels: Record<string, string> = {
  login: "Вхід",
  logout: "Вихід",
  order_pack: "Упаковка замовлення",
  order_ship: "Відправка замовлення",
  label_print: "Друк етикеток",
  stock_adjust: "Корекція складу",
  product_view: "Перегляд товару",
  scan: "Сканування",
};

export function WorkerAudit() {
  const [logs, setLogs] = useState<unknown[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize] = useState(50);
  const [actorId, setActorId] = useState("");
  const [action, setAction] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    async function load() {
      setLoading(true);
      try {
        const data = await workerApi.actions({ limit: pageSize, offset: (page - 1) * pageSize, user_id: actorId, action });
        if (mounted) {
          setLogs(data.items);
          setTotal(data.total ?? data.items.length);
        }
      } catch {
        if (mounted) { setLogs([]); setTotal(0); }
      } finally {
        if (mounted) setLoading(false);
      }
    }
    load();
    return () => { mounted = false; };
  }, [page, actorId, action]);

  const totalPages = Math.ceil(total / pageSize);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">Аудіт-лог</h1>
          <p className="text-slate-400">Історія дій користувачів порталу</p>
        </div>
        <div className="flex gap-3">
          <select
            value={action}
            onChange={(e) => { setAction(e.target.value); setPage(1); }}
            className="input bg-slate-800 border-slate-700 text-white w-48"
          >
            <option value="">Всі дії</option>
            {Object.entries(actionLabels).map(([key, label]) => (
              <option key={key} value={key}>{label}</option>
            ))}
          </select>
          <div className="relative w-48">
            <User size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              className="input w-full pl-10 bg-slate-800 border-slate-700 text-white placeholder-slate-500"
              placeholder="ID користувача"
              value={actorId}
              onChange={(e) => { setActorId(e.target.value); setPage(1); }}
            />
          </div>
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
                    <th className="p-4">Час</th>
                    <th className="p-4">Користувач</th>
                    <th className="p-4">Дія</th>
                    <th className="p-4">Деталі</th>
                    <th className="p-4">IP</th>
                  </tr>
                </thead>
                <tbody>
                  {logs.map((log: any) => (
                    <tr key={log.id} className="border-b border-slate-700/50 hover:bg-slate-700/30">
                      <td className="p-4 text-sm text-slate-300 font-mono">
                        {log.created_at ? new Date(log.created_at).toLocaleString("uk-UA") : "—"}
                      </td>
                      <td className="p-4">
                        <div className="flex items-center gap-2">
                          <div className="w-6 h-6 rounded-full bg-slate-700 flex items-center justify-center">
                            <User size={12} className="text-slate-400" />
                          </div>
                          <span className="font-mono text-sm">{log.actor_id?.slice(0, 8)}…</span>
                        </div>
                      </td>
                      <td className="p-4">
                        <span className="px-2 py-1 rounded text-xs font-medium bg-cyan-500/20 text-cyan-400">
                          {actionLabels[log.action] || log.action}
                        </span>
                      </td>
                      <td className="p-4 text-sm text-slate-400 max-w-xs truncate">
                        {log.details ? JSON.stringify(log.details) : "—"}
                      </td>
                      <td className="p-4 text-sm text-slate-400 font-mono">{log.ip_address || "—"}</td>
                    </tr>
                  ))}
                  {logs.length === 0 && (
                    <tr><td colSpan={5} className="p-8 text-center text-slate-400">Записів не знайдено</td></tr>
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
