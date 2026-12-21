import { useCallback, useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Boxes, Search } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { ApiError, request, workspacePath } from "./api";
import { Modal, Status } from "./components";
import { formatUAH } from "./formatters";
import { productBrand } from "./pcmProduct";
import { can } from "./permissions";
import { cachedServerProducts, loadProducts, pendingProducts } from "./productStorageService";
import type { Card, Workspace } from "./types";
import { usePermissions } from "./usePermissions";
import { ProductImage } from "./grid/ProductPreview";

const actions = [
  { title: "Дашборд", path: "/dashboard" },
  { title: "Каталог товарів", path: "/products" },
  { title: "Створити новий товар", path: "/products/new" },
  { title: "Склади та залишки", path: "/inventory" },
  { title: "Маркетплейси (Rozetka, Prom.ua, Monomarket)", path: "/marketplaces" },
  { title: "Експорт YML / XML фіду", path: "/marketplaces?section=feed" },
  { title: "Журнал операцій", path: "/logs" },
  { title: "Команда та ролі", path: "/team" },
  { title: "Налаштування", path: "/settings" },
];

export function CommandPalette({ workspace, userId, onClose, onSelectProduct, onCreate }: {
  workspace: Workspace;
  userId: string;
  onClose: () => void;
  onSelectProduct: (product: Card) => void;
  onCreate: () => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const scope = { workspaceId: workspace.id, userId, role: workspace.role };
  const readCache = useCallback(() => ({
    all: loadProducts(scope),
    server: cachedServerProducts(scope),
    pending: pendingProducts(scope),
  }), [workspace.id, userId, workspace.role]);
  const [local, setLocal] = useState(readCache);
  const [remote, setRemote] = useState<{ query: string; items: Card[] }>();
  const search = query.trim().toLocaleLowerCase("uk");
  const permissions = usePermissions(workspace);

  useEffect(() => {
    const refresh = () => setLocal(readCache());
    window.addEventListener("pcm-catalog-cache", refresh);
    window.addEventListener("catalog-updated", refresh);
    window.addEventListener("storage", refresh);
    return () => {
      window.removeEventListener("pcm-catalog-cache", refresh);
      window.removeEventListener("catalog-updated", refresh);
      window.removeEventListener("storage", refresh);
    };
  }, [readCache]);

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void request<{ items: Card[] }>(
        workspacePath(workspace.id, `/products?q=${encodeURIComponent(search)}&limit=20&search_fields=command`),
        { signal: controller.signal },
      ).then(({ items }) => {
        if (!controller.signal.aborted) setRemote({ query: search, items });
      }).catch((cause: unknown) => {
        if (cause instanceof ApiError && cause.status === 403 && !controller.signal.aborted) {
          setLocal({ all: [], server: [], pending: [] });
        }
      });
    }, search ? 180 : 0);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [search, workspace.id]);

  const products = [...new Map([
    ...local.server,
    ...(remote?.query === search ? remote.items : []),
    ...local.pending,
  ].map((card) => [card.id, card])).values()].filter((card) => {
    const brand = productBrand(card.attributes);
    return [card.title, card.sku, card.category, brand, card.attributes?.brand, card.attributes?.["Бренд"]]
      .some((value) => String(value ?? "").toLocaleLowerCase("uk").includes(search));
  }).slice(0, 20);
  const visibleActions = actions.filter(({ title, path }) =>
    (path !== "/products/new" || permissions.canCreateProduct) &&
    (path !== "/inventory" || can(workspace, "inventory:read")) &&
    (path !== "/logs" || can(workspace, "products:export")) &&
    (path !== "/marketplaces?section=feed" || can(workspace, "products:export")) &&
    title.toLocaleLowerCase("uk").includes(search),
  );
  const results = [
    ...visibleActions.map((action) => ({ ...action, id: action.path, product: undefined,
      select: () => action.path === "/products/new" ? onCreate() : navigate(action.path) })),
    ...products.map((product) => ({ title: product.title, id: product.id, product,
      select: () => onSelectProduct(product) })),
  ];
  const active = results.length ? Math.max(0, Math.min(activeIndex, results.length - 1)) : -1;

  function select(index: number) {
    if (!results[index]) return;
    onClose();
    results[index].select();
  }

  function handleKeyDown(event: ReactKeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (!results.length || active < 0) return;
    if (event.key === "Enter") {
      event.preventDefault();
      select(active);
    }
    if (["ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      const next = (active + (event.key === "ArrowUp" ? -1 : 1) + results.length) % results.length;
      setActiveIndex(next);
      document.getElementById(`command-${next}`)?.scrollIntoView({ block: "nearest" });
    }
  }

  return (
    <Modal title="Швидкий пошук" onClose={onClose}>
      <div onKeyDown={handleKeyDown}>
      <label className="search-box mb-3">
        <Search size={17} />
        <input
          autoFocus aria-label="Швидкий пошук товарів і дій"
          placeholder="Назва, SKU, категорія, бренд або дія…"
          value={query} maxLength={200}
          aria-controls="command-results"
          aria-activedescendant={active < 0 ? undefined : `command-${active}`}
          onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); }}
        />
      </label>
      <div id="command-results" role="listbox" aria-label="Результати пошуку" className="max-h-[55vh] overflow-y-auto">
        {results.map(({ id, title, product }, index) => {
          const brand = product ? productBrand(product.attributes) : "";
          const subtitle = product ? [product.sku, product.category, brand].filter(Boolean).join(" · ") : "";
          return (
          <button key={id} id={`command-${index}`} type="button" role="option" aria-selected={active === index}
            className={`flex w-full min-w-0 items-center gap-3 rounded-lg p-3 text-left ${active === index ? "bg-slate-100 dark:bg-slate-800" : ""}`}
            onMouseEnter={() => setActiveIndex(index)} onClick={() => select(index)}>
            {product ? <ProductImage title={product.title} src={product.image_urls[0] || product.image_url} />
              : <Boxes size={18} className="shrink-0 text-brand" />}
            <span className="flex-1 min-w-0">
              <span className="block truncate font-semibold">{title}</span>
              {product && <span className="block truncate text-xs font-mono text-muted">{subtitle}</span>}
            </span>
            {product && <span className="hidden sm:grid shrink-0 justify-items-end gap-1 text-xs">
              {product.currency === "UAH"
                ? formatUAH(product.price == null ? null : Number(product.price))
                : product.price == null ? "—" : `${Number(product.price).toLocaleString("uk-UA")} ${product.currency}`}
              <Status value={product.status} />
            </span>}
          </button>
          );
        })}
        {!results.length && <p className="p-4 text-sm text-muted">Нічого не знайдено</p>}
      </div>
      </div>
    </Modal>
  );
}
