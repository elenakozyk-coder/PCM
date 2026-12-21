import { useNavigate } from "react-router-dom";
import { Boxes, Globe, Users } from "lucide-react";
import { restrictedAction } from "./usePermissions";

export function CatalogQuickStart({ canCreate, busy, onCreate, onDemo }: {
  canCreate: boolean; busy: boolean; onCreate: () => void; onDemo: () => void;
}) {
  const navigate = useNavigate();
  return (
    <section className="m-4 rounded-2xl border border-slate-200 p-4 sm:p-6 dark:border-slate-700">
      <h2 className="text-lg font-semibold">Ласкаво просимо до PCM! Запустіть ваш каталог за 3 кроки</h2>
      <ol className="mt-4 grid gap-3 xl:grid-cols-3">
        <li className="panel min-w-0 space-y-2 p-4">
          <Boxes size={20} className="text-brand" /><h3 className="text-sm font-semibold">Додайте перший товар</h3>
          <button className="btn-secondary text-xs" disabled={!canCreate} title={!canCreate ? restrictedAction : undefined}
            type="button" onClick={onCreate}>Створити товар</button>
        </li>
        <li className="panel min-w-0 space-y-2 p-4">
          <Globe size={20} className="text-brand" /><h3 className="text-sm font-semibold">Перевірте готовність до продажу</h3>
          <button className="btn-secondary text-xs" type="button" onClick={() => navigate("/marketplaces")}>Перейти в маркетплейси</button>
        </li>
        <li className="panel min-w-0 space-y-2 p-4">
          <Users size={20} className="text-brand" /><h3 className="text-sm font-semibold">Запросіть команду</h3>
          <button className="btn-secondary text-xs" type="button" onClick={() => navigate("/team")}>Налаштувати команду</button>
        </li>
      </ol>
      {canCreate && <button className="btn-primary mt-4" type="button" disabled={busy} onClick={onDemo}>
        {busy ? "Завантажуємо товари…" : "Завантажити 5 демо-товарів"}
      </button>}
    </section>
  );
}
