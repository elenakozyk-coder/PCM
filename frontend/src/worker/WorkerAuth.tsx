import { useState, type FormEvent } from "react";
import { LogIn, Loader2, Package, ShieldCheck } from "lucide-react";
import { useNavigate } from "react-router-dom";

interface WorkerAuthProps {
  onLogin: (email: string, password: string) => Promise<void>;
}

export function WorkerAuth({ onLogin }: WorkerAuthProps) {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      await onLogin(email.trim(), password);
      navigate("/dashboard");
    } catch (err) {
      setError((err as Error).message || "Невірний email або пароль");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-900 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="panel bg-slate-800/90 border-slate-700 p-8 rounded-2xl">
          <div className="text-center mb-8">
            <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-cyan-500/20 mb-4">
              <Package size={32} className="text-cyan-400" />
            </div>
            <h1 className="text-2xl font-bold text-white">Портал пакера</h1>
            <p className="text-slate-400 mt-2">Увійдіть, щоб почати роботу</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {error && (
              <div className="p-3 rounded-lg bg-red-500/20 border border-red-500/30 text-red-300 text-sm flex items-center gap-2">
                <ShieldCheck size={16} />
                {error}
              </div>
            )}

            <label className="block space-y-1.5">
              <span className="text-sm text-slate-300">Email</span>
              <input
                type="email"
                className="input w-full bg-slate-700 border-slate-600 text-white placeholder-slate-500"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="worker@company.com"
                required
                autoComplete="username"
                disabled={busy}
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-sm text-slate-300">Пароль</span>
              <input
                type="password"
                className="input w-full bg-slate-700 border-slate-600 text-white placeholder-slate-500"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                required
                autoComplete="current-password"
                disabled={busy}
              />
            </label>

            <button type="submit" className="btn-primary w-full justify-center py-3" disabled={busy}>
              {busy ? <Loader2 size={18} className="animate-spin" /> : <LogIn size={18} className="mr-2" />}
              Увійти
            </button>
          </form>

          <div className="mt-6 pt-6 border-t border-slate-700">
            <p className="text-sm text-slate-500 text-center">
              Доступний для ролей Packer і Viewer з активованим порталом.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
