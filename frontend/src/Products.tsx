import { showError } from "./notices";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  lazy,
  Suspense,
} from "react";
import {
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Copy,
  Image as ImageIcon,
  Plus,
  Pencil,
  Search,
  Sparkles,
  Trash2,
  UploadCloud,
  X,
  LayoutGrid,
  List,
  Boxes,
  CheckCircle2,
  FileEdit,
  SlidersHorizontal,
} from "lucide-react";
import toast from "react-hot-toast";
import { json, request, workspacePath } from "./api";
import { Modal, Spinner, Status } from "./components";
import { GenerationModal } from "./GenerationModal";
import { SupplierImports } from "./SupplierImports";
import { ProductHistory } from "./ProductHistory";
import { PromImport } from "./PromImport";
import { can } from "./permissions";
import {
  DraftCell,
  type CellEditor,
  type EditableField,
} from "./grid/DraftCell";
import {
  ProductImage,
  ProductPreview,
  useProductPreview,
} from "./grid/ProductPreview";
import { plainToHtml } from "./productEditorUtils";
import { ProductCards } from "./ProductCards";
import { BulkActionsToolbar } from "./BulkActionsToolbar";
import { BatchEnrichmentModal } from "./BatchEnrichmentModal";
import { demoCatalog, originLabels } from "./demoCatalog";
import {
  cachedServerProducts, discardPendingProduct, loadProducts, pendingProducts, removeProducts,
  restoreCatalog, retryPendingProducts, saveProducts, persistProduct,
} from "./productStorageService";
import { formatUAH, pluralizeUk } from "./formatters";
import { copyCachedPhotos, removeCachedPhotos } from "./imageStorageService";
import { CatalogPagination, getPageSize } from "./CatalogPagination";
import { CatalogQuickStart } from "./CatalogQuickStart";
import { demoProducts } from "./demoProducts";
import { formatPercent, calculateProductMetrics } from "./financeUtils";
import { productStatus, toProduct } from "./pcmProduct";
import { validateProductForMarketplaces } from "./validateProductForMarketplaces";
import { ValidationIssues } from "./ValidationIssues";
import { restrictedAction, usePermissions } from "./usePermissions";
import {
  cardInput,
  type BatchState,
  type Card,
  type ProductStatus,
  type ValidationIssue,
  type User,
  type Workspace,
} from "./types";

type CatalogSort = "title" | "sku" | "category" | "price" | "cost_price" | "stock" | "margin" | "status";

const numericColumns = new Set<CatalogSort>(["price", "cost_price", "stock", "margin"]);
const headings: [CatalogSort, string][] = [
  ["sku", "Артикул"], ["category", "Категорія"], ["price", "Ціна"],
  ["cost_price", "Собівартість"], ["stock", "Залишок"], ["margin", "Маржа"], ["status", "Статус"],
];

const ProductEditor = lazy(() =>
  import("./ProductEditor").then((module) => ({
    default: module.ProductEditor,
  })),
);

export function Products({
  user,
  workspace,
  selected,
  setSelected,
  onExport,
  knownVersions,
  onVersionsChange,
  onUsage,
  editorRequest,
  onEditorRequestHandled,
  dashboard = false,
}: {
  user: User;
  workspace: Workspace;
  selected: Set<string>;
  setSelected: (ids: Set<string>) => void;
  onExport: (versions: Record<string, number>) => void;
  knownVersions: Record<string, number>;
  onVersionsChange: (versions: Record<string, number>) => void;
  onUsage: () => void;
  editorRequest?: { card?: Card };
  onEditorRequestHandled: () => void;
  dashboard?: boolean;
}) {
  const cacheScope = useMemo(() => ({ workspaceId: workspace.id, userId: user.id, role: workspace.role }), [workspace.id, workspace.role, user.id]);
  const [pageSize, setPageSize] = useState(getPageSize);
  const [cards, setCards] = useState<Card[]>(() => loadProducts(cacheScope).slice(0, pageSize));
  const cardsRef = useRef(cards);
  const saving = useRef(Promise.resolve());
  const [total, setTotal] = useState(() => loadProducts(cacheScope).length);
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [source, setSource] = useState("");
  const [category, setCategory] = useState("");
  const [statusFilter, setStatusFilter] = useState<ProductStatus | "">("");
  const [sort, setSort] = useState<{ column: CatalogSort; direction: "asc" | "desc" }>();
  const [view, setView] = useState<"table" | "grid">("table");
  const [demo, setDemo] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  const [summary, setSummary] = useState<{
    total: number;
    ready: number;
    draft: number;
    categories: string[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [create, setCreate] = useState(false);
  const [editCard, setEditCard] = useState<Card | undefined>();
  const [editIssue, setEditIssue] = useState<ValidationIssue>();
  const [editImages, setEditImages] = useState(false);
  const [queuedWarnings, setQueuedWarnings] = useState<string[]>([]);
  const [pendingCount, setPendingCount] = useState(() => pendingProducts(cacheScope).length);
  const recoveryLock = useRef<Promise<Card[]> | null>(null);
  const permissions = usePermissions(workspace);
  const [generate, setGenerate] = useState(false);
  const [history, setHistory] = useState(false);
  const preview = useProductPreview();
  const editors = useRef(new Map<string, CellEditor>());
  const dirtyKeys = useRef(new Set<string>());
  const [dirtyCount, setDirtyCount] = useState(0);
  const [exporting, setExporting] = useState(false);
  const exportLock = useRef(false);
  const selectAll = useRef<HTMLInputElement>(null);
  const register = useCallback((key: string, editor: CellEditor | null) => {
    if (editor) editors.current.set(key, editor);
    else editors.current.delete(key);
  }, []);
  const onDirty = useCallback((key: string, dirty: boolean) => {
    if (dirty) dirtyKeys.current.add(key);
    else dirtyKeys.current.delete(key);
    setDirtyCount(dirtyKeys.current.size);
  }, []);
  const sequence = useRef(0);
  const scope = workspacePath(workspace.id);
  async function loadDemoProducts() {
    if (demoBusy || !permissions.canCreateProduct) return;
    setDemoBusy(true);
    try {
      const { items } = await request<{ items: Card[] }>(`${scope}/products/catalog/demo`, json("POST", { cards: demoProducts(window.location.origin) }));
      saveProducts(cacheScope, items);
      publish(items);
      setTotal(items.length);
      await load();
      onUsage();
      toast.success("Додано 5 демо-товарів");
    } catch (cause) {
      showError(cause);
    } finally {
      setDemoBusy(false);
    }
  }
  function edit(card: Card, issue?: ValidationIssue, images = false) {
    preview.hide();
    setEditCard(card);
    setEditIssue(issue);
    setEditImages(images);
  }
  const publish = useCallback((items: Card[]) => {
    cardsRef.current = items;
    setCards(items);
    onVersionsChange(Object.fromEntries(items.map((card) => [card.id, card.version])));
  }, [onVersionsChange]);
  useEffect(() => {
    if (!editorRequest) return;
    if (editorRequest.card) edit(editorRequest.card);
    else if (permissions.canCreateProduct) setCreate(true);
    onEditorRequestHandled();
  }, [editorRequest, onEditorRequestHandled]);
  useEffect(() => {
    if (dirtyCount > 0 || query === search) return;
    const timer = setTimeout(() => {
      setSearch(query);
      setOffset(0);
    }, 250);
    return () => clearTimeout(timer);
  }, [query, search, dirtyCount]);
  const load = useCallback(async () => {
    const requestId = ++sequence.current;
    setLoading(true);
    setError("");
    try {
      const data = await request<{
        items: Card[];
        total: number;
        summary?: NonNullable<typeof summary>;
      } | Card[]>(`${scope}/products?${new URLSearchParams({
        q: search, offset: String(offset), limit: String(pageSize), source, category,
        status: statusFilter, sort: sort?.column || "", direction: sort?.direction || "asc",
      })}`);
      if (requestId !== sequence.current) return;
      const page = Array.isArray(data) ? { items: data, total: data.length } : data;
      const unfiltered = !search && !source && !category && !statusFilter;
      const baseline = cachedServerProducts(cacheScope);
      if (unfiltered && !page.total && baseline.length && permissions.canCreateProduct) {
        if (!recoveryLock.current) {
          recoveryLock.current = restoreCatalog(cacheScope, baseline).then(({ restored, items }) => {
            saveProducts(cacheScope, restored ? items : [], true);
            return restored ? items : [];
          }).finally(() => { recoveryLock.current = null; });
        }
        const recovered = await recoveryLock.current;
        if (requestId !== sequence.current) return;
        page.items = recovered.slice(0, pageSize);
        page.total = recovered.length;
      } else {
        saveProducts(cacheScope, page.items, unfiltered && page.total <= pageSize && offset === 0);
      }
      if (offset && offset >= page.total) {
        setOffset(Math.max(0, (Math.ceil(page.total / pageSize) - 1) * pageSize));
      }
      const queued = pendingProducts(cacheScope);
      const matches = queued.filter((card) =>
        (!search || `${card.title} ${card.sku}`.toLocaleLowerCase("uk").includes(search.toLocaleLowerCase("uk"))) &&
        (!source || card.origin === source) && (!category || card.category === category) &&
        (!statusFilter || productStatus(card.status) === statusFilter),
      );
      const queuedIds = new Set(matches.map((card) => card.id));
      publish([
        ...(offset === 0 ? matches : []),
        ...page.items.filter((card) => !queuedIds.has(card.id)),
      ].slice(0, pageSize));
      setPendingCount(queued.length);
      setTotal(page.total + matches.filter((card) => !baseline.some((item) => item.id === card.id) &&
        !page.items.some((item) => item.id === card.id)).length);
      setSummary(page.summary || null);
    } catch (e) {
      if (requestId === sequence.current) {
        setError((e as Error).message);
        if (!search && !source && !category && !statusFilter) {
          const cached = loadProducts(cacheScope);
          publish(cached.slice(offset, offset + pageSize));
          setTotal(cached.length);
        }
      }
    } finally {
      if (requestId === sequence.current) setLoading(false);
    }
  }, [scope, search, offset, source, category, statusFilter, sort, pageSize, publish, cacheScope, permissions.canCreateProduct]);
  useEffect(() => {
    load();
  }, [load]);
  const loadCurrent = useRef(load);
  loadCurrent.current = load;
  useEffect(() => {
    if (!permissions.canEditContent && !permissions.canCreateProduct) return;
    let active = true;
    const retry = async () => {
      if (!pendingProducts(cacheScope).length) return;
      const warnings = await retryPendingProducts(cacheScope);
      if (!active) return;
      setQueuedWarnings(warnings);
      setPendingCount(pendingProducts(cacheScope).length);
      await loadCurrent.current();
    };
    void retry();
    const timer = window.setInterval(() => void retry(), 20_000);
    window.addEventListener("online", retry);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener("online", retry); };
  }, [cacheScope, permissions.canEditContent, permissions.canCreateProduct]);
  useEffect(() => {
    const listener = () => load();
    window.addEventListener("catalog-updated", listener);
    return () => window.removeEventListener("catalog-updated", listener);
  }, [load]);
  const openExport = useCallback(async () => {
    if (demo) {
      toast.error("Для експорту поверніться до ваших товарів");
      return;
    }
    if (!can(workspace, "products:export")) {
      toast.error("Експорт доступний Boss і Manager");
      return;
    }
    if (exportLock.current) return;
    exportLock.current = true;
    setExporting(true);
    preview.hide();
    const active = document.activeElement;
    if (
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement
    )
      active.blur();
    try {
      const commits = await Promise.allSettled(
        [...editors.current.values()].map((editor) => editor.commit()),
      );
      await saving.current.catch(() => {});
      if (
        commits.some((result) => result.status === "rejected") ||
        dirtyKeys.current.size
      ) {
        throw new Error("Спочатку виправте незбережені зміни в комірках");
      }
      const versionEntries = [...selected].map((id) => {
        const current = cardsRef.current.find((card) => card.id === id);
        const version = current?.version ?? knownVersions[id];
        if (
          typeof version !== "number" ||
          !Number.isSafeInteger(version) ||
          version < 1
        )
          throw new Error("Оновіть каталог перед експортом вибраних товарів");
        return [id, version] as const;
      });
      const versions = Object.fromEntries(versionEntries);
      onExport(versions);
    } catch (cause) {
      showError(cause);
    } finally {
      exportLock.current = false;
      setExporting(false);
    }
  }, [onExport, preview.hide, workspace, demo, selected, knownVersions]);
  useEffect(() => {
    const listener = () => {
      void openExport();
    };
    window.addEventListener("catalog-export", listener);
    return () => window.removeEventListener("catalog-export", listener);
  }, [openExport]);
  function saveCell(id: string, field: EditableField, value: string) {
    const operation = saving.current
      .catch(() => {})
      .then(async () => {
        const current = cardsRef.current.find((c) => c.id === id);
        if (!current) throw new Error("Оновіть таблицю");
        if (
          field === "price" &&
          value &&
          (!/^\d+(?:[.,]\d{1,2})?$/.test(value) ||
            Number(value.replace(",", ".")) < 0)
        )
          throw new Error("Вкажіть невід’ємну ціну, до 2 знаків після коми");
        const { card: updated } = await persistProduct(
          cacheScope,
          {
            ...cardInput(current),
            [field]:
              field === "price"
                ? value
                  ? value.replace(",", ".")
                  : null
                : value,
            ...(field === "title" || field === "description"
              ? {
                  translations: {
                    ...current.translations,
                    uk: {
                      title: field === "title" ? value : current.title,
                      description:
                        field === "description"
                          ? plainToHtml(value)
                          : current.translations?.uk?.description ||
                            plainToHtml(current.description),
                    },
                  },
                }
              : {}),
          },
          current, current.version,
        );
        const next = cardsRef.current.map((c) => c.id === id ? updated : c);
        publish(next);
        setPendingCount(pendingProducts(cacheScope).length);
        return updated[field] ?? "";
      });
    saving.current = operation.then(
      () => {},
      () => {},
    );
    return operation;
  }
  async function duplicate(card: Card) {
    try {
      const copied = await request<Card>(`${scope}/products/${card.id}/duplicate`, json("POST"));
      await copyCachedPhotos(card.image_urls, copied.image_urls);
      saveProducts(cacheScope, [copied]);
      toast.success("Товар дубльовано");
      await load();
      onUsage();
    } catch (e) {
      showError(e);
    }
  }

  async function remove(card: Card) {
    if (!window.confirm(`Перемістити «${card.title}» до кошика на 30 днів?`))
      return;
    try {
      await request(`${scope}/products/${card.id}`, json("DELETE"));
      removeProducts(cacheScope, [card.id]);
      void removeCachedPhotos(card.image_urls);
      const next = new Set(selected);
      next.delete(card.id);
      setSelected(next);
      await load();
      onUsage();
      toast.success("Товар у кошику. Його можна відновити протягом 30 днів");
    } catch (e) {
      showError(e);
    }
  }
  const [bulkBusy, setBulkBusy] = useState(false);
  const bulkLock = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [enrichIds, setEnrichIds] = useState<string[]>();

  async function resolveEnrichment(ids: string[], signal: AbortSignal) {
    await saving.current;
    signal.throwIfAborted();
    const cached = new Map(loadProducts(cacheScope).map((card) => [card.id, card]));
    const products: Card[] = [];
    for (const id of ids) {
      const current = cardsRef.current.find((card) => card.id === id) || cached.get(id);
      products.push(current ?? await request<Card>(scope + "/products/" + encodeURIComponent(id), { signal }));
    }
    return products;
  }

  async function bulkAction(action: "status" | "duplicate" | "delete", status?: string) {
    if (!selected.size || bulkLock.current) return;
    bulkLock.current = true;
    setBulkBusy(true);
    try {
      const card_ids = [...selected];
      const versions = Object.fromEntries(card_ids.map((id) => [id, cardsRef.current.find((card) => card.id === id)?.version ?? knownVersions[id]]));
      if (Object.values(versions).some((version) => !version)) throw new Error("Оновіть каталог і повторіть вибір товарів");
      let next: Card[];
      if (action === "status") {
        const apiStatus = status === "active" ? "confirmed" : status;
        const { updated } = await request<{ updated: Card[] }>(`${scope}/products/batch/actions/status`, json("PATCH", {
          updates: card_ids.map((id) => ({ id, version: versions[id], status: apiStatus })),
        }));
        const changed = new Map(updated.map((item) => [item.id, item]));
        next = cardsRef.current.map((item) => changed.get(item.id) ?? item);
        saveProducts(cacheScope, updated);
        toast.success(`Статус оновлено для ${updated.length} ${pluralizeUk(updated.length, ["товару", "товарів", "товарів"])}`);
      } else if (action === "duplicate") {
        const { items, sources } = await request<{ items: Card[]; sources: Record<string, string> }>(`${scope}/products/batch/actions/duplicate`, json("POST", { card_ids, versions }));
        const originals = new Map(loadProducts(cacheScope).map((card) => [card.id, card]));
        await Promise.all(items.map((item) => copyCachedPhotos(originals.get(sources[item.id])?.image_urls || [], item.image_urls)));
        next = [...items, ...cardsRef.current];
        saveProducts(cacheScope, items);
        setOffset(0);
        toast.success(`Продубльовано ${items.length} ${pluralizeUk(items.length, ["товар", "товари", "товарів"])}`);
      } else {
        const { deleted } = await request<{ deleted: string[] }>(`${scope}/products/batch/actions/delete`, json("POST", { card_ids, versions }));
        const removed = new Set(deleted);
        const removedCards = cardsRef.current.filter((card) => removed.has(card.id));
        next = cardsRef.current.filter((card) => !removed.has(card.id));
        removeProducts(cacheScope, deleted);
        void removeCachedPhotos(removedCards.flatMap((card) => card.image_urls));
        toast.success("Обрані товари переміщено до кошика");
      }
      publish(next);
      setSelected(new Set());
      setConfirmDelete(false);
      await load();
      onUsage();
    } catch (e) {
      showError(e);
    } finally {
      bulkLock.current = false;
      setBulkBusy(false);
    }
  }
  const allChecked = cards.length > 0 && cards.every((c) => selected.has(c.id));
  const someChecked = cards.some((card) => selected.has(card.id));
  useEffect(() => {
    if (selectAll.current)
      selectAll.current.indeterminate = someChecked && !allChecked;
  }, [allChecked, someChecked, view, demo, cards.length]);
  useEffect(() => {
    if (loading || error || search || source || category || statusFilter || offset || total > pageSize) return;
    const ids = new Set(cards.map((card) => card.id));
    const next = new Set([...selected].filter((id) => ids.has(id)));
    if (next.size !== selected.size) setSelected(next);
  }, [cards, loading, error, search, source, category, statusFilter, offset, total, pageSize, selected, setSelected]);
  const previewCard = cards.find((card) => card.id === preview.target?.id);
  const demoCards = demoCatalog.filter(
    (card) =>
      (!source || card.origin === source) &&
      (!category || card.category === category) &&
      (!search ||
        `${card.title} ${card.sku}`
          .toLocaleLowerCase("uk")
          .includes(search.toLocaleLowerCase("uk"))),
  );
  const categories = [
    ...new Set([
      "Велосипеди",
      "Телефони",
      "Одяг",
      ...(demo
        ? demoCatalog.map((card) => card.category)
        : summary?.categories || cards.map((card) => card.category)),
    ]),
  ]
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, "uk"));
  function toggleSelection(card: Card) {
    const next = new Set(selected);
    next.has(card.id) ? next.delete(card.id) : next.add(card.id);
    setSelected(next);
  }
  const stats = demo
    ? {
        total: demoCatalog.length,
        ready: demoCatalog.filter((c) => c.status === "confirmed").length,
        draft: demoCatalog.filter((c) => c.status === "draft").length,
      }
    : summary;
  return (
    <>
      <div className="catalog-heading flex flex-wrap justify-between items-end gap-4">
        <div>
          <div className="section-kicker">ВАШ АСОРТИМЕНТ</div>
          <h1 className="page-title mt-2">
            {dashboard ? "Дашборд" : "Каталог товарів"}{" "}
            <span className="count-pill">
              {demo ? demoCards.length : total}
            </span>
          </h1>
          <p role="status" className="mt-1 text-xs text-muted">
            {pendingCount ? `Збережено на цьому пристрої · очікує синхронізації: ${pendingCount}`
              : loading || bulkBusy ? "Збереження…" : error ? "Показано локальну копію" : "Усі зміни збережено"}
          </p>
          <p className="text-muted text-sm mt-2">
            Ваші товари. Усі канали продажів. Один робочий простір.
          </p>
        </div>
        <div className="catalog-actions flex flex-wrap gap-2">
          {can(workspace, "products:trash") && (
            <button
              className="btn-secondary"
              disabled={dirtyCount > 0 || exporting}
              onClick={() => setHistory(true)}
            >
              <Trash2 size={16} /> Кошик та аудит
            </button>
          )}
          <PromImport
            user={user}
            workspace={workspace}
            disabled={
              dirtyCount > 0 || exporting || !can(workspace, "products:import")
            }
            onChanged={() => {
              void load();
              onUsage();
            }}
          />
          <SupplierImports
            user={user}
            workspace={workspace}
            disabled={
              dirtyCount > 0 || exporting || !can(workspace, "products:import")
            }
            onChanged={() => {
              void load();
              onUsage();
            }}
          />
          <button className="btn-secondary" disabled={!permissions.canCreateProduct} title={!permissions.canCreateProduct ? restrictedAction : undefined} onClick={() => setCreate(true)}>
            <Plus size={16} /> Додати товар
          </button>
          <button className="btn-primary" disabled={!permissions.canCreateProduct} title={!permissions.canCreateProduct ? restrictedAction : undefined} onClick={() => setGenerate(true)}>
            <Sparkles size={16} /> Згенерувати з AI
          </button>
        </div>
      </div>
      <div className="hero-strip">
        <div className="rounded-xl bg-emerald-100 dark:bg-emerald-900/40 p-3 text-brand">
          <Sparkles size={23} />
        </div>
        <div>
          <strong className="text-sm">Каталог, який працює на вас</strong>
          <p className="text-xs text-muted mt-1">
            Фото → AI-картка → ваша перевірка → маркетплейси. Почніть з одного
            товару або пакета до 60 фото.
          </p>
        </div>
        <button
          className="text-brand text-sm font-semibold ml-auto whitespace-nowrap hidden xl:block"
          disabled={!permissions.canCreateProduct}
          onClick={() => setGenerate(true)}
        >
          Спробувати AI →
        </button>
      </div>
      <div className="catalog-stats" aria-label="Статистика каталогу">
        {[
          {
            label: demo ? "Товарів у прикладі" : "Товарів у просторі",
            value: stats?.total ?? workspace.product_count,
            icon: Boxes,
          },
          {
            label: "Готові до експорту",
            value: stats?.ready ?? "—",
            icon: CheckCircle2,
          },
          {
            label: "Потребують перевірки",
            value: stats?.draft ?? "—",
            icon: FileEdit,
          },
        ].map((stat) => (
          <div className="panel catalog-stat" key={stat.label}>
            <span className="catalog-stat-icon">
              <stat.icon size={21} />
            </span>
            <div>
              <strong>
                {typeof stat.value === "number"
                  ? stat.value.toLocaleString("uk-UA")
                  : stat.value}
              </strong>
              <p>{stat.label}</p>
            </div>
          </div>
        ))}
      </div>
      <BatchProgress
        workspace={workspace}
        onComplete={() => {
          load();
          onUsage();
        }}
      />
      <div className="panel overflow-hidden mt-6">
        <div className="table-toolbar">
          <label className="search-box">
            <Search size={17} />
            <input
              aria-label="Пошук товарів"
              disabled={dirtyCount > 0}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Знайти за назвою або артикулом…"
            />
          </label>
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted">
              {selected.size
                ? `Вибрано: ${selected.size}`
                : demo
                  ? "Демонстраційний каталог"
                  : "Наведіть на рядок для прев’ю"}
            </span>
            <button
              className="btn-secondary text-xs"
              disabled={
                !selected.size ||
                demo ||
                exporting ||
                loading ||
                !can(workspace, "products:export")
              }
              onClick={openExport}
            >
              {exporting ? <Spinner /> : <ArrowDownToLine size={15} />} Експорт{" "}
              <kbd>Ctrl / ⌘ ↵</kbd>
            </button>
          </div>
        </div>
        <div className="catalog-filters">
          <SlidersHorizontal size={15} className="text-muted hidden sm:block" />
          <label className="filter-control">Статус
            <select aria-label="Фільтр за статусом" value={statusFilter} disabled={demo || dirtyCount > 0 || exporting}
              onChange={(event) => { setStatusFilter(event.target.value as ProductStatus | ""); setOffset(0); }}>
              <option value="">Всі статуси</option><option value="active">Активний</option>
              <option value="draft">Чернетка</option><option value="archived">Архів</option>
            </select>
          </label>
          <label className="filter-control">
            Джерело
            <select
              aria-label="Фільтр за джерелом"
              value={source}
              disabled={dirtyCount > 0 || exporting}
              onChange={(event) => {
                preview.hide();
                setSource(event.target.value);
                setOffset(0);
              }}
            >
              <option value="">Всі джерела</option>
              {Object.entries(originLabels).map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="filter-control">
            Категорія
            <select
              aria-label="Фільтр за категорією"
              value={category}
              disabled={dirtyCount > 0 || exporting}
              onChange={(event) => {
                preview.hide();
                setCategory(event.target.value);
                setOffset(0);
              }}
            >
              <option value="">Всі категорії</option>
              {categories.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </label>
          <div className="view-switch" aria-label="Вигляд каталогу">
            <button
              aria-label="Таблиця товарів"
              aria-pressed={view === "table" && !demo}
              disabled={dirtyCount > 0 || demo}
              onClick={() => {
                preview.hide();
                setView("table");
              }}
            >
              <List size={16} />
            </button>
            <button
              aria-label="Сітка товарів"
              aria-pressed={view === "grid" || demo}
              disabled={dirtyCount > 0}
              onClick={() => {
                preview.hide();
                setView("grid");
              }}
            >
              <LayoutGrid size={15} />
            </button>
          </div>
          <button
            className="text-[10px] text-brand"
            disabled={dirtyCount > 0 || exporting}
            onClick={() => {
              preview.hide();
              setDemo((value) => !value);
              setQuery("");
              setSearch("");
              setSource("");
              setCategory("");
              setOffset(0);
            }}
          >
            {demo ? "Повернутися до моїх товарів" : "Переглянути приклад"}
          </button>
        </div>
        {demo && (
          <div className="demo-label">
            <Sparkles size={13} className="text-brand" /> Приклади для
            знайомства з інтерфейсом. Вони не збережені у вашому просторі та не
            експортуються.
          </div>
        )}
        {dirtyCount > 0 && (
          <div role="status" className="draft-banner">
            <span>
              {dirtyCount} незбережених комірок · Enter або Tab — зберегти, Esc
              — скасувати
            </span>
            <button
              className="text-brand underline"
              onClick={() => {
                void Promise.allSettled(
                  [...editors.current.values()].map((editor) =>
                    editor.commit(),
                  ),
                );
              }}
            >
              Зберегти зміни
            </button>
          </div>
        )}
        {error && (
          <div role="alert" className="error-banner m-4">
            {error}
            <button className="underline ml-3" onClick={load}>
              Повторити
            </button>
          </div>
        )}
        {queuedWarnings.length > 0 && (
          <div className="error-banner m-4">
            {queuedWarnings.map((warning) => <p key={warning}>{warning}</p>)}
            <button className="underline" onClick={() => {
              if (!window.confirm("Видалити локальні зміни, які не прийняв сервер?")) return;
              for (const card of pendingProducts(cacheScope)) {
                if (queuedWarnings.some((warning) => warning.startsWith(card.sku + " ·"))) discardPendingProduct(cacheScope, card.id);
              }
              setQueuedWarnings([]);
              void load();
            }}>Видалити відхилені зміни</button>
          </div>
        )}
        {!demo && (
          <BulkActionsToolbar
            selectedCount={selected.size}
            allowed={{ status: can(workspace, "products:review"), duplicate: permissions.canCreateProduct, export: can(workspace, "products:export"), delete: permissions.canDeleteProduct }}
            onBulkUpdate={async ({ status }) => { if (status) await bulkAction("status", status); }}
            onBulkDelete={async () => setConfirmDelete(true)}
            onBulkDuplicate={() => bulkAction("duplicate")}
            onBulkExport={async () => { await openExport(); }}
            onClearSelection={() => setSelected(new Set())}
            canAutofill={permissions.canEditContent}
            onBulkAutofill={() => {
              if (exporting || dirtyCount) {
                toast.error("Завершіть поточну дію перед автозаповненням.");
                return;
              }
              setEnrichIds([...selected]);
            }}
            busy={bulkBusy}
          />
        )}
        {demo ? (
          <ProductCards
            cards={demoCards}
            demo
            selected={new Set()}
            onSelect={() => {}}
            onEdit={() => {}}
            canEdit={false}
          />
        ) : view === "grid" ? (
          <ProductCards
            cards={cards}
            selected={selected}
            onSelect={toggleSelection}
            onEdit={edit}
            onPhoto={(card) => edit(card, undefined, true)}
            onIssue={edit}
            canEdit={!exporting && (permissions.canEditContent || permissions.canEditStockOnly)}
          />
        ) : (
          <div className="w-full overflow-x-auto rounded-xl">
            <table
              className="data-table min-w-[780px]"
              aria-label="Редактор каталогу товарів"
              aria-busy={loading}
            >
              <thead>
                <tr>
                  <th className="w-10">
                    <input
                      type="checkbox"
                      ref={(input) => {
                        selectAll.current = input;
                        if (input) input.indeterminate = someChecked && !allChecked;
                      }}
                      aria-label="Вибрати всі товари на сторінці"
                      checked={allChecked}
                      onChange={() => {
                        const next = new Set(selected);
                        cards.forEach((c) =>
                          allChecked ? next.delete(c.id) : next.add(c.id),
                        );
                        setSelected(next);
                      }}
                    />
                  </th>
                  {renderSort("title", "Товар")}
                  <th className="min-w-64">ОПИС</th>
                  {headings.map(([column, label]) => renderSort(column, label))}
                  <th />
                </tr>
              </thead>
              <tbody>
                {cards.map((card) => (
                  <tr
                    key={card.id}
                    className={selected.has(card.id) ? "selected-row" : ""}
                    aria-selected={selected.has(card.id)}
                    aria-describedby={
                      preview.target?.id === card.id
                        ? `preview-${card.id}`
                        : undefined
                    }
                    onMouseEnter={(e) => preview.show(card.id, e.currentTarget)}
                    onMouseLeave={preview.leave}
                    onFocus={(e) => {
                      if (
                        !e.currentTarget.contains(
                          e.relatedTarget as Node | null,
                        ) &&
                        !(
                          e.relatedTarget instanceof HTMLElement &&
                          e.relatedTarget.closest("[data-product-preview]")
                            ?.id === `preview-${card.id}`
                        )
                      )
                        preview.show(card.id, e.currentTarget);
                    }}
                    onBlur={(e) => {
                      if (
                        !e.currentTarget.contains(
                          e.relatedTarget as Node | null,
                        )
                      )
                        preview.leaveFocus(e.relatedTarget);
                    }}
                  >
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Вибрати ${card.sku}`}
                        checked={selected.has(card.id)}
                        onChange={() => {
                          const next = new Set(selected);
                          next.has(card.id)
                            ? next.delete(card.id)
                            : next.add(card.id);
                          setSelected(next);
                        }}
                      />
                    </td>
                    <td className="min-w-72">
                      <div className="flex gap-3 items-center">
                        <button
                          type="button"
                          className="rounded-lg shrink-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand"
                          data-product-preview-trigger
                          aria-label={`Переглянути фото ${card.sku}`}
                          aria-controls={
                            preview.target?.id === card.id
                              ? `preview-${card.id}`
                              : undefined
                          }
                          aria-expanded={preview.target?.id === card.id}
                          onClick={(event) =>
                            preview.open(
                              card.id,
                              event.currentTarget.closest("tr")!,
                            )
                          }
                        >
                          <ProductImage
                            src={card.image_urls[0] || card.image_url}
                            title={card.title}
                          />
                        </button>
                        <div className="min-w-0 flex-1">
                          {permissions.canEditContent ? <DraftCell
                            card={card}
                            field="title"
                            user={user}
                            onSave={saveCell}
                            register={register}
                            onDirty={onDirty}
                          /> : <span className="block truncate" title={card.title}>{card.title}</span>}
                          <span className="text-xs text-muted px-2">
                            {card.category || "Без категорії"}
                          </span>
                          {card.origin && (
                            <span className="product-source">
                              {originLabels[card.origin] || "Не визначено"}
                            </span>
                          )}
                        </div>
                      </div>
                    </td>
                    <td>
                      {permissions.canEditContent ? <DraftCell
                        card={card}
                        field="description"
                        user={user}
                        onSave={saveCell}
                        register={register}
                        onDirty={onDirty}
                      /> : <span className="line-clamp-2" title={card.description}>{card.description}</span>}
                    </td>
                    <td><span className="block max-w-[140px] truncate font-mono text-xs" title={card.sku}>{card.sku}</span></td>
                    <td><span className="block max-w-[140px] truncate" title={card.category}>{card.category || "—"}</span></td>
                    <td className="w-32 text-right tabular-nums">
                      {permissions.canEditPricingAndCost ? <DraftCell
                        card={card}
                        field="price"
                        user={user}
                        onSave={saveCell}
                        register={register}
                        onDirty={onDirty}
                      /> : formatUAH(card.price == null ? null : Number(card.price))}
                      <span className="block text-right text-[10px] text-muted pr-2">
                        {card.currency}
                      </span>
                    </td>
                    <td className="text-right tabular-nums">{formatUAH(card.cost_price == null ? null : Number(card.cost_price))}</td>
                    <td className="text-right tabular-nums">{card.stock ?? "—"}</td>
                    <td className="text-right tabular-nums">{formatPercent(calculateProductMetrics(Number(card.price), card.cost_price == null ? null : Number(card.cost_price)).marginPercent)}</td>
                    <td>
                      <Status value={card.status} />
                    </td>
                    <td>
                      <button
                        className="icon-btn text-muted"
                        aria-label={`Редагувати ${card.sku}`}
                        disabled={
                          dirtyCount > 0 ||
                          exporting ||
                          (!permissions.canEditContent && !permissions.canEditStockOnly)
                        }
                        onClick={() => {
                          preview.hide();
                          edit(card);
                        }}
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        className="icon-btn text-muted"
                        aria-label={`Дублювати ${card.sku}`}
                        disabled={dirtyCount > 0 || exporting || !permissions.canCreateProduct}
                        onClick={() => void duplicate(card)}
                      >
                        <Copy size={15} />
                      </button>
                      <button
                        className="icon-btn text-muted"
                        aria-label={`Видалити ${card.sku}`}
                        disabled={
                          dirtyCount > 0 ||
                          exporting ||
                          !permissions.canDeleteProduct
                        }
                        onClick={() => remove(card)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {loading && !demo && (
          <div className="flex gap-2 text-sm text-muted justify-center py-6">
            <Spinner /> Завантажуємо каталог…
          </div>
        )}
        {!loading && !cards.length && !error && !demo && !search && !source && !category && !statusFilter && (
          <CatalogQuickStart canCreate={permissions.canCreateProduct} busy={demoBusy}
            onCreate={() => setCreate(true)} onDemo={() => void loadDemoProducts()} />
        )}
        {!loading && !cards.length && !error && !demo && (search || source || category || statusFilter) && (
          <div className="empty-state">
            <span className="empty-icon">
              <UploadCloud size={30} />
            </span>
            <h2 className="text-lg font-semibold mt-5">
              За цими фільтрами товарів немає
            </h2>
            <p className="text-sm text-muted mt-2 max-w-sm mx-auto">
              Змініть джерело, категорію, статус або пошуковий запит.
            </p>
            <button
              className="btn-secondary mt-5"
              onClick={() => { setQuery(""); setSearch(""); setSource(""); setCategory(""); setStatusFilter(""); setOffset(0); }}
            >
              Скинути фільтри
            </button>
          </div>
        )}
        {demo && !demoCards.length && (
          <p className="empty-state text-sm text-muted">
            У прикладі немає товарів із цими фільтрами.
          </p>
        )}
        {demo ? <footer className="table-footer">
          <span>
            {demo
              ? `${demoCards.length} прикладів · дані для демонстрації`
              : total
                ? `${offset + 1}–${Math.min(offset + 50, total)} із ${total}`
                : "0 товарів"}{" "}
            {!demo && "· зміни зберігаються після виходу з комірки"}
          </span>
          <div className="flex gap-1">
            <button
              className="icon-btn"
              aria-label="Попередня сторінка"
              disabled={demo || offset === 0 || loading || dirtyCount > 0}
              onClick={() => setOffset(Math.max(0, offset - 50))}
            >
              <ArrowLeft size={15} />
            </button>
            <button
              className="icon-btn"
              aria-label="Наступна сторінка"
              disabled={
                demo || offset + 50 >= total || loading || dirtyCount > 0
              }
              onClick={() => setOffset(offset + 50)}
            >
              <ArrowRight size={15} />
            </button>
          </div>
        </footer> : <CatalogPagination offset={offset} total={total} pageSize={pageSize}
          disabled={loading || dirtyCount > 0 || bulkBusy}
          onPage={(page) => { setSelected(new Set()); setOffset((page - 1) * pageSize); }}
          onPageSize={(size) => { setSelected(new Set()); setOffset(0); setPageSize(size); }}
        />}
      </div>
      {preview.target && previewCard && (
        <ProductPreview
          key={previewCard.id}
          card={previewCard}
          anchor={preview.target.anchor}
          focus={preview.target.focus}
          onKeep={preview.keep}
          onLeave={preview.leave}
          onBlur={preview.leaveFocus}
          onClose={preview.hide}
        />
      )}
      {history && (
        <ProductHistory
          workspace={workspace}
          onClose={() => setHistory(false)}
          onChanged={() => {
            void load();
            onUsage();
          }}
        />
      )}
      {(create || editCard) && (
        <Suspense
          fallback={
            <div role="status" className="panel p-4">
              <Spinner />
            </div>
          }
        >
          <ProductEditor
            initialCard={editCard}
            initialTab={editImages ? "images" : editIssue?.targetTab}
            initialIssue={editIssue}
            user={user}
            workspace={workspace}
            onClose={() => {
              setCreate(false);
              setEditCard(undefined);
              setEditIssue(undefined);
              setEditImages(false);
            }}
            onSaved={(card) => {
              const next = [card, ...cardsRef.current.filter((item) => item.id !== card.id)];
              publish(next);
              if (!pendingProducts(cacheScope).some((item) => item.id === card.id)) saveProducts(cacheScope, [card]);
              setPendingCount(pendingProducts(cacheScope).length);
              setDemo(false);
              setEditCard(undefined);
              setCreate(false);
              load();
              onUsage();
            }}
          />
        </Suspense>
      )}
      {enrichIds && permissions.canEditContent && <BatchEnrichmentModal
        count={enrichIds.length} scope={cacheScope} allowPricing={permissions.canEditPricingAndCost}
        resolveProducts={(signal) => resolveEnrichment(enrichIds, signal)}
        onSaved={(card) => {
          publish(cardsRef.current.map((item) => item.id === card.id ? card : item));
          setPendingCount(pendingProducts(cacheScope).length);
          onVersionsChange({ [card.id]: card.version });
        }}
        onComplete={() => { setSelected(new Set()); void load(); }}
        onClose={() => setEnrichIds(undefined)}
      />}
      {generate && (
        <GenerationModal
          user={user}
          workspace={workspace}
          onGenerated={(card) => {
            saveProducts(cacheScope, [card]);
            publish([card, ...cardsRef.current.filter((item) => item.id !== card.id)]);
            setTotal((count) => count + 1);
            setPendingCount(pendingProducts(cacheScope).length);
            onUsage();
          }}
          onClose={() => setGenerate(false)}
          onStarted={(id) => {
            localStorage.setItem("batch:" + workspace.id, id);
            window.dispatchEvent(new Event("batch-started"));
            setGenerate(false);
          }}
        />
      )}
      {confirmDelete && (
        <Modal title="Видалити вибрані товари?" busy={bulkBusy} onClose={() => setConfirmDelete(false)}>
          <p className="mb-4 text-sm">Вибрано {selected.size} {pluralizeUk(selected.size, ["товар", "товари", "товарів"])}. Товари можна відновити з кошика протягом 30 днів.</p>
          <div className="flex flex-wrap justify-end gap-2">
            <button className="btn-secondary" disabled={bulkBusy} onClick={() => setConfirmDelete(false)}>Скасувати</button>
            <button className="btn-primary" disabled={bulkBusy} onClick={() => void bulkAction("delete")}>Видалити товари</button>
          </div>
        </Modal>
      )}
    </>
  );

  function renderSort(column: CatalogSort, label: string) {
    const active = sort?.column === column;
    const numeric = numericColumns.has(column);
    return <th key={column} aria-sort={active ? sort.direction === "asc" ? "ascending" : "descending" : "none"}
      className={(numeric ? "text-right " : "") + (active ? "!bg-slate-100 !font-bold !text-slate-900 dark:!bg-slate-700 dark:!text-white" : "")}>
      <button type="button" className="whitespace-nowrap" disabled={dirtyCount > 0 || exporting}
        onClick={() => {
          setOffset(0); setSelected(new Set());
          setSort({ column, direction: active && sort.direction === "asc" ? "desc" : "asc" });
        }}>{label} <span aria-hidden="true" className={active ? "" : "opacity-40"}>{active ? sort.direction === "asc" ? "↑" : "↓" : "↕"}</span></button>
    </th>;
  }
}

function BatchProgress({
  workspace,
  onComplete,
}: {
  workspace: Workspace;
  onComplete: () => void;
}) {
  const [batchId, setBatchId] = useState(
    localStorage.getItem("batch:" + workspace.id),
  );
  const [state, setState] = useState<BatchState | null>(null);
  const [disconnected, setDisconnected] = useState(false);
  const complete = useRef(onComplete);
  complete.current = onComplete;
  useEffect(() => {
    const listener = () => {
      setState(null);
      setBatchId(localStorage.getItem("batch:" + workspace.id));
    };
    window.addEventListener("batch-started", listener);
    return () => window.removeEventListener("batch-started", listener);
  }, [workspace.id]);
  useEffect(() => {
    if (!batchId) return;
    const source = new EventSource(
      "/api/v1" + workspacePath(workspace.id, `/batches/${batchId}/events`),
      { withCredentials: true },
    );
    source.onmessage = (event) => {
      const next: BatchState = JSON.parse(event.data);
      setState(next);
      setDisconnected(false);
      if (["completed", "cancelled"].includes(next.status)) {
        source.close();
        localStorage.removeItem("batch:" + workspace.id);
        complete.current();
        if (next.status === "completed")
          next.errors
            ? toast.error(`Завершено з помилками: ${next.errors}`)
            : toast.success("Картки готові до перевірки");
      }
    };
    source.addEventListener("expired", () => {
      source.close();
      window.dispatchEvent(new Event("session-expired"));
    });
    source.addEventListener("security_locked", (event) => {
      source.close();
      window.dispatchEvent(
        new CustomEvent("workspace-security-locked", {
          detail: JSON.parse((event as MessageEvent).data),
        }),
      );
    });
    source.onerror = () => setDisconnected(true);
    return () => source.close();
  }, [batchId, workspace.id]);
  if (!batchId) return null;
  const finished = state && ["completed", "cancelled"].includes(state.status);
  return (
    <div className="panel p-5 mt-5">
      <div className="flex justify-between gap-3 items-center">
        <div className="flex items-center gap-3">
          <Sparkles className="text-brand" size={18} />
          <strong className="text-sm">
            {finished ? "Обробку завершено" : "AI працює над вашим каталогом"}
          </strong>
          {state && <Status value={state.status} />}
        </div>
        <button
          className="text-xs text-muted underline"
          onClick={async () => {
            if (finished) {
              setBatchId(null);
              return;
            }
            try {
              await request(
                workspacePath(workspace.id, `/batches/${batchId}/cancel`),
                json("POST"),
              );
            } catch (e) {
              showError(e);
            }
          }}
        >
          {finished ? "Приховати" : "Скасувати пакет"}
        </button>
      </div>
      <div className="progress-track mt-4">
        <div
          style={{ width: `${state ? (state.done / state.total) * 100 : 0}%` }}
        />
      </div>
      <div className="flex justify-between text-xs text-muted mt-2">
        <span>
          {disconnected
            ? "Зв’язок перервано. Відновлюємо…"
            : `${state?.done || 0} / ${state?.total || "…"} фото`}
        </span>
        <span>{state?.errors || 0} помилок</span>
      </div>
      {state?.errors ? (
        <ul className="mt-3 max-h-24 overflow-auto text-xs text-amber-700 dark:text-amber-300">
          {state.items
            .filter((i) => i.status === "error")
            .map((i) => (
              <li key={i.id} className="py-1">
                {i.filename}: {i.message}
              </li>
            ))}
        </ul>
      ) : null}
    </div>
  );
}
