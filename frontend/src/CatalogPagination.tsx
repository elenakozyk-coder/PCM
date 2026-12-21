import { pluralizeUk } from "./formatters";
import { PCM_STORAGE_KEYS } from "./storageKeys";

export const pageSizes = [20, 50, 100] as const;
export type PageSize = (typeof pageSizes)[number];

export function getPageSize(): PageSize {
  try {
    const value = Number(localStorage.getItem(PCM_STORAGE_KEYS.CATALOG_PAGE_SIZE));
    return pageSizes.find((size) => size === value) ?? 20;
  } catch {
    return 20;
  }
}

export function CatalogPagination({ offset, total, pageSize, disabled, onPage, onPageSize }: {
  offset: number;
  total: number;
  pageSize: PageSize;
  disabled: boolean;
  onPage: (page: number) => void;
  onPageSize: (size: PageSize) => void;
}) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(pageCount, Math.floor(offset / pageSize) + 1);
  const pages = [...new Set([1, page - 1, page, page + 1, pageCount])]
    .filter((index) => index >= 1 && index <= pageCount).sort((a, b) => a - b);
  return (
    <footer className="table-footer flex flex-wrap gap-3">
      <span>Показано {total ? offset + 1 : 0}–{Math.min(offset + pageSize, total)} із {total} {pluralizeUk(total, ["товару", "товарів", "товарів"])}</span>
      <label className="flex items-center gap-2">Товарів на сторінці
        <select className="input py-1" value={pageSize} disabled={disabled}
          onChange={(event) => {
            const size = Number(event.target.value) as PageSize;
            try { localStorage.setItem(PCM_STORAGE_KEYS.CATALOG_PAGE_SIZE, String(size)); } catch { /* Use the current session preference. */ }
            onPageSize(size);
          }}>
          {pageSizes.map((size) => <option key={size} value={size}>{size}</option>)}
        </select>
      </label>
      <nav aria-label="Сторінки каталогу" className="flex flex-wrap items-center gap-1">
        <button type="button" className="icon-btn" aria-label="Перша сторінка" disabled={disabled || page === 1} onClick={() => onPage(1)}>«</button>
        <button type="button" className="icon-btn" aria-label="Попередня сторінка" disabled={disabled || page === 1} onClick={() => onPage(page - 1)}>‹</button>
        {pages.map((number, index) => (
          <span key={number} className="flex items-center gap-1">
            {index > 0 && number - pages[index - 1] > 1 && <span aria-hidden="true">…</span>}
            <button type="button" className={"icon-btn " + (number === page ? "bg-emerald-100 font-semibold dark:bg-emerald-950" : "")}
              aria-label={`Сторінка ${number}`} aria-current={number === page ? "page" : undefined}
              disabled={disabled || number === page} onClick={() => onPage(number)}>{number}</button>
          </span>
        ))}
        <button type="button" className="icon-btn" aria-label="Наступна сторінка" disabled={disabled || page === pageCount} onClick={() => onPage(page + 1)}>›</button>
        <button type="button" className="icon-btn" aria-label="Остання сторінка" disabled={disabled || page === pageCount} onClick={() => onPage(pageCount)}>»</button>
      </nav>
    </footer>
  );
}
