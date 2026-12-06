import { workerApi } from "../../api";
import { useState } from "react";
import { CheckCircle2, Download, Loader2, Package, Printer } from "lucide-react";

export function WorkerLabels() {
  const [orderIds, setOrderIds] = useState("");
  const [format, setFormat] = useState<"A6" | "A4">("A6");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{ labels?: { id: string; url: string }[]; error?: string } | null>(null);

  async function generate() {
    if (!orderIds.trim()) return;
    setLoading(true);
    setResult(null);
    try {
      const ids = [...new Set(orderIds.split(/[\s,]+/).filter(Boolean))];
      const labelFormat = format === "A6" ? "thermal_4x6" : "a4_pdf";
      const labels = await Promise.all(ids.map(async (id) => {
        const { pdf_url } = await workerApi.printLabels(id, labelFormat);
        return { id, url: pdf_url };
      }));
      setResult({ labels });
    } catch (err) {
      setResult({ error: (err as Error).message });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6 max-w-2xl">
      <div>
        <h1 className="text-2xl font-bold">Друк етикеток</h1>
        <p className="text-slate-400">Генерація етикеток для відправки замовлень</p>
      </div>

      <div className="panel bg-slate-800/50 border-slate-700 p-6 space-y-4">
        <label className="field-label block">
          ID замовлень (через кому або новий рядок)
          <textarea
            className="input w-full bg-slate-700 border-slate-600 text-white min-h-[120px] font-mono text-sm"
            value={orderIds}
            onChange={(e) => setOrderIds(e.target.value)}
            placeholder="ORD-001, ORD-002, ORD-003&#10;ORD-004"
            disabled={loading}
          />
        </label>

        <div className="flex items-center gap-4">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="radio" value="A6" checked={format === "A6"} onChange={() => setFormat("A6")} className="accent-cyan-500" />
            <span className="text-sm">A6 (100×150 мм) — термопринтер</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="radio" value="A4" checked={format === "A4"} onChange={() => setFormat("A4")} className="accent-cyan-500" />
            <span className="text-sm">A4 — офісний принтер</span>
          </label>
        </div>

        <button
          onClick={generate}
          className="btn-primary w-full justify-center py-3"
          disabled={loading || !orderIds.split(/[\s,]+/).some(Boolean)}
        >
          {loading ? <Loader2 size={18} className="animate-spin" /> : <Printer size={18} className="mr-2" />}
          Згенерувати PDF
        </button>

        {result?.error && (
          <div className="p-3 rounded bg-red-500/20 border border-red-500/30 text-red-300 flex items-center gap-2">
            <Package size={16} /> {result.error}
          </div>
        )}
        {!!result?.labels?.length && (
          <div className="p-3 rounded bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 space-y-2">
            <div className="flex items-center gap-2"><CheckCircle2 size={16} /> Етикетки згенеровано!</div>
            {result.labels.map(({ id, url }) => (
              <a key={id} href={url} target="_blank" rel="noopener noreferrer" className="btn-secondary w-full justify-center inline-flex">
                <Download size={16} className="mr-1" /> Завантажити PDF для {id}
              </a>
            ))}
          </div>
        )}
      </div>

      <div className="panel bg-slate-800/50 border-slate-700 p-6">
        <h2 className="font-semibold mb-4">Інструкція</h2>
        <ol className="space-y-2 text-sm text-slate-300 list-decimal list-inside">
          <li>Введіть ID замовлень, для яких потрібні етикетки</li>
          <li>Оберіть формат: A6 для термопринтера, A4 для звичайного</li>
          <li>Натисніть «Згенерувати PDF»</li>
          <li>Роздрукуйте файл та накліть на посилки</li>
        </ol>
      </div>
    </div>
  );
}
