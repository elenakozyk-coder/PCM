import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Globe, PlugZap, RefreshCw } from "lucide-react";
import toast from "react-hot-toast";
import { can } from "./permissions";
import { restrictedAction, usePermissions } from "./usePermissions";
import {
  connectorStatus, loadSandboxConnections, loadSyncLogs, MARKETPLACE_LABELS, SANDBOX_TOKENS,
  saveConnector, setSandboxConnection, syncMarketplace, type ConnectorStatus, type SyncLogEntry,
} from "./marketplaceSyncService";
import { MARKETPLACE_IDS, type MarketplaceId, type User, type Workspace } from "./types";

export function IntegrationHub({ workspace, user, settings = false }: {
  workspace: Workspace; user: User; settings?: boolean;
}) {
  const permissions = usePermissions(workspace);
  const canSaveKey = !user.is_guest && can(workspace, "integrations:manage");
  const [status, setStatus] = useState<ConnectorStatus>();
  const [error, setError] = useState("");
  const [sandbox, setSandbox] = useState(() => loadSandboxConnections(workspace.id));
  const [logs, setLogs] = useState(() => loadSyncLogs(workspace.id));
  const [keyAction, setKeyAction] = useState("");
  const [run, setRun] = useState<{ channel: MarketplaceId; progress: number }>();
  const activeJob = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void connectorStatus(workspace.id, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setStatus(data); })
      .catch((cause: unknown) => { if (!controller.signal.aborted) setError((cause as Error).message); });
    return () => controller.abort();
  }, [workspace.id]);

  async function save(connector: MarketplaceId, text: string) {
    setKeyAction(connector);
    setError("");
    try {
      if ((MARKETPLACE_IDS as readonly string[]).includes(connector) && /^SANDBOX-/i.test(text.trim())) {
        const channel = connector as MarketplaceId;
        if (text.trim() !== SANDBOX_TOKENS[channel]) throw new Error("Тестовий ключ належить іншому маркетплейсу");
        setSandbox(setSandboxConnection(workspace.id, channel, true));
        toast.success("Тестовий кабінет підключено");
        return true;
      }
      await saveConnector(workspace.id, connector, text.trim());
      setStatus(await connectorStatus(workspace.id));
      toast.success("Ключ збережено на сервері");
      return true;
    } catch (cause) {
      setError((cause as Error).message);
      return false;
    } finally {
      setKeyAction("");
    }
  }

  function toggleSandbox(channel: MarketplaceId) {
    try {
      setSandbox(setSandboxConnection(workspace.id, channel, !sandbox.includes(channel)));
    } catch {
      setError("Браузер не зміг зберегти налаштування тестового кабінету");
    }
  }

  async function sync(channel: MarketplaceId, mode: SyncLogEntry["mode"]) {
    if (activeJob.current || !permissions.canSyncMarketplaces) return;
    activeJob.current = true;
    setRun({ channel, progress: 0 });
    setError("");
    try {
      const entry = await syncMarketplace(workspace.id, channel, mode, (progress) => setRun({ channel, progress }));
      setLogs(loadSyncLogs(workspace.id));
      toast.success(entry.totalChecked ? "Перевірку завершено. Результат у журналі." : "У каталозі немає активних товарів");
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      activeJob.current = false;
      setRun(undefined);
    }
  }

  return <section className="panel mt-6 space-y-4 p-4 sm:p-5" aria-label={settings ? "Інтеграції та API" : "Маркетплейси"}>
    <h2 className="flex items-center gap-2 font-semibold"><PlugZap className="text-brand" size={18} /> {settings ? "Інтеграції та API" : "Маркетплейси"}</h2>
    {error && <p className="error-banner" role="alert">{error}</p>}
    {settings && <div className="grid gap-3 xl:grid-cols-2">
      <section className="panel p-4">
        <h3 className="text-sm font-semibold">Вхід через Google та Apple</h3>
        <p className="mt-2 text-xs text-muted">{status ? `Google: ${status.oauth.google ? "робочий API" : status.oauth.sandbox ? "тестовий режим" : "не налаштовано"} · Apple: ${status.oauth.apple ? "робочий API" : status.oauth.sandbox ? "тестовий режим" : "не налаштовано"}` : "Перевіряємо підключення…"}</p>
        <p className="mt-2 text-xs text-muted">Клієнтські ідентифікатори та ключі задаються в налаштуваннях сервера.</p>
      </section>
      <section className="panel p-4">
        <h3 className="text-sm font-semibold">Поштовий шлюз SMTP</h3>
        <p className="mt-2 text-xs text-muted">{status ? status.smtp ? "Робочий поштовий шлюз налаштовано" : "Доступна тестова скринька для цього браузера" : "Перевіряємо підключення…"}</p>
      </section>
    </div>}
    <div className="grid gap-3 xl:grid-cols-3">
      {MARKETPLACE_IDS.map((channel) => (
        <MarketplaceConnector key={channel} channel={channel} sandbox={sandbox.includes(channel)}
          status={status?.marketplaces[channel]} canSaveKey={canSaveKey} canSync={permissions.canSyncMarketplaces}
          working={!!run || !!keyAction} progress={run?.channel === channel ? run.progress : undefined}
          onSave={(value) => save(channel, value)} onSandbox={() => toggleSandbox(channel)}
          onSync={() => void sync(channel, sandbox.includes(channel) ? "sandbox" : "live_api")} />
      ))}
    </div>
    {settings ? <Link to="/marketplaces" className="btn-secondary">Відкрити маркетплейси та журнал</Link> :
      <section aria-label="Журнал синхронізацій" className="space-y-2">
        <h3 className="text-sm font-semibold">Журнал синхронізацій</h3>
        {!logs.length && <p className="text-sm text-muted">Записів ще немає.</p>}
        {logs.slice(0, 15).map((entry) => <details className="panel p-3 text-sm" key={entry.id}>
          <summary className="cursor-pointer">
            {MARKETPLACE_LABELS[entry.marketplace]} · {entry.mode === "sandbox" ? "Тестовий режим" : "Робочий API"} · {new Date(entry.timestamp).toLocaleString("uk-UA")}
            <span className="ml-2 text-xs text-muted">Перевірено {entry.totalChecked} · Успішно {entry.syncedCount} · Помилки {entry.failedCount}</span>
          </summary>
          <ul className="space-y-2 pt-2 text-xs">
            {entry.warnings.map((warning) => <li key={warning.sku}><strong>{warning.sku} · {warning.title}</strong><p>{warning.reasons.join(". ")}</p></li>)}
          </ul>
        </details>)}
      </section>}
  </section>;
}

function MarketplaceConnector({ channel, sandbox, status, canSaveKey, canSync, working, progress, onSave, onSandbox, onSync }: {
  channel: MarketplaceId; sandbox: boolean; status?: ConnectorStatus["marketplaces"][MarketplaceId];
  canSaveKey: boolean; canSync: boolean; working: boolean; progress?: number;
  onSave: (value: string) => Promise<boolean>; onSandbox: () => void; onSync: () => void;
}) {
  const [key, setKey] = useState("");
  function submit(event: FormEvent) {
    event.preventDefault();
    void onSave(key).then((saved) => { if (saved) setKey(""); });
  }
  return <section className="panel min-w-0 space-y-3 p-4" aria-label={MARKETPLACE_LABELS[channel]}>
    <h3 className="flex items-center gap-2 text-sm font-semibold"><Globe size={16} /> {MARKETPLACE_LABELS[channel]}</h3>
    <p className="text-xs font-medium text-brand">{sandbox ? "Тестовий режим підключено" :
      status?.live ? "Робочий API налаштовано" : status?.configured ? "Ключ збережено · потрібен серверний шлюз" : "Канал не підключено"}</p>
    {canSaveKey && <form className="space-y-2" onSubmit={submit}>
      <label className="field-label">Токен API {MARKETPLACE_LABELS[channel]}
        <input className="input" autoComplete="off" type="password" maxLength={4096}
          value={key} onChange={(event) => setKey(event.target.value)} required />
      </label>
      <button className="btn-secondary text-xs" disabled={working}>Зберегти токен</button>
    </form>}
    <div className="flex flex-wrap gap-2">
      {canSync && <button type="button" className="btn-secondary text-xs" disabled={working} onClick={onSandbox}>
        {sandbox ? "Від’єднати тестовий кабінет" : "Підключити Sandbox-кабінет"}
      </button>}
      <button type="button" className="btn-primary text-xs" disabled={!canSync || working || (!sandbox && !status?.live)}
        title={!canSync ? restrictedAction : undefined} onClick={onSync}>
        <RefreshCw size={14} /> Синхронізувати зараз
      </button>
    </div>
    {progress !== undefined && <progress className="w-full accent-emerald-600" aria-label="Хід синхронізації" value={progress} max={100} />}
  </section>;
}
