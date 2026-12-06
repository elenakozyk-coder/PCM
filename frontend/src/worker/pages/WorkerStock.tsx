import { workerApi } from "../../api";
import { useState, type FormEvent } from "react";
import { AlertCircle, CheckCircle2, Loader2, Minus, Package, Plus, Search, TrendingUp } from "lucide-react";
import { Spinner } from "../../components";

const reasons = [
  "Поступлення товару",
  "Списання браку",
  "Переміщення між складами",
  "Корекція інвентаризації",
  "Повернення від клієнта",
  "Інше",
];

export function WorkerStock() {
  const [productId, setProductId] = useState("");
  const [product, setProduct] = useState<any>(null);
  const [delta, setDelta] = useState(0);
  const [reason, setReason] = useState(reasons[0]);
  const [customReason, setCustomReason] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{ success?: string; error?: string } | null>(null);

  async function searchProduct() {
    if (!productId.trim()) return;
    setLoading(true);
    setProduct(null);
    setResult(null);
    try {
      const data = await workerApi.products(productId, 1);
      if (data.items.length > 0) {
        setProduct(data.items[0]);
      } else {
        setResult({ error: "Товар не знайдено" });
      }
    } catch (err) {
      setResult({ error: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }

  async function adjustStock(event: FormEvent) {
    event.preventDefault();
    if (!product || delta === 0) return;
    setLoading(true);
    setResult(null);
    try {
      const finalReason = reason === "Інше" ? customReason : reason;
      await workerApi.adjustStock(product.id, delta, finalReason);
      setResult({ success: `Склад оновлено: ${delta > 0 ? "+" : ""}${delta}` });
      setProduct({ ...product, stock_quantity: (product.stock_quantity || 0) + delta });
      setDelta(0);
    } catch (err) {
      setResult({ error: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-2xl font-bold">Корекція складу</h1>
        <p className="text-slate-400">Швидке оновлення кількості товару на складі</p>
      </div>

      <div className="panel bg-slate-800/50 border-slate-700 p-6 space-y-4">
        <div className="flex gap-2">
          <input
            type="text"
            className="input flex-1 bg-slate-700 border-slate-600 text-white font-mono"
            value={productId}
            onChange={(e) => setProductId(e.target.value)}
            placeholder="SKU або ID товару"
          />
          <button onClick={searchProduct} className="btn-secondary" disabled={loading || !productId.trim()}>
            {loading ? <Loader2 size={18} className="animate-spin" /> : <Search size={18} />}
          </button>
        </div>

        {product && (
          <div className="p-4 rounded bg-slate-700/50 border border-slate-600 space-y-3 animate-fade-in">
            <div className="flex items-center gap-4">
              <div className="w-16 h-16 rounded bg-slate-800 flex items-center justify-center flex-shrink-0">
                {product.image_url ? <img src={product.image_url} alt="" className="w-full h-full object-cover rounded" /> : <Package size={32} className="text-slate-500" />}
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="font-semibold truncate">{product.name}</h3>
                <p className="text-sm text-slate-400 font-mono">{product.sku}</p>
              </div>
              <div className="text-right">
                <p className="text-slate-400 text-sm">Поточний склад</p>
                <p className="text-2xl font-bold tabular-nums text-emerald-400">{product.stock_quantity ?? 0}</p>
              </div>
            </div>
          </div>
        )}

        {product && (
          <form onSubmit={adjustStock} className="space-y-4">
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => setDelta(d => d - 1)}
                className="btn-secondary w-12 h-12"
                disabled={loading}
              >
                <Minus size={20} />
              </button>
              <input
                type="number"
                className="input flex-1 text-center text-2xl font-mono bg-slate-700 border-slate-600 text-white"
                value={delta}
                onChange={(e) => setDelta(Number(e.target.value) || 0)}
                placeholder="0"
                disabled={loading}
              />
              <button
                type="button"
                onClick={() => setDelta(d => d + 1)}
                className="btn-secondary w-12 h-12"
                disabled={loading}
              >
                <Plus size={20} />
              </button>
            </div>

            <label className="field-label block">
              Причина
              <select
                className="input w-full bg-slate-700 border-slate-600 text-white"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                disabled={loading}
              >
                {reasons.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>

            {reason === "Інше" && (
              <label className="field-label block">
                Вкажіть причину
                <input
                  type="text"
                  className="input w-full bg-slate-700 border-slate-600 text-white"
                  value={customReason}
                  onChange={(e) => setCustomReason(e.target.value)}
                  placeholder="Опис причини..."
                  disabled={loading}
                />
              </label>
            )}

            <button type="submit" className="btn-primary w-full justify-center py-3" disabled={loading || delta === 0}>
              {loading ? <Loader2 size={18} className="animate-spin" /> : <TrendingUp size={18} className="mr-2" />}
              Застосувати зміну ({delta > 0 ? "+" : ""}{delta})
            </button>

            {result?.error && (
              <div className="p-3 rounded bg-red-500/20 border border-red-500/30 text-red-300 flex items-center gap-2">
                <AlertCircle size={16} /> {result.error}
              </div>
            )}
            {result?.success && (
              <div className="p-3 rounded bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 flex items-center gap-2">
                <CheckCircle2 size={16} /> {result.success}
              </div>
            )}
          </form>
        )}
      </div>
    </div>
  );
}
