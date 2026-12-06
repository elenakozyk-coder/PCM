import { useWorkerAuth } from "../hooks/useWorkerAuth";
import { workerApi } from "../../api";
import { Link } from "react-router-dom";
import { Box, Package, Truck, AlertCircle, CheckCircle2, Clock } from "lucide-react";
import { useEffect, useState } from "react";

export function WorkerDashboard() {
  const { session } = useWorkerAuth();
  const user = session?.user;
  const [stats, setStats] = useState({
    pending_orders: 0,
    packing_orders: 0,
    shipped_today: 0,
    low_stock: 0,
  });
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      try {
        const [orders, products] = await Promise.all([
          workerApi.orders({ status: "pending", limit: 1 }),
          workerApi.orders({ status: "packing", limit: 1 }),
        ]);
        setStats({
          pending_orders: orders.total,
          packing_orders: products.total,
          shipped_today: 0,
          low_stock: 0,
        });
      } catch {
        // ignore
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  const statCards = [
    { label: "Очікують упаковки", value: stats.pending_orders, icon: Package, color: "text-amber-400", bg: "bg-amber-500/10" },
    { label: "В процесі упаковки", value: stats.packing_orders, icon: Box, color: "text-cyan-400", bg: "bg-cyan-500/10" },
    { label: "Відправлено сьогодні", value: stats.shipped_today, icon: Truck, color: "text-emerald-400", bg: "bg-emerald-500/10" },
    { label: "Низький запас", value: stats.low_stock, icon: AlertCircle, color: "text-red-400", bg: "bg-red-500/10" },
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Дашборд</h1>
          <p className="text-slate-400">Вітаємо, {user?.name || user?.email}!</p>
        </div>
      </div>

      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {statCards.map((card) => (
          <div key={card.label} className="panel bg-slate-800/50 border-slate-700 p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-slate-400">{card.label}</p>
                <p className="text-3xl font-bold tabular-nums mt-1">{card.value}</p>
              </div>
              <div className={`p-3 rounded-xl ${card.bg} ${card.color}`}>
                <card.icon size={24} />
              </div>
            </div>
          </div>
        ))}
      </div>

      <div className="panel bg-slate-800/50 border-slate-700">
        <div className="p-4 border-b border-slate-700">
          <h2 className="font-semibold">Швидкі дії</h2>
        </div>
        <div className="p-4 grid sm:grid-cols-3 gap-3">
          <Link to="/orders" className="btn-secondary flex flex-col items-center gap-2 py-4">
            <Package size={24} />
            <span>Замовлення</span>
          </Link>
          <Link to="/scanner" className="btn-secondary flex flex-col items-center gap-2 py-4">
            <Box size={24} />
            <span>Сканер</span>
          </Link>
          <Link to="/labels" className="btn-secondary flex flex-col items-center gap-2 py-4">
            <Truck size={24} />
            <span>Етикетки</span>
          </Link>
        </div>
      </div>
    </div>
  );
}
