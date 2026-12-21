import { useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { request } from "./api";
import googleLogo from "./assets/google-g.png?inline";
import { Spinner } from "./components";
import { PasswordField, passwordError } from "./PasswordField";
import { googleErrorMessage, linkGoogle, type OAuthCapabilities } from "./oauthService";
import type { User } from "./types";

export function GoogleAccountSettings({ user }: { user: User }) {
  const [params, setParams] = useSearchParams();
  const [configured, setConfigured] = useState<boolean>();
  const [password, setPassword] = useState("");
  const [error, setError] = useState(() => googleErrorMessage(params.get("google_error")));
  const [busy, setBusy] = useState(false);
  const operation = useRef(false);
  const linked = user.provider === "google";

  useEffect(() => {
    if (user.is_guest || linked) return;
    const controller = new AbortController();
    request<OAuthCapabilities>("/auth/capabilities", { signal: controller.signal })
      .then((capabilities) => setConfigured(capabilities.google))
      .catch((cause) => {
        if (!controller.signal.aborted) setError((cause as Error).message);
      });
    return () => controller.abort();
  }, [linked, user.is_guest]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (operation.current) return;
    if (user.has_local_credentials) {
      const validation = passwordError(password);
      if (validation) return setError(validation);
    }
    operation.current = true;
    setBusy(true);
    setError("");
    const nextParams = new URLSearchParams(params);
    nextParams.delete("google_error");
    nextParams.delete("google_status");
    setParams(nextParams, { replace: true });
    try {
      await linkGoogle(user.has_local_credentials ? password : undefined);
    } catch (cause) {
      setError((cause as Error).message);
    } finally {
      setPassword("");
      setBusy(false);
      operation.current = false;
    }
  }

  if (user.is_guest) return null;
  return <section className="panel p-5 mt-5" aria-label="Вхід через Google">
    <h2 className="font-semibold flex items-center gap-2">
      <img src={googleLogo} alt="" className="h-[18px] w-auto" /> Вхід через Google
    </h2>
    {linked ? (
      <p className="text-sm text-emerald-600 dark:text-emerald-400 mt-3" role="status">Google підключено до вашого акаунту PCM.</p>
    ) : configured ? (
      <form className="max-w-md space-y-3 mt-3" onSubmit={submit}>
        <p className="text-sm text-muted">Підключіть Google з електронною поштою {user.email}, щоб надалі входити до цього робочого простору.</p>
        <fieldset disabled={busy} className="space-y-3">
          {user.has_local_credentials && <PasswordField label="Поточний пароль PCM" value={password} onChange={setPassword} autoComplete="current-password" />}
          <button type="submit" className="btn-secondary google-oauth-button justify-center">
            {busy ? <Spinner /> : <img src={googleLogo} alt="" className="h-[18px] w-auto" />} Підключити Google
          </button>
        </fieldset>
      </form>
    ) : configured === false ? (
      <p className="text-sm text-muted mt-3">Підключення Google поки недоступне.</p>
    ) : !error && <p className="text-sm text-muted mt-3">Перевіряємо підключення Google…</p>}
    {error && <p className="error-banner mt-3" role="alert">{error}</p>}
  </section>;
}
