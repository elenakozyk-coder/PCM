import { useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";
import { useOpenRouter } from "./OpenRouterContext";
import { AIError, missingKeyMessage } from "./openRouterService";
import type { OpenRouterConnection } from "./types/openrouter";

export function useProductAutofill(disabled: boolean) {
  const ai = useOpenRouter();
  const controller = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [model, setModel] = useState("");
  const [missingKey, setMissingKey] = useState(false);

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => { if (ai.ready) setMissingKey(false); }, [ai.ready]);

  async function run(task: (options: {
    connection: OpenRouterConnection; signal: AbortSignal; onModel: (model: string) => void;
  }) => Promise<{ modelUsed: string }>) {
    if (controller.current || disabled) return;
    const connection = ai.getConnection();
    if (!connection.config.apiKey && (!connection.serverConfigured || !connection.proxyEnabled)) {
      setMissingKey(true);
      toast.error(missingKeyMessage);
      return;
    }
    const active = new AbortController();
    controller.current = active;
    setBusy(true);
    setMissingKey(false);
    setModel(connection.config.selectedModel);
    try {
      const result = await task({ connection, signal: active.signal, onModel: setModel });
      if (!active.signal.aborted) setModel(result.modelUsed);
    } catch (cause) {
      if (active.signal.aborted) return;
      if (cause instanceof AIError && cause.code === "MISSING_API_KEY") setMissingKey(true);
      toast.error(cause instanceof Error ? cause.message : "Не вдалося виконати запит OpenRouter.");
    } finally {
      controller.current = null;
      if (!active.signal.aborted || active.signal.reason === "user") setBusy(false);
    }
  }

  return { run, busy, model, missingKey, config: ai.connection.config, ready: ai.ready, loading: ai.loading, getConnection: ai.getConnection,
    cancel: () => controller.current?.abort("user") };
}
