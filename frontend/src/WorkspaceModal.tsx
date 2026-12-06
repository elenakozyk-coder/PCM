import { useRef, useState, type FormEvent } from "react";
import { ArrowRight, Plus, RefreshCw } from "lucide-react";
import toast from "react-hot-toast";
import { ApiError, json, request } from "./api";
import { Modal, Spinner } from "./components";

export function WorkspaceModal({
  guest,
  onClose,
  onCreated,
  onRefresh,
}: {
  guest: boolean;
  onClose: () => void;
  onCreated: (id: string) => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [account, setAccount] = useState("FOP");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  const uncertainResult = useRef(false);
  const createdId = useRef<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (locked.current || guest || uncertainResult.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      if (!createdId.current) {
        try {
          const result = await request<{ id: string }>(
            "/workspaces",
            json("POST", { workspace_name: name, account_type: account }),
          );
          if (
            typeof result?.id !== "string" ||
            !/^[a-zA-Z0-9_-]{1,100}$/.test(result.id)
          )
            throw new Error("Сервер не повернув ідентифікатор простору");
          createdId.current = result.id;
          setCreated(true);
        } catch (cause) {
          const unknown =
            !(cause instanceof ApiError) ||
            cause.status === 0 ||
            cause.status >= 500;
          uncertainResult.current = unknown;
          setUncertain(unknown);
          setError(
            unknown
              ? "Не отримано підтвердження створення. Простір міг уже з’явитися: оновіть список просторів перед новою спробою."
              : (cause as Error).message,
          );
          return;
        }
      }
      // A successful POST is never repeated when refreshing the session fails.
      try {
        await onCreated(createdId.current);
        toast.success("Робочий простір створено");
      } catch {
        setError(
          "Простір уже створено, але не вдалося його відкрити. Повторіть відкриття — новий простір не створюватиметься.",
        );
      }
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function refresh() {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    try {
      await onRefresh();
      toast.success(
        "Список просторів оновлено. Перевірте перемикач робочого простору",
      );
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  return (
    <Modal title="Новий робочий простір" onClose={onClose} busy={busy}>
      <form onSubmit={submit} className="space-y-4" aria-busy={busy}>
        <p className="text-sm text-muted leading-6">
          Власний каталог, тариф і підключення для окремого бізнесу або команди.
        </p>
        <fieldset
          className="space-y-4"
          disabled={busy || guest || created || uncertain}
          aria-label="Дані нового простору"
        >
          <label className="field-label">
            Назва
            <input
              className="input"
              required
              minLength={2}
              maxLength={100}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setError("");
              }}
            />
          </label>
          <label className="field-label">
            Тип акаунту
            <select
              className="input"
              value={account}
              onChange={(event) => {
                setAccount(event.target.value);
                setError("");
              }}
            >
              <option value="FOP">ФОП</option>
              <option value="Company">Компанія</option>
            </select>
          </label>
        </fieldset>
        {guest && (
          <p className="error-banner">
            Нові простори доступні після реєстрації.
          </p>
        )}
        {created && (
          <p className="text-sm text-brand" role="status">
            Простір «{name}» створено.
          </p>
        )}
        {error && (
          <p className="error-banner" role="alert">
            {error}
          </p>
        )}
        {uncertain ? (
          <button
            type="button"
            className="btn-primary"
            disabled={busy}
            onClick={() => {
              void refresh();
            }}
          >
            {busy ? <Spinner /> : <RefreshCw size={16} />} Оновити список
            просторів
          </button>
        ) : (
          <button className="btn-primary" disabled={busy || guest}>
            {busy ? (
              <Spinner />
            ) : created ? (
              <ArrowRight size={16} />
            ) : (
              <Plus size={16} />
            )}
            {created ? "Відкрити створений простір" : "Створити простір"}
          </button>
        )}
      </form>
    </Modal>
  );
}
