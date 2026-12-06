import { showError } from "./notices";
import {
  useCallback,
  useEffect,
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
import { Spinner, Status } from "./components";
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
import { demoCatalog, originLabels } from "./demoCatalog";
import {
  cardInput,
  type BatchState,
  type Card,
  type ProductCard,
  type User,
  type Workspace,
} from "./types";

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
  onUsage,
}: {
  user: User;
  workspace: Workspace;
  selected: Set<string>;
  setSelected: (ids: Set<string>) => void;
  onExport: () => void;
  onUsage: () => void;
}) {
  const [cards, setCards] = useState<Card[]>([]);
  const cardsRef = useRef(cards);
  const saving = useRef(Promise.resolve());
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [source, setSource] = useState("");
  const [category, setCategory] = useState("");
  const [view, setView] = useState<"table" | "grid">("table");
  const [demo, setDemo] = useState(false);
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
  useEffect(() => {
    if (dirtyCount > 0) return;
    const timer = setTimeout(() => {
      setSearch(query);
      setOffset(0);
    }, 250);
    return () => clearTimeout(timer);
  }, [query, dirtyCount]);
  const load = useCallback(async () => {
    const requestId = ++sequence.current;
    setLoading(true);
    setError("");
    try {
      const data = await request<{
        items: Card[];
        total: number;
        summary?: NonNullable<typeof summary>;
      }>(
        `${scope}/products?q=${encodeURIComponent(search)}&offset=${offset}&limit=50&source=${encodeURIComponent(source)}&category=${encodeURIComponent(category)}`,
      );
      if (requestId !== sequence.current) return;
      cardsRef.current = data.items;
      setCards(data.items);
      setTotal(data.total);
      setSummary(data.summary || null);
    } catch (e) {
      if (requestId === sequence.current) setError((e as Error).message);
    } finally {
      if (requestId === sequence.current) setLoading(false);
    }
  }, [scope, search, offset, source, category]);
  useEffect(() => {
    load();
  }, [load]);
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
      onExport();
    } catch (cause) {
      showError(cause);
    } finally {
      exportLock.current = false;
      setExporting(false);
    }
  }, [onExport, preview.hide, workspace, demo]);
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
        const updated = await request<Card>(
          `${scope}/products/${id}`,
          json("PUT", {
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
            version: current.version,
          }),
        );
        cardsRef.current = cardsRef.current.map((c) =>
          c.id === id ? updated : c,
        );
        setCards(cardsRef.current);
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
      await request(`${scope}/products/${card.id}/duplicate`, json("POST"));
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

  async function bulkUpdate(updates: Partial<ProductCard>) {
    if (!selected.size || !updates.status) return;
    setBulkBusy(true);
    try {
      await request(`${scope}/products/bulk`, json("PATCH", {
        updates: cards
          .filter((card) => selected.has(card.id))
          .map((card) => ({ id: card.id, version: card.version, status: updates.status })),
      }));
      toast.success("Статус оновлено для обраних товарів");
      await load();
    } catch (e) {
      showError(e);
    } finally {
      setBulkBusy(false);
    }
  }

  async function bulkDuplicate() {
    if (!selected.size) return;
    setBulkBusy(true);
    try {
      await Promise.all(
        cards
          .filter((card) => selected.has(card.id))
          .slice(0, 50)
          .map((card) => request(`${scope}/products/${card.id}/duplicate`, json("POST"))),
      );
      toast.success("Обрані товари дубльовано");
      setSelected(new Set());
      await load();
      onUsage();
    } catch (e) {
      showError(e);
    } finally {
      setBulkBusy(false);
    }
  }

  async function bulkDelete() {
    if (!selected.size) return;
    if (!window.confirm(`Перемістити ${selected.size} товарів до кошика?`)) return;
    setBulkBusy(true);
    try {
      await Promise.all(
        cards
          .filter((card) => selected.has(card.id))
          .map((card) => request(`${scope}/products/${card.id}`, json("DELETE"))),
      );
      toast.success("Обрані товари переміщено до кошика");
      setSelected(new Set());
      await load();
      onUsage();
    } catch (e) {
      showError(e);
    } finally {
      setBulkBusy(false);
    }
  }
  const allChecked = cards.length > 0 && cards.every((c) => selected.has(c.id));
  const someChecked = cards.some((card) => selected.has(card.id));
  useEffect(() => {
    if (selectAll.current)
      selectAll.current.indeterminate = someChecked && !allChecked;
  }, [allChecked, someChecked]);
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
            Каталог товарів{" "}
            <span className="count-pill">
              {demo ? demoCards.length : total}
            </span>
          </h1>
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
          <button className="btn-secondary" onClick={() => setCreate(true)}>
            <Plus size={16} /> Додати товар
          </button>
          <button className="btn-primary" onClick={() => setGenerate(true)}>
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
        {!demo && (
          <BulkActionsToolbar
            selectedCount={selected.size}
            selectedProducts={cards
              .filter((card) => selected.has(card.id))
              .map((card) => ({
                id: card.id,
                sku: card.sku,
                description: card.description,
                status: card.status,
                image_url: card.image_url,
                marketplace_readiness: card.marketplace_readiness,
                name: card.title,
                price: card.price == null ? null : Number(card.price),
                stock_quantity: card.stock ?? null,
              }))}
            onBulkUpdate={bulkUpdate}
            onBulkDelete={bulkDelete}
            onBulkDuplicate={bulkDuplicate}
            onBulkExport={async () => { await openExport(); }}
            onClearSelection={() => setSelected(new Set())}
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
            onEdit={setEditCard}
            canEdit={!exporting && can(workspace, "products:write")}
          />
        ) : (
          <div className="overflow-x-auto">
            <table
              className="data-table"
              aria-label="Редактор каталогу товарів"
              aria-busy={loading}
            >
              <thead>
                <tr>
                  <th className="w-10">
                    <input
                      type="checkbox"
                      ref={selectAll}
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
                  <th>ТОВАР</th>
                  <th>АРТИКУЛ</th>
                  <th className="min-w-64">ОПИС</th>
                  <th className="text-right">ЦІНА</th>
                  <th>СТАТУС</th>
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
                            src={card.image_url || card.image_urls[0]}
                            title={card.title}
                          />
                        </button>
                        <div className="min-w-0 flex-1">
                          <DraftCell
                            card={card}
                            field="title"
                            user={user}
                            onSave={saveCell}
                            register={register}
                            onDirty={onDirty}
                          />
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
                    <td className="font-mono text-xs whitespace-nowrap">
                      {card.sku}
                    </td>
                    <td>
                      <DraftCell
                        card={card}
                        field="description"
                        user={user}
                        onSave={saveCell}
                        register={register}
                        onDirty={onDirty}
                      />
                    </td>
                    <td className="w-32">
                      <DraftCell
                        card={card}
                        field="price"
                        user={user}
                        onSave={saveCell}
                        register={register}
                        onDirty={onDirty}
                      />
                      <span className="block text-right text-[10px] text-muted pr-2">
                        {card.currency}
                      </span>
                    </td>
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
                          !can(workspace, "products:write")
                        }
                        onClick={() => {
                          preview.hide();
                          setEditCard(card);
                        }}
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        className="icon-btn text-muted"
                        aria-label={`Дублювати ${card.sku}`}
                        disabled={dirtyCount > 0 || exporting || !can(workspace, "products:write")}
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
                          !can(workspace, "products:trash")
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
        {!loading && !cards.length && !error && !demo && (
          <div className="empty-state">
            <span className="empty-icon">
              <UploadCloud size={30} />
            </span>
            <h2 className="text-lg font-semibold mt-5">
              {search || source || category
                ? "За цими фільтрами товарів немає"
                : "Тут починається ваш асортимент"}
            </h2>
            <p className="text-sm text-muted mt-2 max-w-sm mx-auto">
              {search || source || category
                ? "Змініть джерело, категорію або пошуковий запит."
                : "Додайте перший товар вручну або завантажте фото. AI допоможе з назвою та описом."}
            </p>
            <button
              className="btn-primary mt-5"
              onClick={() => setCreate(true)}
            >
              <Plus size={16} /> Створити перший товар
            </button>
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              <button className="btn-secondary" onClick={() => setGenerate(true)}>
                <Sparkles size={15} /> Генерувати з AI
              </button>
              <button className="btn-secondary" onClick={() => setCreate(true)}>
                <UploadCloud size={15} /> Імпорт Excel
              </button>
              <button className="btn-secondary" onClick={() => { location.hash = "#settings"; }}>
                <FileEdit size={15} /> Google Таблиці
              </button>
            </div>
          </div>
        )}
        {demo && !demoCards.length && (
          <p className="empty-state text-sm text-muted">
            У прикладі немає товарів із цими фільтрами.
          </p>
        )}
        <footer className="table-footer">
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
        </footer>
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
            user={user}
            workspace={workspace}
            onClose={() => {
              setCreate(false);
              setEditCard(undefined);
            }}
            onSaved={() => {
              setDemo(false);
              setEditCard(undefined);
              setCreate(false);
              load();
              onUsage();
            }}
          />
        </Suspense>
      )}
      {generate && (
        <GenerationModal
          user={user}
          workspace={workspace}
          onClose={() => setGenerate(false)}
          onStarted={(id) => {
            localStorage.setItem("batch:" + workspace.id, id);
            window.dispatchEvent(new Event("batch-started"));
            setGenerate(false);
          }}
        />
      )}
    </>
  );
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
