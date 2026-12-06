import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, KeyRound, UserRound } from "lucide-react";
import { json, request } from "./api";
import { Spinner } from "./components";

type BetaStatus = {
  release_name: string;
  max_seats: number;
  occupied_seats: number;
  available_seats: number;
  launched_at: string | null;
};

export function BetaGate({ onUnlock }: { onUnlock: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [requestOpen, setRequestOpen] = useState(false);
  const [status, setStatus] = useState<BetaStatus>({
    release_name: "PCM Early Access",
    max_seats: 7,
    occupied_seats: 0,
    available_seats: 7,
    launched_at: null,
  });

  useEffect(() => {
    let active = true;
    request<BetaStatus>("/beta/status")
      .then((next) => {
        if (active) setStatus(next);
      })
      .catch(() => undefined);
    const invited = new URLSearchParams(window.location.search).get("invite");
    if (invited) {
      const normalized = invited.trim().toUpperCase();
      setCode(normalized);
      setBusy(true);
      setError("");
      request("/beta/verify-code", json("POST", { code: normalized }))
        .then(() => {
          if (!active) return;
          sessionStorage.setItem("pcm_beta_unlocked", "true");
          sessionStorage.setItem("pcm_beta_invite_code", normalized);
          sessionStorage.setItem("pcm_active_invite_code", normalized);
          onUnlock();
        })
        .catch((cause) => {
          if (active) setError((cause as Error).message || "Невірний або неактивний інвайт-код");
        })
        .finally(() => {
          if (active) setBusy(false);
        });
    }
    return () => {
      active = false;
    };
  }, []);

  async function verify(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await request("/beta/verify-code", json("POST", { code: code.trim() }));
      const normalized = code.trim().toUpperCase();
      sessionStorage.setItem("pcm_beta_unlocked", "true");
      sessionStorage.setItem("pcm_beta_invite_code", normalized);
      sessionStorage.setItem("pcm_active_invite_code", normalized);
      onUnlock();
    } catch (cause) {
      setError((cause as Error).message || "Невірний або неактивний інвайт-код");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="relative min-h-screen overflow-hidden bg-slate-950 text-white">
      <video
        className="absolute inset-0 h-full w-full object-cover"
        src="/assets/pcm-beta-bg.mp4"
        autoPlay
        muted
        loop
        playsInline
        aria-hidden="true"
      />
      <div className="absolute inset-0" style={{ background: "rgba(15, 23, 42, 0.78)", backdropFilter: "blur(4px)" }} />
      <section className="relative z-10 mx-auto grid min-h-screen max-w-6xl items-center gap-10 px-6 py-10 lg:grid-cols-2">
        <div className="max-w-xl">
          <div className="mb-6 flex items-center gap-3 text-xl font-bold">
            <span className="grid h-11 w-11 place-items-center rounded-xl bg-cyan-400 text-slate-950">
              PCM
            </span>
            <span>PCM beta</span>
          </div>
          <h1 className="text-3xl font-semibold leading-tight sm:text-4xl">
            Вітаю! Дякую за підтримку мене та мого проєкту PCM.
          </h1>
          <p className="mt-5 text-base leading-7 text-slate-200">
            Зараз платформа знаходиться в закритому бета-тесті (Early Access).
            Якщо у вас є спеціальний код для входу — введіть його нижче.
            Якщо коду ще немає — надішліть запит на доступ. Якщо всі місця зайняті —
            очікуйте наступних хвиль відкриття!
          </p>
          <div className="mt-8 rounded-2xl border border-white/15 bg-white/10 p-5 backdrop-blur-md">
            <p className="text-sm">Менше ручної рутини, більше продажів:</p>
            <p className="mt-1 text-slate-200">
              Єдиний центр керування товарами, цінами та каналами в одному вікні.
            </p>
          </div>
        </div>

        <div className="rounded-3xl border border-white/15 bg-slate-900/75 p-6 shadow-2xl backdrop-blur-md sm:p-8">
          <div className="mb-6 flex items-end justify-between gap-4">
            <div>
              <p className="text-xs uppercase tracking-widest text-cyan-300">{status.release_name}</p>
              <p className="mt-2 text-lg font-semibold">Зайнято: {status.occupied_seats} / {status.max_seats} місць</p>
            </div>
            {status.launched_at && (
              <LiveTimer launchedAt={status.launched_at} />
            )}
          </div>

          {requestOpen ? (
            <AccessRequestForm onClose={() => setRequestOpen(false)} />
          ) : (
            <form onSubmit={verify} className="space-y-4">
              <label className="block text-sm font-medium">
                Спеціальний інвайт-код
                <input
                  value={code}
                  onChange={(event) => {
                    setCode(event.target.value);
                    setError("");
                  }}
                  className="mt-2 w-full rounded-xl border px-4 py-3 text-center text-lg font-bold tracking-widest"
                  style={{ background: "#ffffff", color: "#0f172a", border: "1px solid #cbd5e1" }}
                  placeholder="PCM-EA-XXXX"
                  autoComplete="off"
                  spellCheck={false}
                  required
                />
              </label>
              {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
              <button type="submit" className="btn-primary w-full justify-center py-3" disabled={busy}>
                {busy ? <Spinner /> : <KeyRound size={18} />} Увійти в PCM Early Access
              </button>
              <a href="#/login" className="btn-secondary w-full justify-center py-3">
                <UserRound size={18} /> У мене вже є акаунт — Увійти
              </a>
              <button type="button" className="w-full text-sm text-cyan-300 underline" onClick={() => setRequestOpen(true)}>
                Запросити інвайт-код
              </button>
            </form>
          )}
        </div>
      </section>
    </main>
  );
}

function LiveTimer({ launchedAt }: { launchedAt: string }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - new Date(launchedAt).getTime()) / 1000));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return <div className="text-right text-xs text-slate-300">{days}д {hours}г {minutes}х</div>;
}

function AccessRequestForm({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState({ full_name: "", contact: "", comment: "" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      await request("/beta/request-access", json("POST", { ...form, type: "direct_request" }));
      setMessage("Заявку надіслано власнику");
    } catch (cause) {
      setMessage((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <button type="button" className="text-xs text-cyan-300 underline" onClick={onClose}>← Назад до коду</button>
      <label className="field-label text-white">Ім’я та прізвище
        <input className="input w-full" required value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} />
      </label>
      <label className="field-label text-white">Email або Telegram
        <input className="input w-full" required value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} />
      </label>
      <label className="field-label text-white">Коментар
        <textarea className="input min-h-24 w-full" value={form.comment} onChange={(e) => setForm({ ...form, comment: e.target.value })} />
      </label>
      {message && <p className="text-sm text-cyan-200">{message}</p>}
      <button type="submit" className="btn-primary w-full justify-center" disabled={busy}>
        {busy ? <Spinner /> : <ArrowRight size={17} />} Надіслати заявку
      </button>
    </form>
  );
}
