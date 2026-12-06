import { useState } from "react";
import { SlidersHorizontal } from "lucide-react";
import { json, request } from "./api";
import { showError } from "./notices";
import type { User } from "./types";

export function ExperienceSettings({
  user,
  dark,
  onTheme,
  onChange,
}: {
  user: User;
  dark: boolean;
  onTheme: (dark: boolean) => void;
  onChange: () => void;
}) {
  const [prefs, setPrefs] = useState(
    user.preferences ?? { mascot_enabled: true, leaderboard_opt_in: false },
  );
  const [busy, setBusy] = useState(false);
  async function change(
    key: "mascot_enabled" | "leaderboard_opt_in",
    value: boolean,
  ) {
    const previous = prefs;
    setPrefs({ ...previous, [key]: value });
    setBusy(true);
    try {
      setPrefs(await request("/preferences", json("PATCH", { [key]: value })));
      onChange();
    } catch (cause) {
      setPrefs(previous);
      showError(cause);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="panel p-5 mt-6 space-y-5"
      aria-label="Вигляд та приватність"
    >
      <h2 className="font-semibold flex gap-2 items-center">
        <SlidersHorizontal size={19} className="text-brand" /> Вигляд та
        приватність
      </h2>
      <label className="flex flex-wrap gap-3 items-center text-sm">
        <input
          type="checkbox"
          aria-label="Темна тема"
          checked={dark}
          onChange={(event) => onTheme(event.target.checked)}
        />
        Темна тема
        <span className="text-xs text-muted ml-auto">
          Зберігається на цьому пристрої
        </span>
      </label>
      <label className="flex gap-3 items-center text-sm">
        <input
          type="checkbox"
          checked={prefs.mascot_enabled}
          disabled={busy}
          onChange={(event) =>
            void change("mascot_enabled", event.target.checked)
          }
        />
        Підказки зірки PCM
      </label>
      <label className="flex gap-3 items-center text-sm">
        <input
          type="checkbox"
          checked={prefs.leaderboard_opt_in}
          disabled={busy || user.is_guest}
          onChange={(event) =>
            void change("leaderboard_opt_in", event.target.checked)
          }
        />
        Показувати мене в рейтингу команди
      </label>
      <p className="text-xs text-muted">
        Участь у рейтингу добровільна. Ім’я та число успішних експортів бачать
        лише учасники ваших просторів. Приховати профіль можна будь-коли.
      </p>
    </section>
  );
}
