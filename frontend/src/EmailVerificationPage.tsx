import { useEffect, useState, type FormEvent } from "react";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { request, json } from "./api";

export function EmailVerificationPage() {
  const [status, setStatus] = useState<"loading" | "success" | "error">("loading");
  const [message, setMessage] = useState("");
  const [code, setCode] = useState("");
  const [email, setEmail] = useState("");
  const [manual, setManual] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const searchParams = new URLSearchParams(
      window.location.search || window.location.hash.split("?")[1] || "",
    );
    const token = searchParams.get("token");
    const emailParam = searchParams.get("email");
    const devCode = sessionStorage.getItem("pcm_dev_verification_code") || "";
    if (emailParam) setEmail(emailParam);
    if (devCode) setCode(devCode);

    async function verify() {
      if (!token) {
        setStatus("error");
        setMessage(devCode ? "Введіть код підтвердження з шести цифр" : "Токен відсутній у посиланні");
        setManual(true);
        return;
      }
      try {
        await request("/auth/verify-email", json("POST", { token }));
        setStatus("success");
        setMessage("Email успішно підтверджено! Тепер ви можете увійти.");
      } catch (error) {
        setStatus("error");
        setMessage((error as Error).message || "Не вдалося підтвердити email. Спробуйте ще раз або запросіть новий код.");
      }
    }
    verify();
  }, []);

  async function verifyCode(event: FormEvent) {
    event.preventDefault();
    if (!/^\d{6}$/.test(code)) {
      setMessage("Код має містити 6 цифр");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      await request("/auth/verify-email", json("POST", { email, code }));
      sessionStorage.removeItem("pcm_dev_verification_code");
      setStatus("success");
      setMessage("Email успішно підтверджено! Тепер ви можете увійти.");
    } catch (error) {
      setStatus("error");
      setMessage((error as Error).message || "Код недійсний або протермінований");
    } finally {
      setBusy(false);
    }
  }

  if (status === "loading") {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="panel p-10 text-center space-y-4 max-w-md">
          <Loader2 size={40} className="mx-auto text-brand animate-spin" />
          <h1 className="text-xl font-semibold">Перевіряємо ваш email…</h1>
          <p className="text-sm text-muted">Будь ласка, зачекайте кілька секунд</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-[60vh] items-center justify-center">
      <div className="panel p-10 text-center space-y-4 max-w-md">
        {status === "success" ? (
          <>
            <CheckCircle2 size={48} className="mx-auto text-emerald-500" />
            <h1 className="text-xl font-semibold">Email підтверджено!</h1>
            <p className="text-sm text-muted">{message}</p>
            <a href="#/login" className="btn-primary w-full justify-center inline-flex mt-2">
              Увійти
            </a>
          </>
        ) : (
          <>
            <XCircle size={48} className="mx-auto text-red-500" />
            <h1 className="text-xl font-semibold">Помилка підтвердження</h1>
            <p className="text-sm text-muted">{message}</p>
            {manual && (
              <form onSubmit={verifyCode} className="mt-4 space-y-3 text-left">
                {sessionStorage.getItem("pcm_dev_verification_code") && (
                  <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 dark:border-emerald-800 dark:bg-emerald-950/30">
                    <p className="text-xs text-muted">Fallback-код підтвердження email</p>
                    <p className="mt-1 text-2xl font-bold tracking-[0.35em] text-emerald-700 dark:text-emerald-300">
                      {sessionStorage.getItem("pcm_dev_verification_code")}
                    </p>
                    <button
                      type="button"
                      className="btn-primary mt-3 w-full justify-center"
                      onClick={() => {
                        const fallbackCode = sessionStorage.getItem("pcm_dev_verification_code") || "";
                        setCode(fallbackCode);
                        if (fallbackCode) {
                          void (async () => {
                            setBusy(true);
                            try {
                              await request("/auth/verify-email", json("POST", { email, code: fallbackCode }));
                              sessionStorage.removeItem("pcm_dev_verification_code");
                              setStatus("success");
                              setMessage("Email успішно підтверджено!");
                            } catch (error) {
                              setStatus("error");
                              setMessage((error as Error).message || "Код недійсний або протермінований");
                            } finally {
                              setBusy(false);
                            }
                          })();
                        }
                      }}
                      disabled={busy}
                    >
                      Підставити код і підтвердити
                    </button>
                  </div>
                )}
                <label className="field-label">
                  Email
                  <input className="input w-full" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
                </label>
                <label className="field-label">
                  Код підтвердження
                  <input
                    className="input w-full text-center text-lg tracking-widest"
                    inputMode="numeric"
                    maxLength={6}
                    value={code}
                    onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                    required
                  />
                </label>
                <button type="submit" className="btn-primary w-full justify-center" disabled={busy}>
                  Підтвердити email
                </button>
              </form>
            )}
            <div className="flex gap-2 mt-4">
              <a href="#/register" className="btn-secondary w-full justify-center inline-flex">
                Зареєструватися знову
              </a>
              <a href="#/login" className="btn-primary w-full justify-center inline-flex">
                Спробувати ввійти
              </a>
            </div>
          </>
        )}
      </div>
    </div>
  );
}