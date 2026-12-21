import type { AttributeRow } from "./productEditorUtils";

export const categoryAttributes = {
  "Електроніка": ["Бренд", "Країна-виробник", "Колір", "Гарантія (міс.)", "Ємність акумулятора", "Інтерфейс підключення", "Матеріал корпусу"],
  "Одяг та взуття": ["Бренд", "Стать", "Розмір", "Колір", "Склад тканини", "Сезон", "Країна-виробник"],
  "Дім та сад": ["Бренд", "Матеріал", "Колір", "Розміри (Д×Ш×В)", "Вага (кг)", "Країна-виробник"],
  "Краса та здоров’я": ["Бренд", "Об’єм / Вага", "Тип шкіри / волосся", "Призначення", "Країна-виробник", "Термін придатності"],
  "Спорт та відпочинок": ["Бренд", "Призначення", "Матеріал", "Колір", "Максимальне навантаження", "Країна-виробник"],
  "Інше": ["Бренд", "Країна-виробник", "Колір", "Матеріал", "Гарантія"],
} as const;

export function categoryAttributeNames(category: string): readonly string[] {
  const normalized = category.trim().replace(/'/g, "’").toLocaleLowerCase("uk");
  const key = (Object.keys(categoryAttributes) as (keyof typeof categoryAttributes)[])
    .find((name) => name.toLocaleLowerCase("uk") === normalized) ?? "Інше";
  return categoryAttributes[key];
}

export function mergeCategoryAttributes(rows: AttributeRow[], category: string): AttributeRow[] {
  const targetNames = categoryAttributeNames(category);
  const targetKeys = new Set(targetNames.map((name) => name.trim().toLocaleLowerCase("uk")));
  const known = new Set(rows.map((row) => row.key.trim().toLocaleLowerCase("uk")));
  const additions = targetNames
    .filter((name) => !known.has(name.toLocaleLowerCase("uk")))
    .map<AttributeRow>((name) => ({ id: crypto.randomUUID(), key: name, type: "text", value: "", suggested: true }));
  return [
    ...rows.filter((row) => !row.suggested || row.value.trim() !== "" || targetKeys.has(row.key.trim().toLocaleLowerCase("uk"))),
    ...additions,
  ];
}
