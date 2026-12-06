import { workerApi } from "../../api";
import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { AlertCircle, Box, CheckCircle2, Loader2, Package, Plus, Trash2, Truck } from "lucide-react";
import { Spinner } from "../../components";

interface PackItem {
  sku: string;
  name: string;
  qty_ordered: number;
  qty_packed: number;
  qty_to_pack: number;
}

export function WorkerPacking() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [order, setOrder] = useState<any>(null);
  const [items, setItems] = useState<PackItem[]>([]);
  const [boxId, setBoxId] = useState("");
  const [carrier, setCarrier] = useState("nova_poshta");
  const [tracking, setTracking] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    async function load() {
      if (!id) return;
      setLoading(true);
      try {
        const data = await workerApi.orderDetail(id);
        setOrder(data);
        setItems(data.items.map((i) => ({
          sku: i.sku,
          name: i.name,
          qty_ordered: i.quantity,
          qty_packed: i.packed_quantity || 0,
          qty_to_pack: i.quantity - (i.packed_quantity || 0),
        })));
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [id]);

  async function handlePack() {
    if (!id) return;
    setSaving(true);
    setError("");
    try {
      await workerApi.packOrder(id, {
        items: items.map(i => ({ sku: i.sku, qty: i.qty_to_pack })),
        box_id: boxId || undefined,
        carrier: carrier || undefined,
        tracking: tracking || undefined,
      });
      navigate("/orders");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const allPacked = items.every(i => i.qty_to_pack === 0);
  const somePacked = items.some(i => i.qty_to_pack > 0);

  if (loading) return <div className="p-8 text-center"><Spinner /> Завантаження…</div>;
  if (!order) return <div className="p-8 text-center text-red-400">Замовлення не знайдено</div>;

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">Упаковка замовлення</h1>
          <p className="text-slate-400">#{order.id.slice(0, 8)}… · {order.customer_name}</p>
        </div>
        <button onClick={() => navigate("/orders")} className="btn-secondary">← Назад</button>
      </div>

      {error && <div className="p-3 rounded bg-red-500/20 border border-red-500/30 text-red-300 flex items-center gap-2"><AlertCircle size={16} />{error}</div>}

      <div className="panel bg-slate-800/50 border-slate-700">
        <div className="p-4 border-b border-slate-700">
          <h2 className="font-semibold">Товари для упаковки</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead>
              <tr className="border-b border-slate-700 text-left text-sm text-slate-400">
                <th className="p-4">SKU</th>
                <th className="p-4">Товар</th>
                <th className="p-4 text-right">Замовлено</th>
                <th className="p-4 text-right">Упаковано</th>
                <th className="p-4 text-right">Залишилось</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.sku} className="border-b border-slate-700/50">
                  <td className="p-4 font-mono text-sm">{item.sku}</td>
                  <td className="p-4">{item.name}</td>
                  <td className="p-4 text-right font-medium">{item.qty_ordered}</td>
                  <td className="p-4 text-right">{item.qty_packed}</td>
                  <td className="p-4 text-right font-bold text-amber-400">{item.qty_to_pack}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="panel bg-slate-800/50 border-slate-700 p-6 space-y-4">
        <h2 className="font-semibold">Деталі відправки</h2>
        <div className="grid sm:grid-cols-2 gap-4">
          <label className="field-label">
            ID коробки (опціонально)
            <input
              className="input w-full bg-slate-700 border-slate-600 text-white"
              value={boxId}
              onChange={(e) => setBoxId(e.target.value)}
              placeholder="BOX-001"
            />
          </label>
          <label className="field-label">
            Перевізник
            <select
              className="input w-full bg-slate-700 border-slate-600 text-white"
              value={carrier}
              onChange={(e) => setCarrier(e.target.value)}
            >
              <option value="nova_poshta">Нова Пошта</option>
              <option value="ukrposhta">Укрпошта</option>
              <option value="meest">Meest</option>
              <option value="other">Інший</option>
            </select>
          </label>
        </div>
        <label className="field-label">
          Трек-номер (опціонально)
          <input
            className="input w-full bg-slate-700 border-slate-600 text-white font-mono"
            value={tracking}
            onChange={(e) => setTracking(e.target.value)}
            placeholder="NP123456789UA"
          />
        </label>

        <div className="flex justify-end gap-3 pt-4 border-t border-slate-700">
          <button onClick={() => navigate("/orders")} className="btn-secondary" disabled={saving}>
            Скасувати
          </button>
          <button
            onClick={handlePack}
            className="btn-primary"
            disabled={saving || allPacked || !somePacked}
          >
            {saving ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} className="mr-1" />}
            {allPacked ? "Все упаковано" : "Завершити упаковку"}
          </button>
        </div>
      </div>
    </div>
  );
}
