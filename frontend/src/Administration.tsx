import { useState } from "react";
import { TeamSettings } from "./TeamSettings";
import { FounderBetaPanel } from "./FounderBetaPanel";
import type { User, Workspace } from "./types";
import {
  canSimulate,
  simulatedRoles,
  type SimulatedRole,
  type StaffRole,
} from "./roleSimulator";

const demoStaff: { name: string; role: StaffRole }[] = [
  { name: "Анна Мельник", role: "deputy" },
  { name: "Артем Ткаченко", role: "user" },
  { name: "Марія Бондар", role: "admin" },
  { name: "Дмитро Шевченко", role: "moderator" },
  { name: "Олександр Коваленко", role: "deputy" },
];

export function Administration({
  role,
  workspace,
  user,
  onChange,
}: {
  role: SimulatedRole;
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
        <>
          <RolePlayground role={role} />
          <TeamSettings workspace={workspace} user={user} onChange={onChange} />
        </>
      ) : founder ? (
        <FounderBetaPanel user={user} />
      ) : null}
    </>
  );
}

function RolePlayground({ role }: { role: SimulatedRole }) {
  const [banned, setBanned] = useState<Set<string>>(() => new Set());
  const [removed, setRemoved] = useState<Set<string>>(() => new Set());

  return (
    <section
      className="panel p-5 mt-6"
      aria-label="Симулятор ролей"
    >
      <h2 className="font-semibold">Пісочниця дозволів</h2>
      <p className="text-xs text-muted mt-2">
        Демонстраційні співробітники. Дії тут локальні й не змінюють реальних
        учасників або права доступу.
      </p>
      <div className="overflow-x-auto mt-4">
        <table className="data-table text-xs" aria-label="Демонстраційна команда">
          <thead>
            <tr>
              <th>Співробітник</th>
              <th>Роль</th>
              <th>Дії</th>
            </tr>
          </thead>
          <tbody>
            {demoStaff
              .filter((member) => !removed.has(member.name))
              .map((member) => {
                const isBanned = banned.has(member.name);
                return (
                  <tr key={member.name}>
                    <td>{member.name}</td>
                    <td>{simulatedRoles[member.role]}</td>
                    <td>
                      <div className="flex gap-3">
                        <button
                          type="button"
                          className="underline"
                          aria-label={`${isBanned ? "Розблокувати" : "Забанити"} ${member.name}`}
                          disabled={!canSimulate(role, member.role, "ban")}
                          onClick={() =>
                            setBanned((previous) => {
                              const next = new Set(previous);
                              isBanned
                                ? next.delete(member.name)
                                : next.add(member.name);
                              return next;
                            })
                          }
                        >
                          {isBanned ? "Розблокувати" : "Забанити"}
                        </button>
                        <button
                          type="button"
                          className="underline"
                          aria-label={`Видалити ${member.name}`}
                          disabled={!canSimulate(role, member.role, "delete")}
                          onClick={() =>
                            setRemoved((previous) =>
                              new Set(previous).add(member.name),
                            )
                          }
                        >
                          Видалити
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
