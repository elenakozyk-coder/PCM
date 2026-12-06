import { useEffect, useState } from "react";
import { Award, Trophy } from "lucide-react";
import { json, request, workspacePath } from "./api";
import { Spinner } from "./components";
import { Notice, showError } from "./notices";
import type { User, Workspace } from "./types";

type Badge = {
  id: string;
  title: string;
  description: string;
  target: number;
  progress: number;
  earned_at: string | null;
};
type Collection = {
  total: number;
  earned: number;
  eligible: boolean;
  items: Badge[];
};
type Board = {
  items: {
    rank: number;
    user_id: string;
    name: string;
    exported_versions: number;
  }[];
};
export function Achievements({
  workspace,
  user,
  onChange,
}: {
  workspace: Workspace;
  user: User;
  onChange: () => void;
}) {
  const [data, setData] = useState<Collection | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [tab, setTab] = useState("badges");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [opted, setOpted] = useState(
    user.preferences?.leaderboard_opt_in ?? false,
  );
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      request<Collection>(workspacePath(workspace.id, "/achievements"), {
        signal: controller.signal,
      }),
      request<Board>(workspacePath(workspace.id, "/leaderboard"), {
        signal: controller.signal,
      }),
    ])
      .then(([next, leaders]) => {
        setData(next);
        setBoard(leaders);
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause.message);
      });
    return () => controller.abort();
  }, [workspace.id, opted]);
  async function privacy() {
    setBusy(true);
    try {
      const result = await request<{ leaderboard_opt_in: boolean }>(
        "/preferences",
        json("PATCH", { leaderboard_opt_in: !opted }),
      );
      setOpted(result.leaderboard_opt_in);
      onChange();
    } catch (cause) {
      showError(cause);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section>
      <div className="section-kicker">ВАШ ПРОГРЕС</div>
      <h1 className="page-title mt-2">Досягнення команди</h1>
      <p className="text-sm text-muted mt-3 max-w-2xl">
        Відзначаємо реальні дії в цьому просторі. Повторне вивантаження тієї
        самої версії товару не збільшує рейтинг.
      </p>
      <div className="panel p-5 mt-6 flex items-center gap-5">
        <Trophy className="text-brand" size={34} />
        <div>
          <strong className="text-2xl">
            {data?.earned ?? 0}{" "}
            <span className="text-sm text-muted font-normal">/ 50</span>
          </strong>
          <p className="text-xs text-muted mt-1">Ваші відкриті досягнення</p>
        </div>
      </div>
      <div className="segmented my-6" aria-label="Перегляд досягнень">
        {[
          ["badges", "50 досягнень"],
          ["board", "Рейтинг експортерів"],
        ].map(([id, label]) => (
          <button
            key={id}
            className={tab === id ? "active" : ""}
            aria-pressed={tab === id}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {error && <Notice severity="warning">{error}</Notice>}
      {!data && !error && <Spinner />}
      {user.is_guest && (
        <Notice severity="info">
          Досягнення зараховуються зареєстрованим учасникам. У пробному просторі
          можна переглянути всі нагороди.
        </Notice>
      )}
      {tab === "badges" ? (
        <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-4 mt-5">
          {data?.items.map((item) => (
            <article
              key={item.id}
              className={`panel p-5 ${item.earned_at ? "border-emerald-400 dark:border-emerald-700" : ""}`}
              data-earned={!!item.earned_at}
            >
              <Award
                size={22}
                className={item.earned_at ? "text-brand" : "text-muted"}
              />
              <h2 className="font-semibold text-sm mt-3">{item.title}</h2>
              <p className="text-xs text-muted mt-2 leading-5">
                {item.description}
              </p>
              <div
                className="progress-track mt-4"
                role="progressbar"
                aria-label={item.title}
                aria-valuemin={0}
                aria-valuemax={item.target}
                aria-valuenow={item.progress}
              >
                <div
                  style={{ width: `${(100 * item.progress) / item.target}%` }}
                />
              </div>
              <p className="text-xs text-muted mt-2">
                {item.progress} / {item.target}
                {item.earned_at &&
                  ` · Відкрито ${new Date(item.earned_at).toLocaleDateString("uk-UA")}`}
              </p>
            </article>
          ))}
        </div>
      ) : (
        <div className="panel p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-semibold">Експортери · {workspace.name}</h2>
              <p className="text-xs text-muted mt-2">
                Лише учасники цього простору, які погодились на участь. Email не
                публікується.
              </p>
            </div>
            <button
              className="btn-secondary"
              disabled={busy || user.is_guest}
              onClick={privacy}
            >
              {busy && <Spinner />}
              {opted ? "Приховати мене з рейтингу" : "Долучитися до рейтингу"}
            </button>
          </div>
          {board?.items.length ? (
            <ol className="divide-y divide-slate-100 dark:divide-slate-800">
              {board.items.map((item) => (
                <li key={item.user_id} className="flex items-center gap-4 py-4">
                  <span className="text-brand font-bold w-7">#{item.rank}</span>
                  <span className="flex-1 text-sm">
                    {item.name}
                    {item.user_id === user.id && (
                      <span className="text-muted"> · Ви</span>
                    )}
                  </span>
                  <strong className="text-sm">
                    {item.exported_versions.toLocaleString("uk-UA")}
                  </strong>
                  <span className="text-xs text-muted">версій / каналів</span>
                </li>
              ))}
            </ol>
          ) : (
            <Notice severity="info">
              Тут з’являться учасники після першого успішного експорту та згоди
              на участь.
            </Notice>
          )}
        </div>
      )}
    </section>
  );
}
