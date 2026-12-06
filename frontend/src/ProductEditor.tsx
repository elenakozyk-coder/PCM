import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import {
  Check,
  Image,
  ListFilter,
  Languages,
  Tag,
  Wallet,
  Sparkles,
  RefreshCw,
  Globe,
  AlertCircle,
  CheckCircle,
  MinusCircle,
} from "lucide-react";
import toast from "react-hot-toast";
import { ApiError, json, request, workspacePath } from "./api";
import { Modal, Spinner } from "./components";
import { Notice } from "./notices";
import { renewalMessage } from "./errorLevels";
import { AttributeEditor } from "./AttributeEditor";
import { PhotoEditor } from "./PhotoEditor";
import { RichDescription } from "./RichDescription";
import { SeoTags } from "./SeoTags";
import {
  assetId,
  attributeRows,
  parseAttributes,
  plainToHtml,
  validateEditor,
  type AttributeRow,
} from "./productEditorUtils";
import {
  cancelMagic,
  getMagic,
  getTickets,
  startMagic,
  type MagicAction,
  type PendingMagic,
  type Tickets,
} from "./editorApi";
import { deleteDraft, draftKey, readDraft, writeDraft } from "./storage";
import {
  cardInput,
  emptyCard,
  type Card,
  type CardInput,
  type User,
  type Workspace,
  type ValidationResult,
  type MarketplaceReadiness,
} from "./types";
import {
  CATEGORY_SCHEMAS,
  getCategorySchema,
  getCategoryAttributes,
  getMarketplaceReadiness,
  getAllCategories,
} from "./categorySchemas";

const tabs = [
  { id: "main", title: "Основне", Icon: Image },
  { id: "attributes", title: "Характеристики", Icon: ListFilter },
  { id: "prices", title: "Ціни та канали", Icon: Wallet },
  { id: "marketplace", title: "Маркетплейс-поля", Icon: Globe },
] as const;
type Tab = (typeof tabs)[number]["id"];
type Stored = {
  form: CardInput;
  rows: AttributeRow[];
  version: number | null;
  removeOriginal: boolean;
  pending: PendingMagic | null;
};

function getMarketplaceIcon(code: string) {
  const icons: Record<string, string> = {
    prom: "🔷",
    rozetka: "🟢",
    allo: "🟠",
    shopify: "🛍️",
    foxtrot: "🦊",
  };
  return icons[code] || "📦";
}

function getMarketplaceLabel(code: string) {
  const labels: Record<string, string> = {
    prom: "Prom.ua",
    rozetka: "Rozetka",
    allo: "Allo",
    shopify: "Shopify",
    foxtrot: "Foxtrot",
  };
  return labels[code] || code;
}

function getReadinessColor(status: MarketplaceReadiness["status"]) {
  switch (status) {
    case "ready":
      return "bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400 border-emerald-200 dark:border-emerald-800";
    case "missing_fields":
      return "bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400 border-amber-200 dark:border-amber-800";
    case "invalid":
      return "bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-400 border-red-200 dark:border-red-800";
    case "not_enabled":
      return "bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700";
  }
}

function getReadinessIcon(status: MarketplaceReadiness["status"]) {
  switch (status) {
    case "ready":
      return <CheckCircle size={14} className="text-emerald-600 dark:text-emerald-400" />;
    case "missing_fields":
      return <AlertCircle size={14} className="text-amber-600 dark:text-amber-400" />;
    case "invalid":
      return <AlertCircle size={14} className="text-red-600 dark:text-red-400" />;
    case "not_enabled":
      return <MinusCircle size={14} className="text-slate-400 dark:text-slate-500" />;
  }
}

function getReadinessLabel(status: MarketplaceReadiness["status"]) {
  switch (status) {
    case "ready":
      return "Готово";
    case "missing_fields":
      return "Немає полів";
    case "invalid":
      return "Помилка";
    case "not_enabled":
      return "Вимкнено";
  }
}

export function ProductEditor({
  user,
  workspace,
  initialCard,
  onClose,
  onSaved,
}: {
  user: User;
  workspace: Workspace;
  initialCard?: Card;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<CardInput>(() =>
    initialCard ? cardInput(initialCard) : emptyCard(),
  );
  const [rows, setRows] = useState<AttributeRow[]>(() =>
    attributeRows(initialCard?.attributes || {}),
  );
  const [version, setVersion] = useState<number | null>(
    initialCard?.version || null,
  );
  const [removeOriginal, setRemoveOriginal] = useState(false);
  const [tab, setTab] = useState<Tab>("main");
  const [language, setLanguage] = useState<"uk" | "ru">("uk");
  const [hydrated, setHydrated] = useState(false);
  const [busy, setBusy] = useState(false);
  const saveLock = useRef(false);
  const [uploading, setUploading] = useState(false);
  const [tickets, setTickets] = useState<Tickets | null>(null);
  const [pending, setPending] = useState<PendingMagic | null>(null);
  const [submittingAi, setSubmittingAi] = useState(false);
  const [aiStatus, setAiStatus] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [storageError, setStorageError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [chosenAsset, setChosenAsset] = useState<string | undefined>(undefined);
  const [validation, setValidation] = useState<ValidationResult | null>(null);
  const persistQueue = useRef(Promise.resolve());
  const state = useRef<Stored | null>(null);
  const applied = useRef("");
  const formRef = useRef<HTMLFormElement>(null);
  const tabId = useId();
  const key = draftKey(
    user.id,
    workspace.id,
    initialCard?.id || "new",
    "editor-v4",
  );
  const original =
    !removeOriginal &&
    initialCard?.image_url?.includes(`/products/${initialCard.id}/image`)
      ? initialCard.image_url
      : null;
  const selectedAsset =
    chosenAsset === ""
      ? null
      : (chosenAsset &&
          form.image_urls.some(
            (url) => assetId(url, workspace.id) === chosenAsset,
          )
            ? chosenAsset
            : form.image_urls
                .map((url) => assetId(url, workspace.id))
                .find(Boolean)) || null;
  const locked = busy || uploading || submittingAi || !!pending || !hydrated;

  function patch(values: Partial<CardInput>) {
    setForm((previous) => ({ ...previous, ...values }));
  }

  async function refreshTickets() {
    try {
      setTickets(await getTickets(workspace.id));
    } catch (cause) {
      setError(cause);
    }
  }

  function runValidation() {
    if (!form.category) {
      setValidation(null);
      return;
    }
    const payload = {
      ...form,
      attributes: parseAttributes(rows),
    };
    const marketplaceReadiness: Record<string, MarketplaceReadiness> = {};
    const enabledMarketplaces = Object.entries(form.marketplaces || {}).filter(
      ([, v]) => v
    );
    for (const [mp] of enabledMarketplaces) {
      marketplaceReadiness[mp] = getMarketplaceReadiness(form.category, mp, payload);
    }
    setValidation({
      valid: true,
      errors: [],
      warnings: [],
      marketplace_readiness: marketplaceReadiness,
    });
  }

  useEffect(() => {
    runValidation();
  }, [form.category, form.marketplaces, rows]);

  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    (async () => {
      let stored: Stored | undefined;
      try {
        stored = await readDraft<Stored>(key);
        if (!stored && !initialCard) {
          const legacy = await readDraft<CardInput>(
            draftKey(user.id, workspace.id, "new", "form"),
          );
          if (legacy)
            stored = {
              form: { ...emptyCard(), ...legacy },
              rows: attributeRows(legacy.attributes),
              version: null,
              removeOriginal: false,
              pending: null,
            };
        }
      } catch {
        if (alive)
          setStorageError(
            "Браузер не дозволив відновити чернетку. Зберігайте зміни перед закриттям.",
          );
      }
      let current = initialCard;
      if (initialCard) {
        try {
          current = await request<Card>(
            workspacePath(workspace.id, `/products/${initialCard.id}`),
            { signal: controller.signal },
          );
        } catch (cause) {
          if (alive) setError(cause);
        }
      }
      if (!alive) return;
      if (stored?.form) {
        setForm({ ...emptyCard(), ...stored.form });
        setRows(stored.rows || attributeRows(stored.form.attributes));
        setVersion(stored.version);
        setRemoveOriginal(stored.removeOriginal);
        setPending(stored.pending);
        setConflict(!!current && stored.version !== current.version);
      } else if (current) {
        setForm(cardInput(current));
        setRows(attributeRows(current.attributes));
        setVersion(current.version);
      }
      setHydrated(true);
    })();
    getTickets(workspace.id, controller.signal)
      .then(setTickets)
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [key]);

  useEffect(() => {
    if (!hydrated) return;
    const snapshot = { form, rows, version, removeOriginal, pending };
    state.current = snapshot;
    persistQueue.current = persistQueue.current
      .catch(() => {})
      .then(() => writeDraft(key, snapshot))
      .catch(() => {
        setStorageError(
          "Не вдалося зберегти локальну чернетку. Збережіть товар перед закриттям.",
        );
      });
  }, [hydrated, key, form, rows, version, removeOriginal, pending]);

  function accept(action: MagicAction) {
    if (
      action.status === "succeeded" &&
      action.result &&
      applied.current !== action.id
    ) {
      applied.current = action.id;
      setForm(action.result.product);
      setRows(attributeRows(action.result.product.attributes));
      setWarnings(action.result.warnings);
      setPending(null);
      setAiStatus("");
      setError(null);
      toast.success(
        "AI заповнив картку. Перевірте чотири вкладки і збережіть товар",
      );
      void refreshTickets();
    } else if (["failed", "cancelled"].includes(action.status)) {
      setPending(null);
      setAiStatus("");
      setError(new Error(action.message));
      void refreshTickets();
    } else {
      setAiStatus(
        action.status === "queued"
          ? "AI-дія в черзі. Один квиток зарезервовано"
          : action.status === "awaiting_unlock"
            ? "Результат чекає підтвердження Boss"
            : "AI аналізує фото…",
      );
      setPending((previous) =>
        previous && previous.id !== action.id
          ? { ...previous, id: action.id, uncertain: false }
          : previous,
      );
    }
  }

  const acceptRef = useRef(accept);
  acceptRef.current = accept;

  useEffect(() => {
    if (!pending || !hydrated || pending.uncertain) return;
    const controller = new AbortController();
    let timer = 0;
    let failures = 0;
    const check = async () => {
      try {
        const action = await getMagic(workspace.id, pending, controller.signal);
        if (controller.signal.aborted) return;
        failures = 0;
        acceptRef.current(action);
        if (["succeeded", "failed", "cancelled"].includes(action.status))
          return;
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (++failures >= 5) {
          setPending((previous) =>
            previous ? { ...previous, uncertain: true } : previous,
          );
          setError(
            new Error(
              "Зв’язок із AI-дією втрачено. Перевірте стан або повторіть той самий запит; другий квиток не спишеться.",
            ),
          );
          return;
        }
      }
      if (!controller.signal.aborted) timer = window.setTimeout(check, 1000);
    };
    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [
    pending?.payload.request_key,
    pending?.id,
    pending?.uncertain,
    hydrated,
    workspace.id,
  ]);

  async function runMagic(retry = false) {
    if (submittingAi || busy || uploading || (!retry && pending)) return;
    setError(null);
    setSubmittingAi(true);
    try {
      const snapshot = { ...form, attributes: parseAttributes(rows) };
      const next: PendingMagic =
        retry && pending
          ? { ...pending, uncertain: false }
          : {
              payload: {
                request_key: crypto.randomUUID(),
                draft: snapshot,
                asset_id: selectedAsset,
                card_id: initialCard?.id || null,
                version,
              },
            };
      await persistQueue.current;
      await writeDraft(key, {
        form,
        rows,
        version,
        removeOriginal,
        pending: next,
      });
      setPending(next);
      setAiStatus("Передаємо фото AI…");
      const action = await startMagic(workspace.id, next.payload);
      acceptRef.current(action);
      await refreshTickets();
    } catch (cause) {
      setError(cause);
      if (cause instanceof ApiError && cause.status > 0 && cause.status < 500)
        setPending(null);
      else
        setPending((previous) =>
          previous ? { ...previous, uncertain: true } : previous,
        );
    } finally {
      setSubmittingAi(false);
    }
  }

  async function stopAi() {
    if (!pending?.id) return;
    setSubmittingAi(true);
    try {
      accept(await cancelMagic(workspace.id, pending.id));
    } catch (cause) {
      setError(cause);
    } finally {
      setSubmittingAi(false);
    }
  }

  async function reloadCurrent() {
    if (
      !initialCard ||
      !window.confirm(
        "Завантажити поточну картку з сервера? Незбережені зміни цієї форми буде замінено.",
      )
    )
      return;
    try {
      const current = await request<Card>(
        workspacePath(workspace.id, `/products/${initialCard.id}`),
      );
      setForm(cardInput(current));
      setRows(attributeRows(current.attributes));
      setVersion(current.version);
      setRemoveOriginal(false);
      setConflict(false);
      setError(null);
    } catch (cause) {
      setError(cause);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (locked || saveLock.current) return;
    setError(null);
    saveLock.current = true;
    setBusy(true);
    try {
      const input = {
        ...form,
        attributes: parseAttributes(rows),
        price: form.price?.replace(",", ".") || null,
      };
      for (const field of [
        "height_cm",
        "width_cm",
        "length_cm",
        "weight_kg",
      ] as const)
        input[field] = input[field]?.replace(",", ".") || null;
      validateEditor(input);
      await request(
        workspacePath(
          workspace.id,
          initialCard ? `/products/${initialCard.id}` : "/products",
        ),
        json(
          initialCard ? "PUT" : "POST",
          initialCard
            ? { ...input, version, remove_original_image: removeOriginal }
            : input,
        ),
      );
      try {
        await persistQueue.current;
        await deleteDraft(key);
        if (!initialCard)
          await deleteDraft(draftKey(user.id, workspace.id, "new", "form"));
      } catch {
        toast.error(
          "Товар збережено на сервері, але локальну чернетку не вдалося очистити",
        );
      }
      toast.success(
        initialCard
          ? "Картку оновлено. Потрібна перевірка перед експортом"
          : "Товар додано до каталогу",
      );
      onSaved();
    } catch (cause) {
      setError(cause);
      if (cause instanceof ApiError && cause.status === 409 && initialCard)
        setConflict(true);
    } finally {
      saveLock.current = false;
      setBusy(false);
    }
  }

  function description(html: string, text: string) {
    patch({
      translations: {
        ...form.translations,
        [language]: {
          title:
            language === "uk" ? form.title : form.translations?.ru?.title || "",
          description: html,
        },
      },
      ...(language === "uk" ? { description: text } : {}),
    });
  }

  const translation = form.translations?.[language];
  const schema = form.category ? getCategorySchema(form.category) : null;
  const allCategories = getAllCategories();

  return (
    <Modal
      title={initialCard ? "Редагування товару" : "Новий товар"}
      onClose={onClose}
      busy={
        busy ||
        uploading ||
        submittingAi ||
        (!!pending && !pending.uncertain) ||
        !hydrated
      }
      extraWide
    >
      {!hydrated ? (
        <div className="py-10 flex gap-3 justify-center text-muted">
          <Spinner /> Відновлюємо вашу чернетку…
        </div>
      ) : (
        <form
          ref={formRef}
          onSubmit={submit}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
              event.preventDefault();
              if (!locked) formRef.current?.requestSubmit();
            }
          }}
        >
          <div className="rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-100 dark:border-emerald-900 p-4 flex flex-wrap gap-4 items-center justify-between mb-5">
            <div>
              <p className="font-semibold text-sm">
                Одна картка. Чотири кроки до публікації.
              </p>
              <p className="text-xs text-muted mt-1">
                {tickets
                  ? `${tickets.remaining} AI-квитків доступно · 1 дія = 1 квиток`
                  : "Перевіряємо баланс AI…"}
              </p>
            </div>
            <button
              type="button"
              className="btn-primary"
              disabled={
                locked ||
                !tickets?.ready ||
                !tickets.remaining ||
                (!selectedAsset && !original)
              }
              onClick={() => void runMagic()}
            >
              <Sparkles size={16} /> AI Magic · 1 квиток
            </button>
          </div>
          {tickets && !tickets.ready && (
            <Notice severity="info" className="mb-4">
              {tickets.message}
              <button
                type="button"
                className="underline ml-2"
                disabled={locked}
                onClick={() => {
                  onClose();
                  location.hash = "integrations";
                }}
              >
                Підключити OpenRouter API
              </button>
            </Notice>
          )}
          {tickets && tickets.remaining === 0 && (
            <Notice severity="warning" className="mb-4">
              {renewalMessage(
                "AI-квитки вичерпано. Продовжуйте редагувати вручну безкоштовно.",
                tickets.renew_at,
              )}
              {tickets.can_order && (
                <button
                  type="button"
                  className="underline ml-2"
                  disabled={locked}
                  onClick={() => {
                    onClose();
                    location.hash = "settings";
                  }}
                >
                  Пакети квитків у налаштуваннях
                </button>
              )}
            </Notice>
          )}
          {!!error && (
            <Notice
              severity={error instanceof ApiError ? error.severity : "warning"}
              className="mb-4"
            >
              {renewalMessage(
                error instanceof Error
                  ? error.message
                  : "Не вдалося виконати дію",
                error instanceof ApiError ? error.metadata.renew_at : null,
              )}
            </Notice>
          )}
          {conflict && (
            <Notice severity="warning" className="mb-4">
              На сервері є новіша версія товару. Вашу чернетку збережено.
              <button
                type="button"
                className="underline ml-2"
                disabled={locked}
                onClick={() => void reloadCurrent()}
              >
                Завантажити актуальну картку
              </button>
            </Notice>
          )}
          {storageError && (
            <Notice severity="warning" className="mb-4">
              {storageError}
            </Notice>
          )}
          {pending && (
            <div
              className="rounded-xl border border-emerald-200 dark:border-emerald-800 p-4 mb-4 text-sm flex flex-wrap items-center gap-3"
              role="status"
            >
              <Spinner />
              <span className="flex-1">
                {aiStatus || "Перевіряємо AI-дію…"}
              </span>
              {pending.uncertain && (
                <button
                  className="btn-secondary text-xs"
                  type="button"
                  disabled={submittingAi}
                  onClick={() => void runMagic(true)}
                >
                  <RefreshCw size={14} /> Відновити той самий запит
                </button>
              )}
              {pending.id && (
                <button
                  className="text-xs underline"
                  type="button"
                  disabled={submittingAi}
                  onClick={() => void stopAi()}
                >
                  Скасувати AI
                </button>
              )}
            </div>
          )}
          {!!warnings.length && (
            <Notice severity="warning" className="mb-4">
              <ul className="list-disc pl-4">
                {warnings.map((warning, index) => (
                  <li key={index}>{warning}</li>
                ))}
              </ul>
            </Notice>
          )}
          <div
            role="tablist"
            aria-label="Вкладки редактора товару"
            className="editor-tabs"
          >
            {tabs.map(({ id, title, Icon }, index) => (
              <button
                type="button"
                role="tab"
                key={id}
                id={`${tabId}-${id}`}
                aria-controls={`${tabId}-panel`}
                aria-selected={tab === id}
                tabIndex={tab === id ? 0 : -1}
                className={tab === id ? "active" : ""}
                onClick={() => setTab(id)}
                onKeyDown={(event) => {
                  if (
                    ["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                      event.key,
                    )
                  ) {
                    event.preventDefault();
                    const next =
                      event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? 3
                          : (index +
                              (event.key === "ArrowRight" ? 1 : -1) +
                              4) %
                            4;
                    setTab(tabs[next].id);
                    document
                      .getElementById(`${tabId}-${tabs[next].id}`)
                      ?.focus();
                  }
                }}
              >
                <Icon size={15} />
                {title}
              </button>
            ))}
          </div>
          <div
            role="tabpanel"
            id={`${tabId}-panel`}
            aria-labelledby={`${tabId}-${tab}`}
            className="py-6 min-h-72"
          >
            {tab === "main" && (
              <div className="grid md:grid-cols-2 gap-7">
                <div className="space-y-4">
                  <div className="grid grid-cols-2 gap-3">
                    {[
                      ["sku", "Артикул"],
                      ["barcode", "Штрихкод"],
                    ].map(([field, label]) => (
                      <label key={field} className="field-label">
                        {label}
                        <input
                          className="input"
                          value={String(form[field as "sku" | "barcode"])}
                          disabled={locked}
                          maxLength={100}
                          onChange={(event) =>
                            patch({ [field]: event.target.value })
                          }
                        />
                      </label>
                    ))}
                  </div>
                  <label className="field-label">
                    Назва товару
                    <input
                      className="input"
                      aria-label="Назва товару"
                      maxLength={60}
                      value={form.title}
                      disabled={locked}
                      onChange={(event) =>
                        patch({
                          title: event.target.value,
                          translations: {
                            ...form.translations,
                            uk: {
                              title: event.target.value,
                              description:
                                form.translations?.uk?.description ||
                                plainToHtml(form.description),
                            },
                          },
                        })
                      }
                    />
                    <span className="text-[10px] text-muted text-right">
                      {form.title.length} / 60
                    </span>
                  </label>
                  <label className="field-label">
                    Категорія
                    <input
                      className="input"
                      list={`${tabId}-categories`}
                      maxLength={150}
                      value={form.category}
                      disabled={locked}
                      onChange={(event) =>
                        patch({ category: event.target.value })
                      }
                    />
                    <datalist id={`${tabId}-categories`}>
                      {allCategories.map((value) => (
                        <option key={value} value={value} />
                      ))}
                    </datalist>
                    {schema && (
                      <p className="text-xs text-muted mt-1 flex items-center gap-1">
                        <span role="img" aria-label="icon">
                          {schema.icon}
                        </span>
                        Схема: <strong>{schema.category}</strong> v{schema.version} ·
                        атрибутів: {Object.keys(getCategoryAttributes(schema)).length}
                      </p>
                    )}
                  </label>
                  <label className="field-label">
                    Примітки
                    <textarea
                      className="input min-h-24"
                      value={form.notes}
                      disabled={locked}
                      maxLength={2000}
                      onChange={(event) => patch({ notes: event.target.value })}
                    />
                  </label>
                  <p className="text-xs text-muted">
                    Артикул зберігається як текст. AI не змінює ваш SKU, канали
                    публікації та введену ціну.
                  </p>
                </div>
                <PhotoEditor
                  workspaceId={workspace.id}
                  urls={form.image_urls}
                  original={original}
                  selectedAsset={selectedAsset}
                  onChoose={(id) => setChosenAsset(id || "")}
                  onChange={(urls) => patch({ image_urls: urls })}
                  onRemoveOriginal={() => setRemoveOriginal(true)}
                  disabled={busy || !!pending || submittingAi}
                  onBusy={setUploading}
                />
              </div>
            )}
            {tab === "attributes" && (
              <div className="space-y-7">
                <AttributeEditor
                  rows={rows}
                  onChange={setRows}
                  category={form.category}
                  disabled={locked}
                  schema={schema}
                />
                <div className="border-t border-slate-200 dark:border-slate-800 pt-5">
                  <h3 className="font-semibold text-sm mb-3">
                    Габарити та вага
                  </h3>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {(
                      [
                        ["height_cm", "Висота, см"],
                        ["width_cm", "Ширина, см"],
                        ["length_cm", "Довжина, см"],
                        ["weight_kg", "Вага, кг"],
                      ] as const
                    ).map(([field, label]) => (
                      <label key={field} className="field-label">
                        {label}
                        <input
                          className="input"
                          inputMode="decimal"
                          value={form[field] ?? ""}
                          disabled={locked}
                          onChange={(event) =>
                            patch({ [field]: event.target.value || null })
                          }
                        />
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            )}
            {tab === "prices" && (
              <div className="space-y-7">
                <div className="grid sm:grid-cols-2 gap-4 max-w-lg">
                  <label className="field-label">
                    Ціна
                    <input
                      className="input"
                      inputMode="decimal"
                      value={form.price ?? ""}
                      disabled={locked}
                      onChange={(event) =>
                        patch({ price: event.target.value || null })
                      }
                    />
                  </label>
                  <label className="field-label">
                    Валюта
                    <select
                      className="input"
                      value={form.currency}
                      disabled={locked}
                      onChange={(event) =>
                        patch({ currency: event.target.value })
                      }
                    >
                      {[
                        ...new Set(["UAH", "EUR", "USD", "PLN", form.currency]),
                      ].map((currency) => (
                        <option key={currency}>{currency}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <div>
                  <h3 className="font-semibold text-sm">Маркетплейси</h3>
                  <p className="text-xs text-muted mt-2 mb-4">
                    Позначте канали для цієї картки. Експорт підтверджується
                    окремо в боковому меню.
                  </p>
                  <div className="grid sm:grid-cols-3 gap-3">
                    {[
                      ...new Set([
                        "prom",
                        "rozetka",
                        "allo",
                        "foxtrot",
                        "shopify",
                        ...Object.keys(form.marketplaces || {}),
                      ]),
                    ].map((code) => (
                      <label
                        key={code}
                        className="panel p-4 flex gap-3 items-center text-sm"
                      >
                        <input
                          type="checkbox"
                          checked={form.marketplaces?.[code] ?? false}
                          disabled={locked}
                          onChange={(event) =>
                            patch({
                              marketplaces: {
                                ...form.marketplaces,
                                [code]: event.target.checked,
                              },
                            })
                          }
                        />
                        <span className="flex items-center gap-2">
                          <span role="img" aria-label="icon">
                            {getMarketplaceIcon(code)}
                          </span>
                          {getMarketplaceLabel(code)}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            )}
            {tab === "marketplace" && (
              <div className="space-y-6">
                {form.category && schema ? (
                  <>
                    <div className="rounded-xl border border-brand-200 dark:border-brand-800 bg-brand-50/50 dark:bg-brand-950/20 p-4">
                      <div className="flex items-center gap-2 mb-2">
                        <span role="img" aria-label="icon" className="text-xl">
                          {schema.icon}
                        </span>
                        <h3 className="font-semibold">
                          Категорія: {schema.category} v{schema.version}
                        </h3>
                      </div>
                      <p className="text-xs text-muted">
                        Обов’язкові поля для вибраних маркетплейсів. Зелені чіпи —
                        готові до експорту, жовті — не вистачає полів, червоні —
                        помилки валідації, сірі — маркетплейс не увімкнено.
                      </p>
                    </div>
                    <div className="space-y-4">
                      {[
                        "prom",
                        "rozetka",
                        "foxtrot",
                        "shopify",
                        "allo",
                      ].map((mp) => {
                        const enabled = form.marketplaces?.[mp] ?? false;
                        const readiness = validation?.marketplace_readiness?.[mp] || {
                          status: "not_enabled" as const,
                          missing_fields: [],
                          invalid_fields: [],
                        };
                        const mpConfig = schema.marketplaceMap[mp];
                        return (
                          <div
                            key={mp}
                            className={`rounded-xl border p-4 transition-colors ${
                              enabled
                                ? "border-brand-300 dark:border-brand-700 bg-brand-50/30 dark:bg-brand-950/10"
                                : "border-slate-200 dark:border-slate-700 bg-slate-50/30 dark:bg-slate-900/30 opacity-60"
                            }`}
                          >
                            <div className="flex items-center gap-3 mb-3">
                              <input
                                type="checkbox"
                                checked={enabled}
                                disabled={locked}
                                onChange={(event) =>
                                  patch({
                                    marketplaces: {
                                      ...form.marketplaces,
                                      [mp]: event.target.checked,
                                    },
                                  })
                                }
                                className="w-5 h-5"
                              />
                              <span className="flex items-center gap-2">
                                <span role="img" aria-label="icon" className="text-xl">
                                  {getMarketplaceIcon(mp)}
                                </span>
                                <strong>{getMarketplaceLabel(mp)}</strong>
                              </span>
                              <span
                                className={`ml-auto px-2 py-0.5 rounded-full text-[10px] font-medium border ${
                                  getReadinessColor(readiness.status)
                                }`}
                              >
                                {getReadinessIcon(readiness.status)}
                                {getReadinessLabel(readiness.status)}
                              </span>
                            </div>
                            {enabled && mpConfig && (
                              <div className="grid sm:grid-cols-2 gap-2 text-xs">
                                {mpConfig.required_fields.map((field) => {
                                  const value = field
                                    .split(".")
                                    .reduce((obj: any, key) => obj?.[key], {
                                      ...form,
                                      attributes: parseAttributes(rows),
                                    });
                                  const isMissing =
                                    value === undefined ||
                                    value === null ||
                                    value === "";
                                  return (
                                    <div
                                      key={field}
                                      className={`flex items-center gap-2 p-2 rounded ${
                                        isMissing
                                          ? "bg-amber-50 dark:bg-amber-900/20"
                                          : "bg-emerald-50 dark:bg-emerald-900/20"
                                      }`}
                                    >
                                      {isMissing ? (
                                        <AlertCircle
                                          size={12}
                                          className="text-amber-600 dark:text-amber-400"
                                        />
                                      ) : (
                                        <CheckCircle
                                          size={12}
                                          className="text-emerald-600 dark:text-emerald-400"
                                        />
                                      )}
                                      <span className="font-mono text-[10px]">
                                        {field}
                                      </span>
                                      <span className="text-muted flex-1 truncate">
                                        {isMissing
                                          ? "Не заповнено"
                                          : String(value).slice(0, 50)}
                                      </span>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <SeoTags
                      value={form.seo_tags || []}
                      onChange={(tags) => patch({ seo_tags: tags })}
                      disabled={locked}
                    />
                  </>
                ) : (
                  <div className="text-center py-12 text-muted">
                    <Globe size={48} className="mx-auto mb-4 opacity-30" />
                    <p className="font-medium">Оберіть категорію на вкладці «Основне»</p>
                    <p className="text-sm mt-1">
                      Це розблокує перевірку полів для маркетплейсів
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
          <footer className="editor-footer">
            <p className="text-xs text-muted">
              Ручне редагування безкоштовне · чернетка зберігається у браузері
            </p>
            <button className="btn-primary" disabled={locked || conflict}>
              {busy ? <Spinner /> : <Check size={16} />} Зберегти товар
            </button>
          </footer>
        </form>
      )}
    </Modal>
  );
}
