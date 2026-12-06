import { ImageIcon, Pencil, Package } from "lucide-react";
import { Status, MarketplaceChip } from "./components";
import { originLabels } from "./demoCatalog";
import { getMarketplaceReadiness, getAllCategories } from "./categorySchemas";
import type { Card, MarketplaceReadiness } from "./types";

export function ProductCards({
  cards,
  selected,
  onSelect,
  onEdit,
  canEdit,
  demo = false,
}: {
  cards: Card[];
  selected: Set<string>;
  onSelect: (card: Card) => void;
  onEdit: (card: Card) => void;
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
        return (
          <article
            key={card.id}
            className={`catalog-card ${selected.has(card.id) && !demo ? "selected" : ""}`}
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
              {card.image_url || card.image_urls[0] ? (
                <img
                  src={card.image_url || card.image_urls[0]}
                  alt={card.title}
                  loading="lazy"
                  onError={(event) => {
                    event.currentTarget.hidden = true;
                  }}
                />
              ) : (
                <ImageIcon size={36} className="text-muted" />
              )}
            </div>
            <div className="catalog-card-body">
              <div className="flex justify-between items-center gap-2">
                <span className="text-[9px] font-mono text-muted">
                  {card.sku}
                </span>
                <Status value={card.status} />
              </div>
              <h3>{card.title}</h3>
              <p className="text-[10px] text-muted mt-1">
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
              <div className="mt-4 border-t border-slate-100 pt-3 dark:border-slate-800">
                <div className="mb-2 text-[9px] font-bold uppercase tracking-wider text-muted">ОСНОВНА ІНФОРМАЦІЯ</div>
                <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                  <div><dt className="text-muted">Назва</dt><dd className="truncate font-medium">{card.title}</dd></div>
                  <div><dt className="text-muted">SKU</dt><dd className="font-mono">{card.sku}</dd></div>
                  <div><dt className="text-muted">Ціна</dt><dd className="font-semibold">{card.price == null ? "—" : `${Number(card.price).toLocaleString("uk-UA")} ${card.currency}`}</dd></div>
                  <div><dt className="text-muted">Собівартість</dt><dd>{card.cost_price == null ? "—" : `${Number(card.cost_price).toLocaleString("uk-UA")} ${card.currency}`}</dd></div>
                  <div><dt className="text-muted">Маржа</dt><dd>{card.price != null && card.cost_price != null ? `${(Number(card.price) - Number(card.cost_price)).toLocaleString("uk-UA")} ${card.currency}` : "—"}</dd></div>
                  <div><dt className="text-muted">Залишок</dt><dd>{card.stock ?? "—"}</dd></div>
                </dl>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {(["PROM", "RZK", "SHEETS", "EXCEL"] as const).map((channel) => (
                  <span key={channel} className="rounded-md border border-slate-200 px-2 py-1 text-[9px] font-bold text-muted dark:border-slate-700">{channel}</span>
                ))}
              </div>
              <div className="mt-4 flex items-end justify-between gap-2">
                <span className="catalog-card-price">
                  {card.price === null
                    ? "—"
                    : Number(card.price).toLocaleString("uk-UA", {
                        maximumFractionDigits: 2,
                      })}
                  <small>{card.currency}</small>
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
