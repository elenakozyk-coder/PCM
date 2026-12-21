import { ImageIcon, Pencil } from "lucide-react";
import { Status, MarketplaceChip } from "./components";
import { originLabels } from "./demoCatalog";
import { useProductImage } from "./useProductImage";
import { calculateProductMetrics } from "./financeUtils";
import { formatUAH } from "./formatters";
import { toProduct } from "./pcmProduct";
import { ValidationIssues } from "./ValidationIssues";
import { validateProductForMarketplaces } from "./validateProductForMarketplaces";
import { latestSyncResults, MARKETPLACE_LABELS, syncStatusLabels } from "./marketplaceSyncService";

function CardCover({ card }: { card: Card }) {
  const url = useProductImage(card.image_urls[0] || card.image_url, card.id);
  if (!url) return <ImageIcon size={36} className="text-muted" />;
  const cover = card.image_urls[0] || card.image_url;
  return <img src={url} alt={cover && card.image_metadata?.[cover]?.altText || card.title}
    loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />;
}
import { getMarketplaceReadiness, getAllCategories } from "./categorySchemas";
import type { Card, MarketplaceReadiness, ValidationIssue } from "./types";

export function ProductCards({
  cards,
  selected,
  onSelect,
  onEdit,
  onPhoto,
  onIssue,
  canEdit,
  demo = false,
}: {
  cards: Card[];
  selected: Set<string>;
  onSelect: (card: Card) => void;
  onEdit: (card: Card) => void;
  onPhoto?: (card: Card) => void;
  onIssue?: (card: Card, issue: ValidationIssue) => void;
  canEdit: boolean;
  demo?: boolean;
}) {
  const allCategories = getAllCategories();

  function computeReadiness(card: Card): Record<string, MarketplaceReadiness> {
    const readiness: Record<string, MarketplaceReadiness> = {};
    const enabledMarketplaces = Object.entries(card.marketplaces || {}).filter(
      ([, v]) => v
    );
    const payload = {
      ...card,
      attributes: card.attributes,
    };
    for (const [mp] of enabledMarketplaces) {
      if (allCategories.includes(card.category)) {
        readiness[mp] = getMarketplaceReadiness(card.category, mp, payload);
      } else {
        readiness[mp] = { status: "not_enabled", missing_fields: [], invalid_fields: [] };
      }
    }
    return readiness;
  }

  return (
    <div
      className="product-cards"
      aria-label={demo ? "Приклади товарів" : "Картки товарів"}
    >
      {cards.map((card) => {
        const readiness = computeReadiness(card);
        const enabledMarketplaces = Object.keys(readiness);
        const product = toProduct(card);
        const economics = calculateProductMetrics(product.price, product.costPrice);
        const issues = validateProductForMarketplaces(product);
        const sync = demo ? [] : [...latestSyncResults(card.workspace_id, card.id, card.version)];
        return (
          <article
            key={card.id}
              className={`catalog-card flex h-full min-w-0 flex-col ${selected.has(card.id) && !demo ? "selected" : ""}`}
          >
            <div className="catalog-card-visual h-[164px] min-h-[164px]">
              {!demo && (
                <input
                  type="checkbox"
                  aria-label={`Вибрати ${card.sku}`}
                  checked={selected.has(card.id)}
                  onChange={() => onSelect(card)}
                />
              )}
              {!product.images.length && !demo && canEdit && onPhoto ? (
                <button type="button" className="flex h-full w-full flex-col items-center justify-center gap-2 text-sm text-muted"
                  onClick={() => onPhoto(card)}><ImageIcon size={36} /> Без фото · Додати</button>
              ) : <CardCover card={card} />}
            </div>
            <div className="catalog-card-body">
              <div className="flex justify-between items-center gap-2">
                <span className="min-w-0 max-w-[140px] truncate text-[11px] font-mono text-muted" title={card.sku}>
                  {card.sku}
                </span>
                <Status value={card.status} />
              </div>
              <h3 className="line-clamp-2 min-h-[2.5rem] break-words" title={card.title}>{card.title}</h3>
              <p className="max-w-[140px] truncate text-[10px] text-muted mt-1" title={card.category}>
                {card.category || "Без категорії"} ·{" "}
                {originLabels[card.origin || "unknown"] || "Не визначено"}
              </p>
              {enabledMarketplaces.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {enabledMarketplaces.map((mp) => (
                    <MarketplaceChip key={mp} marketplace={mp} readiness={readiness[mp]} compact />
                  ))}
                </div>
              )}
              {sync.length > 0 && <ul className="mt-2 flex flex-wrap gap-1 text-[10px]">
                {sync.map(([channel, { mode, status }]) => <li key={channel}
                  className={`max-w-[140px] truncate rounded-md border px-2 py-1 ${status === "synced" ? "text-brand" : "text-amber-700 dark:text-amber-200"}`}
                  title={`${MARKETPLACE_LABELS[channel]} · ${syncStatusLabels[status]}`}>
                  {MARKETPLACE_LABELS[channel]} · {syncStatusLabels[status]}{mode === "sandbox" ? " · тест" : ""}
                </li>)}
              </ul>}
              <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                  <div><dt className="text-muted">Собівартість</dt><dd>{formatUAH(product.costPrice)}</dd></div>
                  <div><dt className="text-muted">Маржа</dt><dd>{economics.formattedMargin}</dd></div>
                  <div><dt className="text-muted">Залишок</dt><dd>{card.stock ?? "—"}</dd></div>
                </dl>
              </div>
              {!demo && canEdit && onIssue && issues.length > 0 && (
                <details className="mt-3 text-xs">
                  <summary className="cursor-pointer text-amber-700 dark:text-amber-300">Перевірка маркетплейсів · {issues.length}</summary>
                  <ValidationIssues issues={issues} onSelect={(issue) => onIssue(card, issue)} />
                </details>
              )}
              <div className="mt-4 flex items-end justify-between gap-2">
                <span className="catalog-card-price">
                  {card.currency === "UAH" ? formatUAH(card.price == null ? null : product.price)
                    : card.price == null ? "—" : `${product.price.toLocaleString("uk-UA")} ${card.currency}`}
                </span>
                {!demo && (
                  <button
                    className="btn-primary py-2 text-xs"
                    aria-label={`Редагувати ${card.sku}`}
                    disabled={!canEdit}
                    onClick={() => onEdit(card)}
                  >
                    <Pencil size={14} /> Редагувати
                  </button>
                )}
                {demo && <span className="text-[9px] text-muted">ПРИКЛАД</span>}
              </div>
            </div>
          </article>
        );
      })}
    </div>
  );
}
