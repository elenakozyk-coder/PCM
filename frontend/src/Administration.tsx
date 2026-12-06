import { useState } from "react";
import { TeamSettings } from "./TeamSettings";
import { FounderBetaPanel } from "./FounderBetaPanel";
import type { User, Workspace } from "./types";

export function Administration({
  workspace,
  user,
  onChange,
}: {
  role: unknown;
  workspace: Workspace;
  user: User;
  onChange: () => void;
}) {
  const [mode, setMode] = useState<"team" | "beta">("team");
  const founder =
    user.email?.toLowerCase() === "illakozyk2014@gmail.com" ||
    Boolean((user as User & { is_beta_assistant?: boolean }).is_beta_assistant);

  return (
    <>
      <div className="section-kicker">ЛЮДИ ТА ДОСТУП</div>
      <h1 className="page-title mt-2">Кабінет керування</h1>
      <p className="mt-3 text-sm text-muted">Команда, ролі та доступ вашого робочого простору.</p>
      <div className="admin-mode-switch mt-6" aria-label="Режим керування">
        <button aria-pressed={mode === "team"} onClick={() => setMode("team")}>Команда простору</button>
        {founder && (
          <button aria-pressed={mode === "beta"} onClick={() => setMode("beta")}>Керування бетою (Admin)</button>
        )}
      </div>
      {mode === "team" ? (
        <TeamSettings workspace={workspace} user={user} onChange={onChange} />
      ) : founder ? (
        <FounderBetaPanel user={user} />
      ) : null}
    </>
  );
}
