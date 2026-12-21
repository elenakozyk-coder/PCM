import { useEffect, useRef, useState, type FormEvent } from "react";
import { CheckCircle2, Loader2, Mail, XCircle } from "lucide-react";
import { Link } from "react-router-dom";
import toast from "react-hot-toast";
import { authRequest, json } from "./api";
import { useHashQueryParam } from "./hashQuery";
import { PCM_STORAGE_KEYS } from "./storageKeys";

export function EmailVerificationPage() {
  const token = useHashQueryParam("token");
  const emailParam = useHashQueryParam("email");
  const [status, setStatus] = useState<"loading" | "success" | "error">(token ? "loading" : "error");
  const [message, setMessage] = useState(token ? "" : "Введіть код із листа або надішліть новий запит.");
  const [email, setEmail] = useState(emailParam || "");
  const [devCode, setDevCode] = useState(() => sessionStorage.getItem(PCM_STORAGE_KEYS.DEV_VERIFICATION_CODE) || "");
  const [code, setCode] = useState("");
  const [action, setAction] = useState<"verify" | "resend" | null>(emailParam && !token ? "verify" : null);
  const [busy, setBusy] = useState(false);
  const verificationStarted = useRef(false);

  useEffect(() => {
    if (!token || verificationStarted.current) return;
    verificationStarted.current = true;
    async function verifyToken() {
      setStatus("loading");
      setBusy(true);
      try {
        await authRequest("/verify-email", {
          ...json("POST", { token, sign_in: false }),
          signal: AbortSignal.timeout(12000),
        });
        sessionStorage.removeItem(PCM_STORAGE_KEYS.DEV_VERIFICATION_CODE);
        setStatus("success");
      } catch {
        setMessage("Запросіть новий лист або введіть код підтвердження з отриманого листа.");
        setStatus("error");
      } finally {
        setBusy(false);
      }
    }
    void verifyToken();
  }, [token]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      if (action === "resend") {
        const result = await authRequest<{ dev_verification_code?: string }>("/resend-verification", json("POST", { email }));
        setDevCode(result.dev_verification_code || "");
        setCode("");
        toast.success(result.dev_verification_code ? "Новий код підтвердження створено" : "Новий лист підтвердження надіслано");
        setAction("verify");
      } else {
        await authRequest("/verify-email", json("POST", { email, code, sign_in: false }));
        sessionStorage.removeItem(PCM_STORAGE_KEYS.DEV_VERIFICATION_CODE);
        setStatus("success");
      }
    } catch (cause) {
      setMessage((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-screen place-items-center p-4">
      <section className="panel w-full max-w-md space-y-4 p-6 text-center sm:p-10" aria-live="polite">
        {status === "loading" ? <>
          <Loader2 size={40} className="mx-auto animate-spin text-brand" />
          <h1 className="text-xl font-semibold">Перевіряємо посилання підтвердження...</h1>
          <p className="text-sm text-muted">Зачекайте кілька секунд, триває активація вашого облікового запису.</p>
        </> : status === "success" ? <>
          <CheckCircle2 size={48} className="mx-auto text-emerald-500" />
          <h1 className="text-xl font-semibold">Електронну пошту успішно підтверджено!</h1>
          <p className="text-sm text-muted">Ваш обліковий запис готовий до роботи. Увійдіть, щоб відкрити робочий простір PCM.</p>
          <Link className="btn-primary w-full justify-center" to="/login">Перейти до входу</Link>
        </> : <>
          {token && <XCircle size={48} className="mx-auto text-red-500" />}
          <h1 className="text-xl font-semibold">{token || !emailParam
            ? "Посилання недійсне або термін його дії вичерпано" : "Підтвердьте електронну пошту"}</h1>
          {message && <p className="text-sm text-muted">{message}</p>}
          {action && <form className="space-y-3 text-left" onSubmit={submit}>
            <label className="field-label">Електронна пошта
              <input className="input w-full" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
            </label>
            {action === "verify" && <>
              {devCode && <p className="rounded-lg bg-emerald-50 p-3 text-center text-sm text-emerald-900">Тестовий код підтвердження <strong>{devCode}</strong></p>}
              <label className="field-label">Код підтвердження
                <input className="input w-full text-center" inputMode="numeric" pattern="[0-9]{6}" maxLength={6}
                  value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))} required />
              </label>
            </>}
            <button className="btn-primary w-full justify-center" disabled={busy}>{action === "verify" ? "Підтвердити пошту" : "Надіслати"}</button>
          </form>}
          <div className="grid gap-2">
            <Link className="btn-primary justify-center" to="/login">Повернутися до входу</Link>
            <button className="btn-secondary justify-center" type="button" disabled={busy} onClick={() => setAction("resend")}>
              <Mail size={16} /> Надіслати лист повторно
            </button>
            {action !== "verify" && <button className="btn-ghost justify-center" type="button" onClick={() => setAction("verify")}>Ввести код із листа</button>}
          </div>
        </>}
      </section>
    </main>
  );
}
