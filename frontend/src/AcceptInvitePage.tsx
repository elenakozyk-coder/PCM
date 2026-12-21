import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import { json, request, setAccessToken } from "./api";
import { parseAuthSession } from "./authSession";
import { Spinner } from "./components";
import { useHashQueryParam } from "./hashQuery";
import { PasswordField, passwordError } from "./PasswordField";
import { roleLabel } from "./permissions";
import { PCM_STORAGE_KEYS, unlockBeta } from "./storageKeys";

type Preview = { workspace: string; inviter: string; role: keyof typeof roleLabel; email: string };

export function AcceptInvitePage({ onJoined }: { onJoined: () => void }) {
  const token = useHashQueryParam("token");
  const navigate = useNavigate();
  const [preview, setPreview] = useState<Preview>();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(!!token);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!token) return;
    let active = true;
    void request<Preview>("/team-invitations/preview", { ...json("POST", { token }), signal: AbortSignal.timeout(12000) })
      .then((value) => { if (active) setPreview(value); })
      .catch((cause: unknown) => { if (active) setError((cause as Error).message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token]);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !token) return;
    const message = passwordError(password);
    if (message) { setError(message); return; }
    setBusy(true);
    setError("");
    try {
      const result = await request<{ joined_workspace_id: string }>("/team-invitations/join", json("POST", { token, name, password }));
      const session = parseAuthSession(result, true);
      if (!session.workspaces.some((workspace) => workspace.id === result.joined_workspace_id)) {
        throw new Error("Сервер не підтвердив доступ до команди");
      }
      setAccessToken(session.access_token || null);
      unlockBeta();
      localStorage.setItem(PCM_STORAGE_KEYS.ACTIVE_WORKSPACE, result.joined_workspace_id);
      onJoined();
      navigate("/dashboard", { replace: true });
      window.setTimeout(() => toast.success("Ви приєдналися до команди"), 100);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return <main className="grid min-h-screen place-items-center p-4">
    <section className="panel w-full max-w-md space-y-4 p-6">
      <h1 className="text-xl font-semibold">Запрошення до команди PCM</h1>
      {loading && <p className="flex items-center gap-2 text-sm" role="status"><Spinner /> Перевіряємо запрошення…</p>}
      {!token && <p className="error-banner" role="alert">Посилання на запрошення недійсне</p>}
      {preview && <>
        <p className="break-words text-sm"><strong>{preview.inviter}</strong> запрошує вас до простору «{preview.workspace}».</p>
        <p className="break-all text-sm text-muted">{preview.email}</p>
        <p className="inline-flex rounded-full bg-emerald-100 px-3 py-1 text-sm text-emerald-900">{roleLabel[preview.role]}</p>
        <form className="space-y-3" onSubmit={submit}>
          <label className="field-label">Ім’я та прізвище
            <input className="input" value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={120} required />
          </label>
          <PasswordField label="Пароль" value={password} onChange={setPassword} autoComplete="new-password" />
          <p className="text-xs text-muted">Якщо у вас уже є акаунт PCM, введіть свій поточний пароль.</p>
          <button className="btn-primary w-full justify-center" disabled={busy}>{busy && <Spinner />} Приєднатися до команди</button>
        </form>
      </>}
      {error && <p className="error-banner" role="alert">{error}</p>}
      <Link className="block text-sm text-brand underline" to="/login">Повернутися до входу</Link>
    </section>
  </main>;
}
