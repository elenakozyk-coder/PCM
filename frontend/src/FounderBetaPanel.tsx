import { useEffect, useState } from "react";
import { ShieldCheck } from "lucide-react";
import toast from "react-hot-toast";
import { json, request } from "./api";
import { Spinner } from "./components";
import type { User } from "./types";

type BetaRequest = {
  id: string;
  full_name: string;
  contact: string;
  comment: string;
  status: string;
};

type BetaInvite = {
  code: string;
  note: string;
  status: string;
  used_by_email: string | null;
};

export function FounderBetaPanel({ user }: { user: User }) {
  const [busy, setBusy] = useState(false);
  const [requests, setRequests] = useState<BetaRequest[]>([]);
  const [invites, setInvites] = useState<BetaInvite[]>([]);
  const [availableSeats, setAvailableSeats] = useState(7);

  useEffect(() => {
    request<{ items: BetaRequest[]; invites: BetaInvite[]; available_seats: number }>("/beta/admin/dashboard")
      .then((result) => {
        setRequests(result.items || []);
        setInvites(result.invites || []);
        setAvailableSeats(result.available_seats || 0);
      })
      .catch(() => {
        setRequests([]);
        setInvites([]);
      });
  }, []);

  async function generate() {
    setBusy(true);
    try {
      const note = window.prompt("Примітка для нового інвайт-коду", "")?.trim() || "";
      const result = await request<{ code: string }>("/beta/invites/generate", json("POST", { note }));
      await navigator.clipboard.writeText(result.code).catch(() => undefined);
      toast.success(`Інвайт-код: ${result.code}`);
      setInvites((current) => [{ code: result.code, note, status: "active", used_by_email: null }, ...current]);
      setAvailableSeats((current) => Math.max(0, current - 1));
    } catch (cause) {
      toast.error((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function approve(id: string) {
    setBusy(true);
    try {
      await request(`/beta/admin/requests/${id}/approve`, json("POST"));
      setRequests((items) => items.filter((item) => item.id !== id));
      toast.success("Заявку схвалено");
    } catch (cause) {
      toast.error((cause as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel p-5 mt-6">
      <h2 className="flex items-center gap-2 font-semibold">
        <ShieldCheck size={19} className="text-brand" /> Керування бетою
      </h2>
      <p className="mt-2 text-xs text-muted">
        Доступ: власник та призначений помічник власника.
      </p>
      {user.email?.toLowerCase() === "illakozyk2014@gmail.com" && (
        <button type="button" className="btn-primary mt-4" onClick={generate} disabled={busy}>
          {busy ? <Spinner /> : null} + Створити інвайт-код (залишилось: {availableSeats} з 7)
        </button>
      )}
      {invites.length > 0 && (
        <div className="mt-5 space-y-2">
          {invites.map((invite) => (
            <div key={invite.code} className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 p-3 dark:border-slate-800">
              <div className="mr-auto min-w-40">
                <strong className="text-sm">{invite.code}</strong>
                {invite.note && <p className="text-xs text-muted">{invite.note}</p>}
                <p className="text-xs text-muted">{invite.status === "used" ? `Використано: ${invite.used_by_email || ""}` : "Активний"}</p>
              </div>
              {invite.status === "active" && (
                <>
                  <button type="button" className="btn-secondary text-xs" onClick={() => navigator.clipboard.writeText(invite.code).then(() => toast.success("Код скопійовано"))}>
                    Копіювати код
                  </button>
                  <button type="button" className="btn-secondary text-xs" onClick={() => {
                    const link = `${window.location.origin}/?invite=${encodeURIComponent(invite.code)}`;
                    navigator.clipboard.writeText(link).then(() => toast.success("Посилання скопійовано! Надішліть його тестувальнику в Telegram або Viber"));
                  }}>
                    Копіювати посилання для запрошення
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
      <div className="mt-5 space-y-3">
        {requests.length === 0 ? (
          <p className="text-sm text-muted">Немає заявок на доступ.</p>
        ) : requests.map((item) => (
          <div key={item.id} className="rounded-xl border border-slate-200 p-4 dark:border-slate-800">
            <strong className="text-sm">{item.full_name}</strong>
            <p className="mt-1 text-xs text-muted">{item.contact}</p>
            {item.comment && <p className="mt-2 text-sm">{item.comment}</p>}
            {item.status === "pending" && (
              <button type="button" className="btn-secondary mt-3 text-xs" onClick={() => approve(item.id)} disabled={busy}>
                Схвалити та згенерувати код
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
