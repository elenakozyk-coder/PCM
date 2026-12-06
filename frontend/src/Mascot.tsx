import { useState } from "react";
import { X } from "lucide-react";
import { isWorkspaceOwner } from "./permissions";
import type { Route, User, Workspace } from "./types";

export function StarMascot({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="m24 5 5.9 11.8 13.1 1.9-9.5 9.2 2.3 13-11.8-6.2L12.2 41l2.3-13-9.5-9.2 13.1-1.9L24 5Z"
        fill="#A7F3D0"
        stroke="#101010"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <circle cx="20" cy="23" r="1.2" fill="#101010" />
      <circle cx="28" cy="23" r="1.2" fill="#101010" />
      <path
        d="M21 28h6"
        stroke="#101010"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
    </svg>
  );
}
function advice(route: Route, user: User, workspace: Workspace) {
  if (route === "achievements")
    return "Досягнення відзначають реальну роботу. Повторний експорт тієї самої версії не накручує рейтинг.";
  if (route === "settings")
    return isWorkspaceOwner(workspace)
      ? "Налаштуйте автентифікатор і збережіть резервні коди. Вони допоможуть підтвердити безпекове блокування."
      : "Місця й ролі розподіляє Boss. Участь у командному рейтингу ви налаштовуєте самостійно.";
  if (route === "logs")
    return "Червоний рядок означає відхилення маркетплейсом. Виправте причину перед повторним надсиланням.";
  if (route === "billing")
    return "Перевірте SKU й місця команди перед зміною тарифу. Активні запрошення також резервують місця.";
  if (route === "library")
    return "Почніть з правил роботи: підготовка карток, перевірка людиною та підтверджений експорт.";
  if (!workspace.product_count)
    return "Почніть з одного товару або файла постачальника. Збережіть SKU як текст, щоб не загубити початкові нулі.";
  return workspace.role === "worker"
    ? "Готуйте й редагуйте чернетки. Для перевірки та експорту передайте картки Manager або Boss."
    : "Перевірте опис і ціну перед експортом. Товар у кошику можна відновити протягом 30 днів.";
}
export function Mascot({
  route,
  user,
  workspace,
}: {
  route: Route;
  user: User;
  workspace: Workspace;
}) {
  const [dismissed, setDismissed] = useState("");
  const key = `${workspace.id}:${route}`;
  if (user.preferences?.mascot_enabled === false || dismissed === key)
    return null;
  return (
    <aside
      className="sparky-advice flex gap-3 items-center rounded-2xl border px-4 py-3 mb-6"
      aria-label="Підказка PCM"
    >
      <StarMascot className="w-11 h-11 shrink-0" />
      <p className="text-xs leading-5 text-muted flex-1">
        {advice(route, user, workspace)}
      </p>
      <button
        className="icon-btn text-muted"
        aria-label="Приховати підказку"
        onClick={() => setDismissed(key)}
      >
        <X size={14} />
      </button>
    </aside>
  );
}
