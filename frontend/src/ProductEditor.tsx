import { useEffect, useId, useRef, useState, type FormEvent, type SetStateAction } from "react";
import {
  Check,
  Image,
  ListFilter,
  Tag,
  Sparkles,
  RefreshCw,
  Globe,
  AlertCircle,
  CheckCircle,
  MinusCircle,
  Undo2,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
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
  type ValidationIssue,
  type MarketplaceId,
  type Product,
  type ListingOverride,
  MARKETPLACE_IDS,
} from "./types";
import {
  getCategorySchema,
  getCategoryAttributes,
  getMarketplaceReadiness,
} from "./categorySchemas";
import { mergeCategoryAttributes } from "./categoryAttributes";
import { indexProductPhotos, removeCachedPhotos } from "./imageStorageService";
import { calculateProductMetrics } from "./financeUtils";
import { productBrand } from "./pcmProduct";
import { validateProductForMarketplaces } from "./validateProductForMarketplaces";
import { ValidationIssues } from "./ValidationIssues";
import { restrictedAction, usePermissions } from "./usePermissions";
import { persistProduct } from "./productStorageService";
import { latestSyncResults, syncStatusLabels } from "./marketplaceSyncService";
import {
  aiCategories, applyAutofillToDraft, autoFixValidationIssues, autofillAttributesOnly, autofillFullProduct,
  categorizeProduct, describeProductImages, generateDescriptionOnly, generateTitlesOnly, makeAutofillOptions,
  imageForOpenRouter, mergeAutofill, normalizeAutofillResult, optimizeMarketplacesOnly, productFromDraft,
  recognizeProductPhoto, translateDescriptionToUkrainian,
} from "./aiAutofillOrchestrator";
import { AI_TONES } from "./openRouterConfigService";
import { useProductAutofill } from "./useProductAutofill";
import type { AIProductSuggestion, AIToneOfVoice, OpenRouterConnection } from "./types/openrouter";

const tabs = [
  { id: "basic", title: "Основне", Icon: Tag },
  { id: "attributes", title: "Характеристики", Icon: ListFilter },
  { id: "marketplaces", title: "Маркетплейси", Icon: Globe },
  { id: "images", title: "Фото", Icon: Image },
] as const;
export type ProductEditorTab = (typeof tabs)[number]["id"];
type Stored = {
  form: CardInput;
  rows: AttributeRow[];
  version: number | null;
  removeOriginal: boolean;
  pending: PendingMagic | null;
};

function AiButton({ children, disabled, busy, onClick }: {
  children: string; disabled: boolean; busy: boolean; onClick: () => void;
}) {
  return <button type="button" className="btn-secondary min-w-0 whitespace-normal text-left text-xs"
    disabled={disabled || busy} title={disabled ? restrictedAction : undefined} onClick={onClick}>
    <Sparkles size={14} className="shrink-0" aria-hidden="true" /> {children}
  </button>;
}

function editorSnapshot(form: CardInput, rows: AttributeRow[], removeOriginal: boolean) {
  const translations = Object.fromEntries(Object.entries(form.translations || {}).filter(([, value]) =>
    value.title.trim() || value.description.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim(),
  ));
  return JSON.stringify({
    form: { ...form, translations },
    attributes: rows.filter((row) => !row.suggested || row.value).map(({ key, type, value }) => ({ key, type, value })),
    removeOriginal,
  });
}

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
    monomarket: "Monomarket",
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
  initialTab = "basic",
  initialIssue,
}: {
  user: User;
  workspace: Workspace;
  initialCard?: Card;
  onClose: () => void;
  onSaved: (card: Card) => void;
  initialTab?: ProductEditorTab;
  initialIssue?: ValidationIssue;
}) {
  const [{ form, rows }, setDraft] = useState(() => ({
    form: initialCard ? cardInput(initialCard) : emptyCard(),
    rows: attributeRows(initialCard?.attributes || {}),
  }));
  const setForm = (next: SetStateAction<CardInput>) => setDraft((draft) => ({
    ...draft, form: typeof next === "function" ? next(draft.form) : next,
  }));
  const setRows = (next: SetStateAction<AttributeRow[]>) => setDraft((draft) => ({
    ...draft, rows: typeof next === "function" ? next(draft.rows) : next,
  }));
  const initialSnapshot = useRef("");
  const [version, setVersion] = useState<number | null>(
    initialCard?.version || null,
  );
  const [removeOriginal, setRemoveOriginal] = useState(false);
  const [tab, setTab] = useState<ProductEditorTab>(initialTab);
  const [focusIssue, setFocusIssue] = useState(initialIssue);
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
  const navigate = useNavigate();
  const preAiSnapshotRef = useRef<{ form: CardInput; rows: AttributeRow[] } | null>(null);
  const [canUndoAi, setCanUndoAi] = useState(false);
  const [titleOptions, setTitleOptions] = useState<Array<{ label: string; title: string }>>([]);
  const [toneOverride, setToneOverride] = useState<AIToneOfVoice | null>(null);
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
  const permissions = usePermissions(workspace);
  const ai = useProductAutofill(busy || uploading || submittingAi || !!pending || !hydrated || !permissions.canEditContent);
  const locked = busy || uploading || submittingAi || ai.busy || !!pending || !hydrated;
  const contentDisabled = locked || !permissions.canEditContent;
  const pricingDisabled = locked || !permissions.canEditPricingAndCost;
  const stockOnly = !permissions.canEditContent && permissions.canEditStockOnly;
  const metrics = calculateProductMetrics(
    Number(form.price?.replace(",", ".")),
    form.cost_price ? Number(form.cost_price.replace(",", ".")) : null,
  );
  const issues = validateProductForMarketplaces({
    ...form,
    attributes: rows.map((row) => ({ id: row.id, name: row.key, value: row.value })),
    brand: productBrand(Object.fromEntries(rows.map(({ key, value }) => [key, value]))),
    price: Number(form.price?.replace(",", ".")),
    images: [...form.image_urls, original].filter((url): url is string => !!url).map((url, order) => ({
      id: url, fileName: "", order, url, isMain: order === 0,
    })),
  });
  const aiIssues = [...issues];
  if (!form.category.trim()) aiIssues.push({
    code: "MISSING_CATEGORY", message: "Вкажіть категорію товару", marketplace: "general",
    targetTab: "basic", fieldSelector: '[data-field="category"]',
  });
  const missingAttributes = new Set(Object.values(validation?.marketplace_readiness || {}).flatMap(({ missing_fields, invalid_fields }) =>
    [...missing_fields, ...invalid_fields].filter((field) => field.startsWith("attributes.")).map((field) => field.slice(11)),
  ));
  for (const name of missingAttributes) aiIssues.push({
    code: "ATTRIBUTE:" + name, message: "Уточніть характеристику «" + name + "»", marketplace: "general",
    targetTab: "attributes", fieldSelector: '[data-field="attributes"]',
  });

  function saveAiSnapshot() {
    preAiSnapshotRef.current = structuredClone({ form, rows });
    setCanUndoAi(true);
  }

  function undoAi() {
    if (!preAiSnapshotRef.current || locked || !permissions.canEditContent) return;
    setDraft(preAiSnapshotRef.current);
    preAiSnapshotRef.current = null;
    setCanUndoAi(false);
    setTitleOptions([]);
    setWarnings([]);
    toast.success("Зміни ШІ скасовано");
  }

  const currentProduct = () => productFromDraft(form, rows, original, initialCard);

  function applyAi(suggestion: AIProductSuggestion, connection: OpenRouterConnection, overwrite: boolean, enableChannels = false, result?: Product) {
    const product = currentProduct();
    const options = makeAutofillOptions(connection, overwrite, permissions.canEditPricingAndCost);
    options.enableChannels = enableChannels && permissions.canEditPricingAndCost;
    const updated = result || mergeAutofill(product, suggestion, options);
    const next = applyAutofillToDraft(form, rows, product, updated, options);
    if (editorSnapshot(form, rows, removeOriginal) === editorSnapshot(next.form, next.rows, removeOriginal)) {
      toast("Немає полів для оновлення.");
      return updated;
    }
    saveAiSnapshot();
    setDraft(next);
    if (next.form.description !== form.description) setLanguage("uk");
    setWarnings(next.form.price !== form.price && suggestion.pricingRationale ? ["Орієнтовна ціна: " + suggestion.pricingRationale] : []);
    toast.success("Зміни ШІ додано до чернетки");
    return updated;
  }

  function setAiTitles(alternatives: AIProductSuggestion["alternativeTitles"], universal: string[] = []) {
    setTitleOptions([
      ...MARKETPLACE_IDS.map((id) => ({ label: "Для " + getMarketplaceLabel(id), title: alternatives[id] })),
      ...universal.map((value, index) => ({ label: "Варіант " + (index + 1), title: value })),
    ].filter((option) => option.title));
  }

  function openAiSettings() {
    onClose();
    navigate("/settings?section=openrouter");
  }

  function analyzeEditorPhoto() {
    void ai.run(async (options) => {
      const photo = form.image_urls.find((url) => selectedAsset && assetId(url, workspace.id) === selectedAsset)
        || (chosenAsset === "" ? original : form.image_urls[0] || original);
      if (!photo) throw new Error("Додайте фото товару перед розпізнаванням.");
      const image = await imageForOpenRouter(photo, options.signal);
      const response = await recognizeProductPhoto(currentProduct(), image, options);
      applyAi(response.value, options.connection, false);
      return response;
    });
  }

  function patch(values: Partial<CardInput>) {
    setForm((previous) => ({ ...previous, ...values }));
  }

  function changeTab(next: ProductEditorTab) {
    if (next === "attributes" && !ai.busy) setRows((current) => mergeCategoryAttributes(current, form.category));
    setTab(next);
  }

  function focusValidation(issue: ValidationIssue) {
    changeTab(issue.targetTab);
    setFocusIssue({ ...issue });
  }

  useEffect(() => {
    if (!hydrated || !focusIssue || focusIssue.targetTab !== tab) return;
    let field: HTMLElement | null | undefined;
    let clear: number | undefined;
    const timer = window.setTimeout(() => {
      field = formRef.current?.querySelector<HTMLElement>(focusIssue.fieldSelector);
      field?.scrollIntoView({ behavior: "smooth", block: "center" });
      field?.focus({ preventScroll: true });
      field?.classList.add("field-highlight");
      clear = window.setTimeout(() => field?.classList.remove("field-highlight"), 2000);
    }, 60);
    return () => { window.clearTimeout(timer); window.clearTimeout(clear); field?.classList.remove("field-highlight"); };
  }, [focusIssue, hydrated, tab]);

  function changeOverride(id: MarketplaceId, values: ListingOverride) {
    setForm((current) => ({
      ...current,
      marketplace_overrides: {
        ...current.marketplace_overrides,
        [id]: { ...current.marketplace_overrides?.[id], ...values },
      },
    }));
  }

  const isDirty = hydrated && editorSnapshot(form, rows, removeOriginal) !== initialSnapshot.current;

  function closeEditor() {
    if (isDirty && !window.confirm("У вас є незбережені зміни. Закрити редактор без збереження?")) return;
    onClose();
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
    let payload: CardInput;
    try {
      payload = { ...form, attributes: parseAttributes(rows) };
    } catch {
      setValidation(null);
      return;
    }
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
  }, [form, rows]);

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
      const currentForm = current ? cardInput(current) : emptyCard();
      const currentRows = attributeRows(current?.attributes || {});
      initialSnapshot.current = editorSnapshot(currentForm, currentRows, false);
      if (stored?.form) {
        setForm({ ...emptyCard(), ...stored.form });
        const restored = stored.rows || attributeRows(stored.form.attributes);
        setRows(initialTab === "attributes" ? mergeCategoryAttributes(restored, stored.form.category) : restored);
        setVersion(stored.version);
        setRemoveOriginal(stored.removeOriginal);
        setPending(stored.pending);
        setConflict(!!current && stored.version !== current.version);
      } else {
        setForm(currentForm);
        setRows(initialTab === "attributes" ? mergeCategoryAttributes(currentRows, currentForm.category) : currentRows);
        setVersion(current?.version ?? null);
      }
      setHydrated(true);
    })();
    if (permissions.canEditContent) void getTickets(workspace.id, controller.signal)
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
      saveAiSnapshot();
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
      initialSnapshot.current = editorSnapshot(cardInput(current), attributeRows(current.attributes), false);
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
    if (locked || saveLock.current || (!permissions.canEditContent && !stockOnly)) return;
    setError(null);
    saveLock.current = true;
    setBusy(true);
    try {
      const input = {
        ...form,
        attributes: parseAttributes(rows),
        price: form.price?.replace(",", ".") || null,
        cost_price: form.cost_price?.replace(",", ".") || null,
      };
      for (const field of [
        "height_cm",
        "width_cm",
        "length_cm",
        "weight_kg",
      ] as const)
        input[field] = input[field]?.replace(",", ".") || null;
      if (!stockOnly) validateEditor(input);
      const result = stockOnly && initialCard
        ? { card: await request<Card>(workspacePath(workspace.id, `/products/${initialCard.id}/stock`),
          json("PATCH", { stock: form.stock ?? 0, version })), queued: false }
        : await persistProduct(
          { workspaceId: workspace.id, userId: user.id, role: workspace.role },
          input, initialCard, version ?? undefined, removeOriginal,
        );
      const { card: saved, queued } = result;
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
        queued ? "Збережено на цьому пристрої. Зміни надішлються після відновлення зв’язку." : initialCard
          ? "Картку оновлено. Потрібна перевірка перед експортом"
          : "Товар додано до каталогу",
      );
      const previousImages = initialCard?.image_urls || [];
      if (!queued) void removeCachedPhotos(previousImages.filter((url) => !saved.image_urls.includes(url)));
      void indexProductPhotos(saved.id, saved.image_urls, initialCard?.id || "draft");
      onSaved(saved);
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
  const allCategories = aiCategories;
  const syncResults = initialCard ? latestSyncResults(workspace.id, initialCard.id, initialCard.version) : null;
  const aiButton = { disabled: !permissions.canEditContent, busy: locked || ai.loading };

  return (
    <Modal
      title={initialCard ? "Редагування товару" : "Новий товар"}
      onClose={closeEditor}
      busy={
        busy ||
        uploading ||
        submittingAi ||
        ai.busy ||
        (!!pending && !pending.uncertain) ||
        !hydrated
      }
      extraWide
      fullScreenOnMobile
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
          <section className="rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-100 dark:border-emerald-900 p-3 sm:p-4 space-y-3 mb-5" aria-label="ШІ-помічник картки">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn-primary whitespace-normal text-left" disabled={aiButton.disabled || aiButton.busy}
                title={aiButton.disabled ? restrictedAction : undefined} onClick={() => void ai.run(async (options) => {
                  const product = currentProduct();
                  if (!(product.title || product.sku).trim()) throw new Error("Введіть назву або артикул товару для автозаповнення.");
                  const { aiResult, updatedProduct } = await autofillFullProduct(product, {
                    ...options, merge: makeAutofillOptions(options.connection, true, permissions.canEditPricingAndCost),
                  });
                  applyAi(aiResult, options.connection, true, true, updatedProduct);
                  setAiTitles(aiResult.alternativeTitles);
                  return aiResult;
                })}><Sparkles size={16} className="shrink-0" /> AI Автозаповнити всю картку</button>
              {!!aiIssues.length && <AiButton {...aiButton} onClick={() => void ai.run(async (options) => {
                const response = await autoFixValidationIssues(currentProduct(), aiIssues, options);
                const updated = applyAi(response.value, options.connection, true);
                const unresolved = validateProductForMarketplaces(updated);
                if (unresolved.length) toast(unresolved.map(({ message }) => message).join(". "));
                return response;
              })}>Виправити помилки маркетплейсів</AiButton>}
              {canUndoAi && <button type="button" className="btn-secondary text-xs" disabled={contentDisabled} onClick={undoAi}><Undo2 size={15} /> Скасувати AI-зміни</button>}
            </div>
            {(ai.busy || ai.model || ai.ready && permissions.canEditContent) && <div role="status" className="flex flex-wrap items-center gap-2 break-all text-xs text-muted">
              {ai.busy && <><Spinner /> OpenRouter генерує картку…</>}
              <span className="chip">{ai.model || ai.config.selectedModel}</span>
              {ai.busy && <button type="button" className="underline" onClick={ai.cancel}>Зупинити генерацію</button>}
            </div>}
            {ai.missingKey && <Notice severity="info">
              Для генерації потрібен ключ OpenRouter.
              <button type="button" className="underline ml-2" onClick={openAiSettings}>Підключити OpenRouter у налаштуваннях →</button>
            </Notice>}
          </section>
          {permissions.canEditContent && tickets?.provider === "OpenRouter" && <div className="rounded-2xl border border-emerald-100 dark:border-emerald-900 p-3 flex flex-wrap gap-3 items-center justify-between mb-5">
            <div>
              <p className="font-semibold text-sm">
                Розпізнавання товару за фото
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
          </div>}
          {tickets?.provider === "OpenRouter" && !tickets.ready && !ai.ready && (selectedAsset || original || pending) && (
            <Notice severity="info" className="mb-4">
              {tickets.message}
              <button
                type="button"
                className="underline ml-2"
                disabled={locked}
                onClick={() => {
                  openAiSettings();
                }}
              >
                Підключити OpenRouter API
              </button>
            </Notice>
          )}
          {tickets?.provider === "OpenRouter" && tickets.remaining === 0 && (selectedAsset || original || pending) && (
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
                onClick={() => changeTab(id)}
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
                          ? tabs.length - 1
                          : (index +
                              (event.key === "ArrowRight" ? 1 : -1) +
                              tabs.length) %
                            tabs.length;
                    changeTab(tabs[next].id);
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
            {tab === "basic" && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-7">
                <div className="space-y-4 min-w-0">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {[
                      ["sku", "Артикул"],
                      ["barcode", "Штрихкод"],
                    ].map(([field, label]) => (
                      <label key={field} className="field-label">
                        {label}
                        <input
                          className="input"
                          value={String(form[field as "sku" | "barcode"])}
                          disabled={contentDisabled || !permissions.canEditPricingAndCost}
                          maxLength={100}
                          onChange={(event) =>
                            patch({ [field]: event.target.value })
                          }
                        />
                      </label>
                    ))}
                  </div>
                  <AiButton {...aiButton} onClick={() => void ai.run(async (options) => {
                    const response = await generateTitlesOnly(currentProduct(), options);
                    setAiTitles(response.value.alternatives, response.value.universal);
                    return response;
                  })}>AI Заголовок</AiButton>
                  <label className="field-label">
                    Назва товару
                    <input
                      className="input"
                      data-field="title"
                      aria-label="Назва товару"
                      maxLength={60}
                      value={form.title}
                      disabled={contentDisabled}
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
                  {!!titleOptions.length && <div className="flex flex-wrap gap-2" aria-label="Запропоновані назви">
                    {titleOptions.map((option) => <button type="button" className="btn-secondary min-w-0 whitespace-normal text-left text-xs" key={option.label}
                      disabled={contentDisabled} onClick={() => applyAi(normalizeAutofillResult({ normalizedTitle: option.title }), ai.getConnection(), true)}>
                      <span className="font-semibold">{option.label} ·</span> {option.title}
                    </button>)}
                  </div>}
                  <label className="field-label">
                    Категорія
                    <input
                      className="input"
                      data-field="category"
                      list={`${tabId}-categories`}
                      maxLength={150}
                      value={form.category}
                      disabled={contentDisabled}
                      onChange={(event) => {
                        const nextCategory = event.target.value;
                        patch({ category: nextCategory });
                        if (!ai.busy) {
                          setRows((current) =>
                            nextCategory.trim()
                              ? mergeCategoryAttributes(current, nextCategory)
                              : current.filter((row) => !row.suggested || row.value.trim() !== ""),
                          );
                        }
                      }}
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
                  <label className="field-label">Бренд
                    <input className="input" maxLength={100} disabled={contentDisabled} value={currentProduct().brand || ""}
                      onChange={(event) => setRows((current) => {
                        const brand = current.find((row) => ["бренд", "brand", "виробник", "vendor"].includes(row.key.toLocaleLowerCase("uk")));
                        return brand ? current.map((row) => row.id === brand.id ? { ...row, value: event.target.value, aiFilled: false } : row)
                          : [...current, { id: crypto.randomUUID(), key: "Бренд", value: event.target.value, type: "text" }];
                      })} />
                  </label>
                  <AiButton {...aiButton} onClick={() => void ai.run(async (options) => {
                    const response = await categorizeProduct(currentProduct(), options);
                    applyAi(response.value, options.connection, true);
                    return response;
                  })}>Визначити категорію та бренд</AiButton>
                  <label className="field-label">
                    Примітки
                    <textarea
                      className="input min-h-24"
                      value={form.notes}
                      disabled={pricingDisabled}
                      maxLength={2000}
                      onChange={(event) => patch({ notes: event.target.value })}
                    />
                  </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-lg">
                  <label className="field-label">
                    Ціна
                    <input
                      className="input"
                      data-field="price"
                      inputMode="decimal"
                      value={form.price ?? ""}
                      disabled={pricingDisabled}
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
                      disabled={pricingDisabled}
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
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="field-label">Собівартість
                      <input className="input" inputMode="decimal" value={form.cost_price ?? ""} disabled={pricingDisabled}
                        onChange={(event) => patch({ cost_price: event.target.value || null })} />
                    </label>
                    <label className="field-label">Залишок
                      <input className="input" type="number" min="0" max="1000000000" step="1" value={form.stock ?? 0}
                        disabled={locked || !permissions.canEditStockOnly} onChange={(event) => patch({ stock: Number(event.target.value) })} />
                    </label>
                  </div>
                  <section aria-label="Юніт-економіка" className={"rounded-xl border p-3 " + (metrics.isLoss
                    ? "border-red-300 bg-red-50 text-red-800 dark:bg-red-950 dark:text-red-100" : "border-slate-200 dark:border-slate-700")}>
                    <h3 className="mb-2 text-sm font-semibold">Юніт-економіка</h3>
                    <dl className="grid grid-cols-3 gap-2 text-xs">
                      <div title="Ціна продажу мінус собівартість"><dt>Прибуток</dt><dd className="mt-1 font-semibold">{form.currency === "UAH" || metrics.profit === null ? metrics.formattedProfit : `${metrics.profit.toLocaleString("uk-UA")} ${form.currency}`}</dd></div>
                      <div title="Частка прибутку у кінцевій ціні продажу"><dt>Маржа</dt><dd className="mt-1 font-semibold">{metrics.formattedMargin}</dd></div>
                      <div title="Відсоток прибутку відносно закупівельної собівартості"><dt>Націнка</dt><dd className="mt-1 font-semibold">{metrics.formattedMarkup}</dd></div>
                    </dl>
                    {metrics.isLoss && <p className="mt-2 text-xs font-semibold">Увага: від’ємна маржа (продаж у збиток)</p>}
                  </section>
                  <p className="text-xs text-muted">
                    Артикул зберігається як текст. Ціна від ШІ пропонується для порожнього поля на основі собівартості.
                  </p>
                </div>
                <div className="space-y-4 min-w-0">
                <div
                  className="flex gap-2"
                  role="group"
                  aria-label="Мова опису"
                >
                  {(["uk", "ru"] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      className={
                        language === value ? "btn-primary" : "btn-secondary"
                      }
                      aria-pressed={language === value}
                      onClick={() => setLanguage(value)}
                    >
                      {value === "uk" ? "Українська" : "Російська"}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-end gap-2">
                  <label className="field-label min-w-0 flex-1">Тон опису
                    <select className="input" disabled={contentDisabled} value={toneOverride || ai.config.toneOfVoice}
                      onChange={(event) => setToneOverride(event.target.value as AIToneOfVoice)}>
                      {Object.entries(AI_TONES).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                    </select>
                  </label>
                  <AiButton {...aiButton} onClick={() => void ai.run(async (options) => {
                    const response = await generateDescriptionOnly(currentProduct(), options, toneOverride || undefined);
                    applyAi(normalizeAutofillResult({ description: response.value }), options.connection, true);
                    return response;
                  })}>Згенерувати SEO-опис</AiButton>
                  <AiButton {...aiButton} onClick={() => void ai.run(async (options) => {
                    const raw = language === "uk" ? form.description : translation?.description?.replace(/<[^>]*>/g, " ") || "";
                    if (!raw.trim()) throw new Error("Вставте текст постачальника в поле опису.");
                    const response = await translateDescriptionToUkrainian(currentProduct(), raw, options);
                    applyAi(normalizeAutofillResult({ description: response.value }), options.connection, true);
                    return response;
                  })}>Перекласти й адаптувати українською</AiButton>
                </div>
                <RichDescription
                  value={
                    translation?.description ||
                    (language === "uk" ? form.description : "")
                  }
                  label={
                    language === "uk"
                      ? "Опис українською"
                      : "Опис російською"
                  }
                  disabled={contentDisabled}
                  onChange={description}
                />
                <label className="field-label">Короткий опис для прев’ю
                  <textarea className="input min-h-20" maxLength={500} value={form.short_summary || ""} disabled={contentDisabled}
                    onChange={(event) => patch({ short_summary: event.target.value })} />
                </label>
              </div>
              </div>
            )}
            {tab === "attributes" && (
              <div className="space-y-7" data-field="attributes" tabIndex={-1}>
                <AiButton {...aiButton} onClick={() => void ai.run(async (options) => {
                  const response = await autofillAttributesOnly(currentProduct(), options);
                  applyAi(response.value, options.connection, false);
                  return response;
                })}>AI Автозаповнити характеристики</AiButton>
                <AttributeEditor
                  rows={rows}
                  onChange={setRows}
                  category={form.category}
                  disabled={contentDisabled}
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
                          disabled={pricingDisabled}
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
            {tab === "marketplaces" && (
              <div className="space-y-5">
                <AiButton {...aiButton} onClick={() => void ai.run(async (options) => {
                  const response = await optimizeMarketplacesOnly(currentProduct(), options);
                  applyAi(response.value, options.connection, true, true);
                  return response;
                })}>AI Оптимізувати під Rozetka, Prom.ua та Monomarket</AiButton>
                <ValidationIssues issues={aiIssues} onSelect={focusValidation} />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {([...new Set([...MARKETPLACE_IDS, "allo", "foxtrot", "shopify", ...Object.keys(form.marketplaces || {})])]).map((code) => {
                    const enabled = form.marketplaces?.[code] ?? false;
                    const readiness = validation?.marketplace_readiness?.[code];
                    const listing = MARKETPLACE_IDS.find((id) => id === code);
                    const override = listing ? form.marketplace_overrides?.[listing] : undefined;
                    const outcome = listing ? syncResults?.get(listing) : undefined;
                    return (
                      <section key={code} className="panel min-w-0 p-4">
                        <label className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                          <input type="checkbox" aria-label={getMarketplaceLabel(code)} checked={enabled} disabled={pricingDisabled} onChange={(event) => patch({
                            marketplaces: { ...form.marketplaces, [code]: event.target.checked },
                          })} />
                          <span aria-hidden="true">{getMarketplaceIcon(code)}</span>
                          {getMarketplaceLabel(code)}
                        </label>
                        {enabled && readiness && <p className={"mt-2 flex items-center gap-1 rounded px-2 py-1 text-xs " + getReadinessColor(readiness.status)}>
                          {getReadinessIcon(readiness.status)} {getReadinessLabel(readiness.status)}
                        </p>}
                        {outcome && <p className="mt-2 text-xs text-muted">{syncStatusLabels[outcome.status]}{outcome.mode === "sandbox" ? " · тестовий режим" : ""}</p>}
                        {listing && (enabled || override) && (
                          <div className="mt-3 space-y-2">
                            <label className="field-label">Назва для {getMarketplaceLabel(code)}
                              <input className="input" maxLength={200} disabled={contentDisabled} value={override?.customTitle ?? ""}
                                onChange={(event) => changeOverride(listing, { customTitle: event.target.value || null })} />
                            </label>
                            <label className="field-label">Опис для {getMarketplaceLabel(code)}
                              <textarea className="input min-h-20" maxLength={10000} disabled={contentDisabled} value={override?.customDescription ?? ""}
                                onChange={(event) => changeOverride(listing, { customDescription: event.target.value || null })} />
                            </label>
                            <label className="field-label">Рекомендований шлях категорії
                              <input className="input" maxLength={300} disabled={contentDisabled} value={override?.suggestedCategoryPath ?? ""}
                                onChange={(event) => changeOverride(listing, { suggestedCategoryPath: event.target.value || null })} />
                            </label>
                            {!!override?.bulletHighlights?.length && <ul className="list-disc space-y-1 pl-5 text-xs text-muted">
                              {override.bulletHighlights.map((item) => <li key={item}>{item}</li>)}
                            </ul>}
                            {!!override?.searchKeywords?.length && <div className="space-y-2">
                              <button className="btn-secondary text-xs" type="button" onClick={() => void navigator.clipboard.writeText(override.searchKeywords!.join(", "))
                                .then(() => toast.success("Пошукові фрази скопійовано"), () => toast.error("Не вдалося скопіювати пошукові фрази."))}>Копіювати пошукові фрази</button>
                              <div className="flex flex-wrap gap-1">
                                {override.searchKeywords.map((keyword) => <button type="button" className="chip break-words" key={keyword}
                                  title="Видалити пошукову фразу" aria-label={"Видалити пошукову фразу " + keyword} disabled={contentDisabled}
                                  onClick={() => changeOverride(listing, { searchKeywords: override.searchKeywords!.filter((item) => item !== keyword) })}>{keyword} ×</button>)}
                              </div>
                            </div>}
                            <label className="field-label">Ціна для {getMarketplaceLabel(code)}
                              <input className="input" type="number" min="0" max="999999999999.99" step="0.01" disabled={pricingDisabled} value={override?.customPrice ?? ""}
                                onChange={(event) => changeOverride(listing, { customPrice: event.target.value ? event.target.valueAsNumber : null })} />
                            </label>
                            <label className="field-label">Код категорії
                              <input className="input" maxLength={100} disabled={pricingDisabled} value={override?.categoryCode ?? ""}
                                onChange={(event) => changeOverride(listing, { categoryCode: event.target.value || null })} />
                            </label>
                          </div>
                        )}
                      </section>
                    );
                  })}
                </div>
                <SeoTags value={form.seo_tags || []} onChange={(tags) => patch({ seo_tags: tags })} disabled={contentDisabled} />
              </div>
            )}
            {tab === "images" && <div className="space-y-3">
                <AiButton {...aiButton} onClick={analyzeEditorPhoto}>AI Розпізнати товар за фото</AiButton>
                <AiButton {...aiButton} onClick={() => void ai.run(async (options) => {
                  const product = currentProduct();
                  if (!product.images.length) throw new Error("Додайте фото товару перед генерацією підписів.");
                  const response = await describeProductImages(product, options);
                  applyAi(response.value, options.connection, true);
                  return response;
                })}>AI Підписи й теги фото</AiButton>
                <PhotoEditor
                  workspaceId={workspace.id}
                  productId={initialCard?.id || "draft"}
                  urls={form.image_urls}
                  original={original}
                  selectedAsset={selectedAsset}
                  onChoose={(id) => setChosenAsset(id || "")}
                  onChange={(urls) => setForm((previous) => ({ ...previous, image_urls: urls, image_metadata:
                    Object.fromEntries(Object.entries(previous.image_metadata || {}).filter(([url]) => urls.includes(url) || url === original)),
                  }))}
                  onRemoveOriginal={() => {
                    setRemoveOriginal(true);
                    if (original) patch({ image_metadata: Object.fromEntries(Object.entries(form.image_metadata || {}).filter(([url]) => url !== original)) });
                  }}
                  metadata={form.image_metadata}
                  onMetadata={(url, metadata) => patch({ image_metadata: { ...form.image_metadata, [url]: metadata } })}
                  disabled={contentDisabled}
                  onBusy={setUploading}
                />
            </div>}
          </div>
          <footer className="editor-footer">
            <p className="text-xs text-muted">
              {isDirty ? "Є незбережені зміни · чернетка зберігається у браузері" : "Ручне редагування безкоштовне · чернетка зберігається у браузері"}
            </p>
            <button className="btn-primary" disabled={locked || conflict || (!permissions.canEditContent && !stockOnly)}
              title={!permissions.canEditContent && !stockOnly ? restrictedAction : undefined}>
              {busy ? <Spinner /> : <Check size={16} />} Зберегти товар
            </button>
          </footer>
        </form>
      )}
    </Modal>
  );
}
