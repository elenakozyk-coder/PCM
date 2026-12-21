import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { ArrowRight, Boxes, ClipboardCheck, ShieldCheck, Sparkles, TrendingUp } from "lucide-react";
import { ApiError, request } from "./api";
import { Modal, Spinner } from "./components";
import { useAuth } from "./AuthContext";
import { LoginForm as LoginFormV2 } from "./LoginFormV2";
import { RegisterForm as RegisterFormV2 } from "./RegisterFormV2";
import { clearRecord, recordFailedAttempt, recordServerLock } from "./loginSecurity";
import { OAuthSandbox } from "./OAuthSandbox";
import { googleErrorMessage, startOAuth, type GoogleRegistrationContext, type OAuthCapabilities, type OAuthProvider } from "./oauthService";

export function Auth({ allowBetaFeatures = true }: { allowBetaFeatures?: boolean }) {
  const { login, register, guest, acceptSession } = useAuth();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const mode = pathname === "/register" ? "register" : "login";
  const [capabilities, setCapabilities] = useState<OAuthCapabilities>({
    google: false,
    apple: false,
    guest: true,
    oauth_sandbox: false,
    email: false,
    email_verification_required: true,
  });
  const [capabilitiesLoading, setCapabilitiesLoading] = useState(true);
  const [sandbox, setSandbox] = useState<OAuthProvider>();
  const [googleRegistration, setGoogleRegistration] = useState(false);
  const operation = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(() => googleErrorMessage(new URLSearchParams(search).get("google_error")));
  useEffect(() => {
    const controller = new AbortController();
    request<typeof capabilities>("/auth/capabilities")
      .then((data) => {
        if (!controller.signal.aborted) setCapabilities(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setCapabilitiesLoading(false);
      });
    return () => controller.abort();
  }, []);
  function switchMode(next: "login" | "register") {
    if (operation.current) return;
    navigate(`/${next}`);
    setError("");
  }
  async function act(action: () => Promise<void>) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }
  async function signIn(email: string, password: string) {
    await act(async () => {
      try {
        await login(email, password);
        clearRecord(email);
      } catch (cause) {
        if (cause instanceof ApiError) {
          if (cause.status === 401) recordFailedAttempt(email);
          if (cause.status === 429) {
            const until = Date.parse(cause.metadata.locked_until || "");
            recordServerLock(email, Number.isFinite(until) ? until : Date.now() + 5 * 60_000);
          }
        }
        throw cause;
      }
    });
  }

  function oauth(provider: OAuthProvider) {
    if (capabilitiesLoading || operation.current) return;
    setError("");
    if (capabilities[provider]) {
      if (provider === "google" && mode === "register") {
        setGoogleRegistration(true);
      } else {
        void act(() => startOAuth(provider));
      }
    } else if (allowBetaFeatures && capabilities.oauth_sandbox) {
      setSandbox(provider);
    } else {
      setError("Цей спосіб входу ще не налаштовано");
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-story">
        <div className="flex items-center gap-3 text-lg font-bold">
          <span className="logo-mark">
            <Boxes size={22} />
          </span>{" "}
          PCM Enterprise
        </div>
        <div className="my-auto py-4 lg:py-12">
          <h1 className="text-2xl font-semibold leading-tight tracking-tight lg:text-5xl">
            Єдиний центр керування товарами для Rozetka, Prom.ua та Monomarket
          </h1>
          <p className="mt-3 max-w-md text-sm leading-6 text-emerald-50/80 lg:mt-6 lg:text-base">
            Систематизуйте каталог, контролюйте маржу та готуйте картки до продажу без хаосу в таблицях.
          </p>
          <div className="mt-8 hidden space-y-4 lg:block">
            {([
              [TrendingUp, "Контроль маржі та залишків", "Прибуток, націнка та облік SKU в реальному часі."],
              [ClipboardCheck, "Перевірка карток для маркетплейсів", "Автоматична перевірка фото, характеристик і цін."],
              [ShieldCheck, "Командна робота з розмежуванням прав", "Шість ролей від власника до пакувальника й спостерігача."],
            ] as const).map(([Icon, title, description]) => (
              <div key={title} className="flex items-center gap-3">
                <Icon className="shrink-0 text-emerald-300" size={22} />
                <div><h2 className="text-sm font-semibold">{title}</h2><p className="text-xs text-emerald-50/70">{description}</p></div>
              </div>
            ))}
          </div>
        </div>
      </section>
      <section className="flex items-center justify-center px-4 py-6 sm:px-6 lg:py-12">
        <div className="w-full max-w-md">
          <div className="section-kicker">ВАШ РОБОЧИЙ ПРОСТІР</div>
          <h1 className="text-3xl font-semibold tracking-tight mt-3">
            {mode === "register" ? "Створіть свій акаунт" : "З поверненням"}
          </h1>
          <p className="text-sm text-muted mt-3 mb-7">
            {mode === "register"
              ? "Зберігайте товари, налаштування та історію у власному просторі."
              : "Увійдіть до свого акаунту, щоб продовжити роботу."}
          </p>
          <div
            className="flex gap-2 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 mb-6"
            aria-label="Авторизація"
          >
            <button
              type="button"
              className={`flex-1 rounded-lg py-2.5 text-sm font-medium ${mode === "login" ? "bg-white dark:bg-slate-800 shadow-sm text-brand" : "text-muted"}`}
              disabled={busy}
              aria-pressed={mode === "login"}
              onClick={() => switchMode("login")}
            >
              Вхід
            </button>
            <button
              type="button"
              className={`flex-1 rounded-lg py-2.5 text-sm font-medium ${mode === "register" ? "bg-white dark:bg-slate-800 shadow-sm text-brand" : "text-muted"}`}
              disabled={busy}
              aria-pressed={mode === "register"}
              onClick={() => switchMode("register")}
            >
              Реєстрація
            </button>
          </div>
          {mode === "register" ? (
            <RegisterFormV2
              busy={busy}
              oauthBusy={capabilitiesLoading}
              onError={setError}
              onOAuth={oauth}
              emailVerificationRequired={capabilities.email_verification_required}
              onSubmit={(input) => act(() => register(input))}
            />
          ) : (
            <LoginFormV2
              busy={busy}
              oauthBusy={capabilitiesLoading}
              onError={setError}
              onOAuth={oauth}
              onSubmit={signIn}
            />
          )}
          {!capabilitiesLoading && !capabilities.google && (
            <p className="text-xs text-muted mt-3">
              {allowBetaFeatures && capabilities.oauth_sandbox
                ? "Google доступний у тестовому режимі. Справжній вхід очікує підключення."
                : "Підключення Google поки недоступне."}
            </p>
          )}
          {error && !googleRegistration && (
            <p className="error-banner mt-4" role="alert">
              {error}
            </p>
          )}
          {allowBetaFeatures && capabilities.guest && (
            <div className="mt-6 border-t border-slate-200 dark:border-slate-800 pt-5">
              <button
                type="button"
                className="text-sm text-muted hover:text-brand flex gap-2 items-center"
                disabled={busy}
                onClick={() => act(guest)}
              >
                {busy ? <Spinner /> : <Sparkles size={15} />} Пробний вхід{" "}
                <ArrowRight size={14} />
              </button>
              <p className="text-xs text-muted mt-2">
                Окремий демопростір · 2 години · до 25 SKU
              </p>
            </div>
          )}
          <p className="text-xs text-muted leading-6 mt-6">
            Новий акаунт починає роботу з бібліотеки знань. Ви самі
            підтверджуєте AI-дані перед експортом.
          </p>
        </div>
      </section>
      {googleRegistration && <GoogleRegistration
        busy={busy}
        error={error}
        onClose={() => { setGoogleRegistration(false); setError(""); }}
        onContinue={(context) => act(() => startOAuth("google", context))}
      />}
      {sandbox && <OAuthSandbox provider={sandbox} onClose={() => setSandbox(undefined)} onSession={(session) => {
        acceptSession(session);
        setSandbox(undefined);
        navigate("/dashboard");
      }} />}
    </main>
  );
}

function GoogleRegistration({ busy, error, onClose, onContinue }: {
  busy: boolean;
  error: string;
  onClose: () => void;
  onContinue: (context: GoogleRegistrationContext) => Promise<void>;
}) {
  const [accountType, setAccountType] = useState<GoogleRegistrationContext["account_type"]>("FOP");
  const [workspaceName, setWorkspaceName] = useState("Мій робочий простір");
  const [consent, setConsent] = useState(false);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!consent || workspaceName.trim().length < 2) return;
    void onContinue({ account_type: accountType, workspace_name: workspaceName.trim(), accepted_terms: true });
  }
  return <Modal title="Реєстрація через Google" busy={busy} onClose={onClose}>
    <form className="space-y-4" onSubmit={submit}>
      <p className="text-sm text-muted">Виберіть тип акаунту й назву простору. Ім’я та електронну пошту отримаємо з вашого Google-акаунту.</p>
      <fieldset disabled={busy} className="space-y-4">
        <label className="field-label">Тип акаунту
          <select className="input" value={accountType} onChange={(event) => setAccountType(event.target.value as GoogleRegistrationContext["account_type"])}>
            <option value="FOP">ФОП</option>
            <option value="Company">Компанія</option>
          </select>
        </label>
        <label className="field-label">Назва простору
          <input className="input" value={workspaceName} minLength={2} maxLength={100} required onChange={(event) => setWorkspaceName(event.target.value)} />
        </label>
        <label className="flex items-start gap-3 text-xs text-muted">
          <input type="checkbox" checked={consent} required onChange={(event) => setConsent(event.target.checked)} className="mt-0.5" />
          Я погоджуюся з правилами використання та обробкою даних
        </label>
        {error && <p className="error-banner" role="alert">{error}</p>}
        <button type="submit" className="btn-primary w-full justify-center" disabled={!consent || workspaceName.trim().length < 2}>
          {busy && <Spinner />} Продовжити з Google
        </button>
      </fieldset>
    </form>
  </Modal>;
}
