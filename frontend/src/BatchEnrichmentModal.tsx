import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Sparkles } from "lucide-react";
import toast from "react-hot-toast";
import { batchEnrichProducts, type BatchProgress } from "./aiAutofillOrchestrator";
import { Modal, Spinner } from "./components";
import { Notice } from "./notices";
import { useOpenRouter } from "./OpenRouterContext";
import { missingKeyMessage } from "./openRouterService";
import type { CatalogScope } from "./productStorageService";
import type { Card } from "./types";

export function BatchEnrichmentModal({ count, scope, allowPricing, resolveProducts, onSaved, onComplete, onClose }: {
  count: number;
  scope: CatalogScope;
  allowPricing: boolean;
  resolveProducts: (signal: AbortSignal) => Promise<Card[]>;
  onSaved: (card: Card) => void;
  onComplete: () => void;
  onClose: () => void;
}) {
  const ai = useOpenRouter();
  const navigate = useNavigate();
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const [safe, setSafe] = useState(true);
  const [working, setWorking] = useState(false);
  const [missingKey, setMissingKey] = useState(false);
  const [progress, setProgress] = useState<BatchProgress>();
  const [finished, setFinished] = useState<"completed" | "stopped">();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
    };
  }, []);

  async function start() {
    if (controller.current || finished) return;
    const connection = ai.getConnection();
    if (!connection.config.apiKey && !(connection.proxyEnabled && connection.serverConfigured)) {
      setMissingKey(true);
      toast.error(missingKeyMessage);
      return;
    }
    const running = new AbortController();
    controller.current = running;
    setWorking(true);
    setMissingKey(false);
    try {
      const products = await resolveProducts(running.signal);
      const result = await batchEnrichProducts(products, {
        connection, scope, signal: running.signal, overwriteExisting: !safe, allowPricing,
        onProgress: (status) => { if (mounted.current) setProgress(status); },
        onSaved: (card) => { if (mounted.current) onSaved(card); },
      });
      if (!mounted.current) return;
      setFinished(running.signal.aborted ? "stopped" : "completed");
      if (!running.signal.aborted) onComplete();
      if (result.succeeded) toast.success("Збережено карток: " + result.succeeded);
      if (result.failed) toast.error("Не вдалося обробити карток: " + result.failed);
    } catch (error) {
      if (!mounted.current) return;
      if (running.signal.aborted) setFinished("stopped");
      else toast.error(error instanceof Error ? error.message : "Не вдалося запустити обробку вибраних товарів.");
    } finally {
      controller.current = null;
      if (mounted.current) setWorking(false);
    }
  }

  return <Modal title="AI Автозаповнення вибраних товарів" busy={working} onClose={onClose} fullScreenOnMobile>
    <div className="space-y-4">
      <p className="text-sm text-muted">Вибрано товарів: {count}</p>
      <label className="flex items-start gap-2 text-sm font-medium">
        <input type="checkbox" className="mt-1" checked={safe} disabled={working || !!finished} onChange={(event) => setSafe(event.target.checked)} />
        Заповнювати лише порожні поля
      </label>
      {!safe && <p className="text-sm text-muted">Заголовки, описи та характеристики буде оновлено за результатами генерації.</p>}
      {missingKey && <Notice severity="info">
        Для автозаповнення потрібен ключ OpenRouter.
        <button type="button" className="ml-2 underline" onClick={() => { onClose(); navigate("/settings?section=openrouter"); }}>
          Підключити OpenRouter у налаштуваннях →
        </button>
      </Notice>}
      {(working || progress || finished) && <div className="space-y-2" role="status" aria-live="polite">
        <progress className="w-full accent-emerald-600" max={progress?.total || count} value={progress?.processed || 0} aria-label="Хід автозаповнення" />
        <p className="text-sm font-semibold">{finished === "stopped" ? "Обробку зупинено. Готові зміни збережено." :
          "Оброблено " + (progress?.processed || 0) + " з " + count + " товарів"}</p>
        <p className="text-xs text-muted">Успішно: {progress?.succeeded || 0} · З помилками: {progress?.failed || 0}
          {!!progress?.queued && " · Очікують синхронізації: " + progress.queued}</p>
        {!!progress?.active.length && <p className="text-xs text-muted">Обробляємо артикули: {progress.active.join(", ")}</p>}
      </div>}
      {!!progress?.errors.length && <ul className="max-h-40 space-y-1 overflow-auto text-xs text-red-600">
        {progress.errors.map((entry, index) => <li key={index}><strong>{entry.sku}</strong> · {entry.message}</li>)}
      </ul>}
      <div className="flex flex-wrap justify-end gap-2">
        {working ? <button className="btn-secondary" type="button" onClick={() => controller.current?.abort()}>Зупинити обробку</button> :
          <button type="button" className="btn-secondary" onClick={onClose}>{finished ? "Готово" : "Закрити"}</button>}
        {!finished && <button className="btn-primary" type="button" disabled={working || ai.loading} onClick={() => void start()}>
          {working ? <Spinner /> : <Sparkles size={16} />} Почати автозаповнення
        </button>}
      </div>
    </div>
  </Modal>;
}
