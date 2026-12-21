import { useState, type FormEvent, type ChangeEvent } from "react";
import { AlertCircle, CheckCircle2, Copy, Globe, Image, Package, Save, Sparkles, Trash2, Truck, XCircle } from "lucide-react";
import { useForm } from "react-hook-form";
import { yupResolver } from "@hookform/resolvers/yup";
import * as yup from "yup";
import { Spinner } from "./components";
import { PasswordField } from "./PasswordField";
import { calculateProductMetrics } from "./financeUtils";
import type { ProductCard, MarketplaceReadiness } from "./types";

const productSchema = yup.object().shape({
  name: yup.string().required("Назва обов'язкова").min(2, "Мінімум 2 символи").max(200, "Максимум 200 символів"),
  sku: yup.string().required("SKU обов'язковий").matches(/^[A-Z0-9-_]{2,64}$/i, "Тільки літери, цифри, -, _"),
  description: yup.string().max(5000, "Максимум 5000 символів"),
  price: yup.number().min(0, "Ціна не може бути від'ємною").max(99999999, "Занадто велика ціна").nullable(),
  cost_price: yup.number().min(0, "Вартість не може бути від'ємною").max(99999999),
  stock_quantity: yup.number().integer("Тільки цілі числа").min(0, "Не може бути від'ємним").max(999999).nullable(),
  barcode: yup.string().matches(/^[0-9]{8,14}$/, "Штрих-код: 8-14 цифр").nullable(),
  weight_kg: yup.number().min(0).max(9999).nullable(),
  dimensions_cm: yup.string().max(50).nullable(),
  attributes: yup.array().of(yup.object().shape({
    key: yup.string().required(),
    value: yup.string().required(),
    unit: yup.string().nullable(),
  })),
  marketplace_data: yup.object().shape({
    rozetka: yup.object().shape({
      category_id: yup.string().nullable(),
      brand: yup.string().nullable(),
      model: yup.string().nullable(),
    }).nullable(),
    prom: yup.object().shape({
      category_id: yup.string().nullable(),
      brand: yup.string().nullable(),
    }).nullable(),
    epicentr: yup.object().shape({
      category_id: yup.string().nullable(),
    }).nullable(),
  }).nullable(),
});

type ProductForm = yup.InferType<typeof productSchema>;
type Marketplace = keyof NonNullable<ProductForm["marketplace_data"]>;

interface ProductEditorV2Props {
  product: ProductCard | null;
  onSave: (data: ProductForm & { image_url?: string }) => Promise<void>;
  onCancel: () => void;
  onDuplicate?: () => Promise<void>;
  onDelete?: () => Promise<void>;
  busy: boolean;
  marketplaceReadiness: Record<string, MarketplaceReadiness>;
  availableAttributes: NonNullable<ProductForm["attributes"]>;
}

const tabs = [
  { id: "basic", label: "Основне", icon: <Package size={16} /> },
  { id: "attributes", label: "Атрибути", icon: <Sparkles size={16} /> },
  { id: "marketplaces", label: "Маркетплейси", icon: <Globe size={16} /> },
  { id: "images", label: "Зображення", icon: <Image size={16} /> },
] as const;

export function ProductEditorV2({
  product,
  onSave,
  onCancel,
  onDuplicate,
  onDelete,
  busy,
  marketplaceReadiness,
  availableAttributes,
}: ProductEditorV2Props) {
  const [activeTab, setActiveTab] = useState<(typeof tabs)[number]["id"]>(tabs[0].id);
  const [images, setImages] = useState<string[]>(product?.image_url ? [product.image_url] : []);
  const [imageUpload, setImageUpload] = useState<File | null>(null);

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors, isValid },
    reset,
  } = useForm<ProductForm>({
    resolver: yupResolver(productSchema),
    defaultValues: product || {
      name: "",
      sku: "",
      description: "",
      price: 0,
      cost_price: 0,
      stock_quantity: 0,
      barcode: null,
      weight_kg: null,
      dimensions_cm: null,
      attributes: [],
      marketplace_data: null,
    },
    mode: "onChange",
  });

  const watchedAttributes = watch("attributes") ?? [];
  const watchedMarketplaceData = watch("marketplace_data");
  const watchedPrice = watch("price");
  const watchedCostPrice = watch("cost_price");

  async function submit(data: ProductForm) {
    await onSave({ ...data, image_url: images[0] || undefined });
  }

  function addAttribute() {
    setValue("attributes", [...watchedAttributes, { key: "", value: "", unit: null }]);
  }

  function removeAttribute(index: number) {
    setValue("attributes", watchedAttributes.filter((_, i) => i !== index));
  }

  function updateAttribute(index: number, field: string, value: string) {
    const updated = [...watchedAttributes];
    updated[index] = { ...updated[index], [field]: value };
    setValue("attributes", updated);
  }

  function updateMarketplace(marketplace: Marketplace, field: "category_id" | "brand" | "model", value: string) {
    const current = watchedMarketplaceData || { rozetka: {}, prom: {}, epicentr: {} };
    setValue("marketplace_data", {
      ...current,
      [marketplace]: { ...current[marketplace], [field]: value },
    });
  }

  if (!product && !busy) {
    return (
      <div className="panel p-10 text-center">
        <Package size={48} className="mx-auto text-muted mb-4" />
        <h2 className="text-lg font-semibold">Створіть новий товар</h2>
        <p className="text-sm text-muted mt-1">Заповніть форму нижче</p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit(submit)} className="panel p-4 sm:p-6 space-y-6 w-full h-full sm:h-auto sm:max-w-3xl mx-auto" aria-label="Редактор товару">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">
          {product ? `Редагування: ${product.name}` : "Новий товар"}
        </h2>
        <div className="flex items-center gap-2">
          {product && onDuplicate && (
            <button type="button" className="btn-secondary" onClick={onDuplicate} disabled={busy}>
              <Copy size={14} className="mr-1" /> Дублювати
            </button>
          )}
          {product && onDelete && (
            <button type="button" className="btn-secondary text-red-500 hover:text-red-600 border-red-200 dark:border-red-900" onClick={onDelete} disabled={busy}>
              <Trash2 size={14} className="mr-1" /> Видалити
            </button>
          )}
          <button type="button" className="btn-secondary" onClick={onCancel} disabled={busy}>
            Скасувати
          </button>
          <button type="submit" className="btn-primary" disabled={busy || !isValid}>
            {busy ? <Spinner /> : <Save size={14} className="mr-1" />} Зберегти
          </button>
        </div>
      </div>

      <div className="flex overflow-x-auto whitespace-nowrap border-b border-slate-100 dark:border-slate-800 gap-1" role="tablist">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            aria-controls={`panel-${tab.id}`}
            id={`tab-${tab.id}`}
            className={`shrink-0 flex items-center gap-1.5 px-4 py-2 text-sm font-medium rounded-t-lg transition-colors ${
              activeTab === tab.id
                ? "bg-white dark:bg-slate-900 text-brand border-b-2 border-brand -mb-px"
                : "text-muted hover:text-foreground"
            }`}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.icon} {tab.label}
          </button>
        ))}
      </div>

      {/* Basic Tab */}
      <div role="tabpanel" id="panel-basic" aria-labelledby="tab-basic" hidden={activeTab !== "basic"} className="space-y-4 mt-4 animate-fade-in">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="field-label">
            Назва товару *
            <input {...register("name")} className="input w-full" placeholder="Наприклад: iPhone 15 Pro 128GB" />
            {errors.name && <p className="text-red-500 text-xs mt-1">{errors.name.message}</p>}
          </label>
          <label className="field-label">
            SKU *
            <input {...register("sku")} className="input w-full font-mono" placeholder="IPH15P-128-BLK" />
            {errors.sku && <p className="text-red-500 text-xs mt-1">{errors.sku.message}</p>}
          </label>
        </div>
        <label className="field-label">
          Опис
          <textarea {...register("description")} className="input w-full min-h-[100px]" rows={4} placeholder="Детальний опис товару…" />
          {errors.description && <p className="text-red-500 text-xs mt-1">{errors.description.message}</p>}
        </label>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <label className="field-label">
            Ціна (грн) *
            <input {...register("price", { valueAsNumber: true })} type="number" step="0.01" min="0" className="input w-full" />
            {errors.price && <p className="text-red-500 text-xs mt-1">{errors.price.message}</p>}
          </label>
          <label className="field-label">
            Закупівельна ціна (грн)
            <input {...register("cost_price", { valueAsNumber: true })} type="number" step="0.01" min="0" className="input w-full" />
            {errors.cost_price && <p className="text-red-500 text-xs mt-1">{errors.cost_price.message}</p>}
          </label>
          <label className="field-label">
            Кількість на складі *
            <input {...register("stock_quantity", { valueAsNumber: true })} type="number" min="0" step="1" className="input w-full" />
            {errors.stock_quantity && <p className="text-red-500 text-xs mt-1">{errors.stock_quantity.message}</p>}
          </label>
          <label className="field-label">
            Штрих-код (EAN/UPC)
            <input {...register("barcode")} className="input w-full font-mono" placeholder="4820000000000" />
            {errors.barcode && <p className="text-red-500 text-xs mt-1">{errors.barcode.message}</p>}
          </label>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <label className="field-label">
            Вага (кг)
            <input {...register("weight_kg", { valueAsNumber: true })} type="number" step="0.001" min="0" className="input w-full" placeholder="0.5" />
            {errors.weight_kg && <p className="text-red-500 text-xs mt-1">{errors.weight_kg.message}</p>}
          </label>
          <label className="field-label">
            Габарити (см) W×H×D
            <input {...register("dimensions_cm")} className="input w-full" placeholder="20×15×10" />
            {errors.dimensions_cm && <p className="text-red-500 text-xs mt-1">{errors.dimensions_cm.message}</p>}
          </label>
        </div>

        {/* Unit economics breakdown (TC-23) */}
        <div className={`rounded-xl p-4 border ${watchedPrice != null && watchedCostPrice != null && calculateProductMetrics(watchedPrice, watchedCostPrice).isLoss ? "bg-red-50 border-red-200" : "bg-slate-50 border-slate-200"}`}>
          <h3 className="font-semibold text-sm mb-3">Юніт-економіка</h3>
          {watchedPrice != null && watchedCostPrice != null ? (
            <div className="space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-muted">Прибуток</span>
                <span className={`font-mono font-semibold ${calculateProductMetrics(watchedPrice, watchedCostPrice).isLoss ? "text-red-600" : "text-emerald-600"}`}>
                  {calculateProductMetrics(watchedPrice, watchedCostPrice).formattedProfit}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Маржа (%)</span>
                <span className="font-mono font-semibold">{calculateProductMetrics(watchedPrice, watchedCostPrice).formattedMargin}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Націнка (%)</span>
                <span className="font-mono font-semibold">{calculateProductMetrics(watchedPrice, watchedCostPrice).formattedMarkup}</span>
              </div>
              {calculateProductMetrics(watchedPrice, watchedCostPrice).isLoss && (
                <div className="bg-red-100 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded p-2 mt-2">
                  <span className="text-red-700 dark:text-red-300 text-xs font-semibold">
                    ⚠ Увага: від’ємна маржа (продаж у збиток)
                  </span>
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted">Введіть ціну та собівартість для розрахунку маржі.</p>
          )}
        </div>
      </div>

      {/* Attributes Tab */}
      <div role="tabpanel" id="panel-attributes" aria-labelledby="tab-attributes" hidden={activeTab !== "attributes"} className="space-y-4 mt-4 animate-fade-in">
        <div className="flex items-center justify-between">
          <h3 className="font-medium">Динамічні атрибути</h3>
          <button type="button" className="btn-secondary text-sm" onClick={addAttribute} disabled={busy}>
            <Sparkles size={14} className="mr-1" /> Додати атрибут
          </button>
        </div>
        {availableAttributes.length > 0 && (
          <details className="text-sm text-muted">
            <summary className="cursor-pointer mb-2">Доступні атрибути категорії: {availableAttributes.map((a) => a.key).join(", ")}</summary>
          </details>
        )}
        <div className="space-y-3">
          {watchedAttributes.map((attr, index) => (
            <div key={index} className="flex flex-wrap items-center gap-2 p-3 bg-slate-50 dark:bg-slate-800/50 rounded-lg">
              <input
                {...register(`attributes.${index}.key`)}
                className="input w-40 font-mono text-sm"
                placeholder="Ключ (напр. color)"
                onChange={(e: ChangeEvent<HTMLInputElement>) => updateAttribute(index, "key", e.target.value)}
              />
              <span className="text-muted">=</span>
              <input
                {...register(`attributes.${index}.value`)}
                className="input flex-1 min-w-[150px] text-sm"
                placeholder="Значення (напр. Чорний)"
                onChange={(e: ChangeEvent<HTMLInputElement>) => updateAttribute(index, "value", e.target.value)}
              />
              <input
                {...register(`attributes.${index}.unit`)}
                className="input w-24 text-sm"
                placeholder="Одиниця"
                onChange={(e: ChangeEvent<HTMLInputElement>) => updateAttribute(index, "unit", e.target.value)}
              />
              <button type="button" className="btn-ghost text-xs text-red-500" onClick={() => removeAttribute(index)} disabled={busy}>
                <XCircle size={14} />
              </button>
            </div>
          ))}
          {watchedAttributes.length === 0 && (
            <p className="text-sm text-muted text-center py-6">Атрибутів немає. Додайте перший вище.</p>
          )}
        </div>
      </div>

      {/* Marketplaces Tab */}
      <div role="tabpanel" id="panel-marketplaces" aria-labelledby="tab-marketplaces" hidden={activeTab !== "marketplaces"} className="space-y-6 mt-4 animate-fade-in">
        <div className="flex items-center gap-3 p-3 bg-emerald-50 dark:bg-emerald-950/30 rounded-lg">
          <CheckCircle2 size={20} className="text-emerald-500" />
          <div>
            <p className="font-medium">Готовність до публікації</p>
            <div className="flex gap-4 mt-1 text-sm">
              {Object.entries(marketplaceReadiness).map(([marketplace, readiness]) => [marketplace, readiness.status === "ready"] as const).map(([marketplace, ready]) => (
                <span key={marketplace} className={`flex items-center gap-1 ${ready ? "text-emerald-600" : "text-red-600"}`}>
                  <span className="w-2 h-2 rounded-full" style={{ background: ready ? "#22c55e" : "#ef4444" }} />
                  {marketplace}: {ready ? "Готово" : "Не готово"}
                </span>
              ))}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
          {(["rozetka", "prom", "epicentr"] as const).map((mp) => (
            <details key={mp} className="panel p-4">
              <summary className="font-medium flex items-center gap-2 cursor-pointer">
                {mp === "rozetka" && <Truck size={16} className="text-brand" />}
                {mp === "prom" && <Sparkles size={16} className="text-amber-500" />}
                {mp === "epicentr" && <Globe size={16} className="text-emerald-500" />}
                {mp.charAt(0).toUpperCase() + mp.slice(1)}
              </summary>
              <div className="space-y-3 mt-4">
                <label className="field-label">
                  ID категорії
                  <input
                    className="input w-full"
                    value={watchedMarketplaceData?.[mp]?.category_id || ""}
                    onChange={(e) => updateMarketplace(mp, "category_id", e.target.value)}
                    placeholder="ID категорії на маркетплейсі"
                  />
                </label>
                {mp !== "epicentr" && (
                  <label className="field-label">
                    Бренд
                    <input
                      className="input w-full"
                      value={watchedMarketplaceData?.[mp]?.brand || ""}
                      onChange={(e) => updateMarketplace(mp, "brand", e.target.value)}
                      placeholder="Бренд товару"
                    />
                  </label>
                )}
                {mp === "rozetka" && (
                  <label className="field-label">
                    Модель
                    <input
                      className="input w-full"
                      value={watchedMarketplaceData?.[mp]?.model || ""}
                      onChange={(e) => updateMarketplace(mp, "model", e.target.value)}
                      placeholder="Модель товару"
                    />
                  </label>
                )}
              </div>
            </details>
          ))}
        </div>
      </div>

      {/* Images Tab */}
      <div role="tabpanel" id="panel-images" aria-labelledby="tab-images" hidden={activeTab !== "images"} className="space-y-4 mt-4 animate-fade-in">
        <label className="field-label">
          Головне зображення
          <input
            type="file"
            accept="image/*"
            className="input w-full"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) {
                setImageUpload(file);
                const reader = new FileReader();
                reader.onload = () => setImages([reader.result as string]);
                reader.readAsDataURL(file);
              }
            }}
          />
          {imageUpload && <p className="text-xs text-muted mt-1">Обрано: {imageUpload.name} ({Math.round(imageUpload.size / 1024)} KB)</p>}
        </label>
        <div className="aspect-video w-full max-w-md rounded-lg bg-slate-100 dark:bg-slate-800 overflow-hidden flex items-center justify-center">
          {images[0] ? (
            <img src={images[0]} alt="Preview" className="w-full h-full object-cover" />
          ) : (
            <div className="text-center text-muted">
              <Image size={48} className="mx-auto mb-2" />
              <p>Зображення не обрано</p>
            </div>
          )}
        </div>
        <p className="text-xs text-muted">Підтримуються: JPG, PNG, WebP. Рекомендовано 1200×1200 px, до 5 MB.</p>
      </div>
    </form>
  );
}
