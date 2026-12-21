import { Plus, Trash2, AlertCircle, Info } from "lucide-react";
import type { AttributeRow } from "./productEditorUtils";
import { getCategoryAttributes, type CategorySchemaConfig } from "./categorySchemas";

const suggestions = [
  {
    match: /одяг|футбол|куртк|сукн/i,
    keys: ["Колір", "Розмір", "Матеріал", "Сезон"],
  },
  {
    match: /електрон|телефон|ноутбук/i,
    keys: ["Бренд", "Модель", "Колір", "Гарантія"],
  },
  { match: /мебл|стіл|стілець/i, keys: ["Матеріал", "Колір", "Призначення"] },
  {
    match: /космет|шампун|крем/i,
    keys: ["Бренд", "Об’єм", "Тип шкіри", "Призначення"],
  },
];

function getAttributeSchema(
  schema: CategorySchemaConfig | null | undefined,
  attributeName: string
): { type: string; enum?: string[]; required?: boolean; description?: string } | null {
  const attribute = getCategoryAttributes(schema)[attributeName];
  if (typeof attribute !== "object" || typeof attribute.type !== "string") return null;
  return {
    type: attribute.type,
    required: schema?.schema.required?.includes(`attributes.${attributeName}`) ?? false,
    description: attribute.description,
    enum: attribute.enum?.filter((value): value is string => typeof value === "string"),
  };
}

function getMarketplaceHints(
  schema: CategorySchemaConfig | null | undefined,
  attributeName: string
): string[] {
  if (!schema?.marketplaceMap) return [];
  const hints: string[] = [];
  for (const [mp, config] of Object.entries(schema.marketplaceMap)) {
    if (config.required_fields.includes(`attributes.${attributeName}`)) {
      hints.push(mp);
    }
  }
  return hints;
}

export function AttributeEditor({
  rows,
  onChange,
  category,
  disabled,
  schema,
}: {
  rows: AttributeRow[];
  onChange: (rows: AttributeRow[]) => void;
  category: string;
  disabled: boolean;
  schema?: CategorySchemaConfig | null;
}) {
  const suggestedKeys = suggestions.find((group) => group.match.test(category))
    ?.keys ?? ["Бренд", "Колір", "Матеріал"];

  function add(key = "") {
    const attrSchema = key ? getAttributeSchema(schema, key) : null;
    const type = attrSchema?.enum ? "text" : attrSchema?.type === "boolean" ? "boolean" : "text";
    onChange([
      ...rows,
      {
        id: crypto.randomUUID(),
        key,
        type,
        value: type === "boolean" ? "false" : "",
      },
    ]);
  }

  function patch(id: string, changes: Partial<AttributeRow>) {
    onChange(rows.map((row) => (row.id === id ? { ...row, ...changes } : row)));
  }

  return (
    <section className="space-y-4">
      <div className="flex justify-between items-center gap-3">
        <div>
          <h3 className="font-semibold text-sm">Характеристики та фільтри</h3>
          <p className="text-xs text-muted mt-1">
            {schema
              ? `Схема категорії: ${schema.category} v${schema.version}. Обов’язкові поля позначені *`
              : "Додайте поля вашої категорії. Числа, Так/Ні та вкладені дані збережуть свій тип."}
          </p>
        </div>
        <button
          type="button"
          aria-label="Додати характеристику"
          className="btn-secondary text-xs shrink-0"
          disabled={disabled}
          onClick={() => add()}
        >
          <Plus size={14} /> Поле
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        {suggestedKeys
          .filter((key) => !rows.some((row) => row.key === key))
          .map((key) => {
            const attrSchema = getAttributeSchema(schema, key);
            const marketplaceHints = getMarketplaceHints(schema, key);
            const isRequired = attrSchema?.required || false;
            return (
              <button
                type="button"
                key={key}
                className={`text-xs px-3 py-1.5 rounded-full border ${
                  isRequired
                    ? "border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300"
                    : "border-emerald-200 dark:border-emerald-900 text-brand"
                } flex items-center gap-1`}
                disabled={disabled}
                onClick={() => add(key)}
                title={marketplaceHints.length > 0 ? `Обов’язково для: ${marketplaceHints.join(", ")}` : undefined}
              >
                {isRequired && <span className="text-red-500">*</span>}
                + {key}
                {marketplaceHints.length > 0 && (
                  <span className="text-[10px] opacity-70">
                    ({marketplaceHints.join(", ")})
                  </span>
                )}
              </button>
            );
          })}
      </div>
      {rows.map((row, index) => {
        const attrSchema = getAttributeSchema(schema, row.key);
        const marketplaceHints = getMarketplaceHints(schema, row.key);
        const isRequired = attrSchema?.required || false;
        const hasEnum = attrSchema?.enum && attrSchema.enum.length > 0;

        return (
          <div
            key={row.id}
            className="grid grid-cols-[1fr_auto] sm:grid-cols-[1fr_110px_1.3fr_auto] gap-2 items-start"
          >
            <input
              className="input"
              aria-label={`Назва характеристики ${index + 1}`}
              maxLength={100}
              value={row.key}
              disabled={disabled}
              placeholder="Назва"
              onChange={(event) => patch(row.id, { key: event.target.value })}
            />
            <select
              className="input col-start-1 sm:col-auto"
              aria-label={`Тип характеристики ${index + 1}`}
              value={row.type}
              disabled={disabled || hasEnum}
              onChange={(event) => {
                const type = event.target.value as AttributeRow["type"];
                patch(row.id, {
                  type,
                  value: type === "boolean" ? "false" : row.value,
                });
              }}
            >
              <option value="text">Текст</option>
              <option value="number">Число</option>
              <option value="boolean">Так / Ні</option>
              <option value="json">JSON</option>
            </select>
            {hasEnum ? (
              <>
                <input
                  type="hidden"
                  value="enum"
                  onChange={(e) => patch(row.id, { type: "text" })}
                />
                <select
                  className="input col-start-1 sm:col-auto"
                  aria-label={`Значення характеристики ${index + 1}`}
                  value={row.value}
                  disabled={disabled}
                  onChange={(event) => patch(row.id, { value: event.target.value })}
                >
                  <option value="">— Оберіть —</option>
                  {attrSchema?.enum?.map((val) => (
                    <option key={val} value={val}>
                      {val}
                    </option>
                  ))}
                </select>
              </>
            ) : row.type === "boolean" ? (
              <select
                className="input col-start-1 sm:col-auto"
                aria-label={`Значення характеристики ${index + 1}`}
                value={row.value}
                disabled={disabled}
                onChange={(event) => patch(row.id, { value: event.target.value })}
              >
                <option value="true">Так</option>
                <option value="false">Ні</option>
              </select>
            ) : (
              <textarea
                rows={row.type === "json" ? 3 : 1}
                className={`input col-start-1 sm:col-auto ${row.type === "json" ? "font-mono text-xs" : ""}`}
                aria-label={`Значення характеристики ${index + 1}`}
                  data-field={["бренд", "brand"].includes(row.key.toLocaleLowerCase("uk")) ? "brand" : undefined}
                value={row.value}
                disabled={disabled}
                onChange={(event) => patch(row.id, { value: event.target.value })}
                placeholder={attrSchema?.description || "Значення"}
              />
            )}
            <div className="flex items-center gap-1 col-start-2 row-start-1 sm:col-auto sm:row-auto">
              {row.aiFilled && <span className="chip text-[10px]" title="Значення запропонував ШІ">ШІ</span>}
              {isRequired && (
                <span
                  className="text-red-500 text-xs"
                  title="Обов’язкове поле"
                >
                  *
                </span>
              )}
              {marketplaceHints.length > 0 && (
                <span
                  className="text-[10px] text-muted px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800"
                  title={`Обов’язково для: ${marketplaceHints.join(", ")}`}
                >
                  {marketplaceHints.join(", ")}
                </span>
              )}
              {attrSchema?.description && (
                <button
                  type="button"
                  className="icon-btn text-muted hover:text-brand"
                  disabled={disabled}
                  aria-label={`Підказка для ${row.key}`}
                >
                  <Info size={13} />
                </button>
              )}
              <button
                type="button"
                className="icon-btn text-muted"
                disabled={disabled}
                aria-label={`Видалити характеристику ${index + 1}`}
                onClick={() => onChange(rows.filter((item) => item.id !== row.id))}
              >
                <Trash2 size={15} />
              </button>
            </div>
          </div>
        );
      })}
      {!rows.length && (
        <p className="text-xs text-muted rounded-xl bg-slate-50 dark:bg-slate-900 p-4">
          Характеристики можна додати вручну або заповнити з фото через AI
          Magic.
        </p>
      )}
    </section>
  );
}
