import { useEffect, useRef, useState } from "react";
import { Apple, ArrowRight, Boxes, Check, ShieldCheck, Sparkles } from "lucide-react";
import { json, request } from "./api";
import { Spinner } from "./components";
import { useAuth } from "./AuthContext";
import { LoginForm as LoginFormV2 } from "./LoginFormV2";
import { RegisterForm as RegisterFormV2 } from "./RegisterFormV2";

export function Auth() {
  const { login, register, guest } = useAuth();
  const [mode, setMode] = useState(
    location.pathname === "/register" ? "register" : "login",
  );
  const [capabilities, setCapabilities] = useState({
    google: false,
    apple: false,
    guest: true,
  });
  const operation = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    request<typeof capabilities>("/auth/capabilities")
      .then((data) => {
        if (!controller.signal.aborted) setCapabilities(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const changed = () => {
      setMode(location.pathname === "/register" ? "register" : "login");
      setError("");
    };
    window.addEventListener("popstate", changed);
    return () => window.removeEventListener("popstate", changed);
  }, []);
  function switchMode(next: "login" | "register") {
    if (operation.current) return;
    history.pushState(null, "", "/" + next);
    setMode(next);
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
  function startOAuth(provider: "google" | "apple") {
    return act(async () => {
      const { url } = await request<{ url: string }>(
        `/auth/${provider}/start`,
        json("POST", {
          workspace_name: "Мій робочий простір",
          account_type: "FOP",
        }),
      );
      location.assign(url);
    });
  }
  const unavailableProviders = [
    capabilities.google ? null : "Google",
    capabilities.apple ? null : "Apple",
  ].filter(Boolean).join(" і ");

  return (
    <main className="auth-page">
      <section className="auth-story">
        <div className="flex items-center gap-3 text-lg font-bold">
          <span className="logo-mark">
            <Boxes size={22} />
          </span>{" "}
          PCM Enterprise
          <span className="text-xs font-normal opacity-60 ml-2">WORKSPACE</span>
        </div>
        <div className="my-auto py-16">
          <div className="inline-flex gap-2 items-center rounded-full border border-white/20 bg-white/5 px-3 py-1.5 text-xs">
            <span className="w-1.5 h-1.5 bg-emerald-300 rounded-full" /> Від
            фото до маркетплейсу
          </div>
          <h1 className="text-5xl xl:text-6xl font-semibold leading-[1.12] tracking-tight mt-8">
            Менше рутини.
            <br />
            <span className="text-emerald-300">Більше продажів.</span>
          </h1>
          <p className="mt-6 text-emerald-50/65 leading-8 max-w-md">
            Один простір для товарів, AI-контенту та синхронізації. Зосередьтеся
            на асортименті — каталог під контролем.
          </p>
          <div className="auth-preview mt-12">
            <div className="flex justify-between border-b border-white/10 pb-4 text-xs text-white/50">
              <span>ВАШ КАТАЛОГ</span>
              <span className="flex gap-1 items-center text-emerald-300">
                <ShieldCheck size={13} /> Ізольовані простори
              </span>
            </div>
            {[
              ["Картка товару", "Перевірено"],
              ["Описи й атрибути", "Підготовлено AI"],
              ["Excel · Sheets · Prom", "Готово до експорту"],
            ].map(([a, b], i) => (
              <div
                key={a}
                className="flex items-center gap-3 py-4 border-b last:border-0 border-white/5"
              >
                <span className="rounded-lg bg-white/10 w-10 h-10 grid place-items-center text-emerald-200">
                  {i === 1 ? <Sparkles size={17} /> : <Check size={17} />}
                </span>
                <span className="text-sm">{a}</span>
                <span className="ml-auto text-[11px] text-emerald-200/80">
                  {b}
                </span>
              </div>
            ))}
          </div>
        </div>
        <p className="text-xs text-emerald-50/40">
          PCM Enterprise · Розумний каталог починається тут
        </p>
      </section>
      <section className="flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-md">
          <div className="section-kicker">ВАШ РОБОЧИЙ ПРОСТІР</div>
          <h1 className="text-3xl font-semibold tracking-tight mt-3">
            {mode === "register" ? "Створіть свій акаунт" : "З поверненням"}
          </h1>
          <p className="text-sm text-muted mt-3 mb-7">
            {mode === "register"
              ? "Зберігайте товари, налаштування та історію у власному просторі."
              : "Увійдіть за email і паролем, щоб продовжити роботу."}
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
              onError={setError}
              onSubmit={(input) => act(() => register(input))}
            />
          ) : (
            <LoginFormV2
              busy={busy}
              onError={setError}
              onSubmit={(email, password) => act(() => login(email, password))}
            />
          )}
          {error && (
            <p className="error-banner mt-4" role="alert">
              {error}
            </p>
          )}
          {capabilities.guest && (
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
    </main>
  );
}
