import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Image as ImageIcon, X } from "lucide-react";
import type { Card } from "../types";
import { useProductImage } from "../useProductImage";

export function ProductImage({
  src,
  title,
  preview = false,
}: {
  src?: string | null;
  title: string;
  preview?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const image = useProductImage(src);
  useEffect(() => setFailed(false), [image]);
  return (
    <div className={preview ? "preview-image" : "product-image"}>
      {image && !failed ? (
        <img
          src={image}
          alt={preview ? title : ""}
          loading={preview ? "eager" : "lazy"}
          onError={() => setFailed(true)}
        />
      ) : (
        <ImageIcon size={preview ? 34 : 20} aria-label="Фото відсутнє" />
      )}
    </div>
  );
}

export function useProductPreview() {
  const [target, setTarget] = useState<{
    id: string;
    anchor: HTMLElement;
    focus: boolean;
  } | null>(null);
  const active = useRef<typeof target>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    if (closeTimer.current) clearTimeout(closeTimer.current);
    timer.current = null;
    closeTimer.current = null;
    const previous = active.current;
    const focused =
      previous &&
      document
        .getElementById(`preview-${previous.id}`)
        ?.contains(document.activeElement);
    active.current = null;
    setTarget(null);
    if (focused && previous.anchor.isConnected) {
      previous.anchor
        .querySelector<HTMLButtonElement>("[data-product-preview-trigger]")
        ?.focus({ preventScroll: true });
      // Restoring row focus must not reopen the preview after Escape.
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);
  const keep = useCallback(() => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  }, []);
  const show = useCallback(
    (id: string, anchor: HTMLElement) => {
      keep();
      if (active.current?.id === id) return;
      hide();
      timer.current = setTimeout(() => {
        timer.current = null;
        if (anchor.isConnected && !document.querySelector('[role="dialog"]')) {
          active.current = { id, anchor, focus: false };
          setTarget(active.current);
        }
      }, 2000);
    },
    [hide, keep],
  );
  const open = useCallback(
    (id: string, anchor: HTMLElement) => {
      hide();
      active.current = { id, anchor, focus: true };
      setTarget(active.current);
    },
    [hide],
  );
  const leave = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    keep();
    const panel =
      active.current && document.getElementById(`preview-${active.current.id}`);
    if (panel?.contains(document.activeElement)) return;
    // Allow crossing the small gap from the table row into its floating gallery.
    closeTimer.current = setTimeout(hide, 250);
  }, [hide, keep]);
  const leaveFocus = useCallback(
    (next: EventTarget | null) => {
      const current = active.current;
      const panel = current && document.getElementById(`preview-${current.id}`);
      if (
        next instanceof Node &&
        (panel?.contains(next) || current?.anchor.contains(next))
      )
        keep();
      else hide();
    },
    [hide, keep],
  );
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    const scroll = (event: Event) => {
      const panel =
        active.current &&
        document.getElementById(`preview-${active.current.id}`);
      // Explicit photo galleries stay pinned while the user inspects them.
      // Mobile focus/scroll settling must not remove the tapped controls.
      if (active.current?.focus) return;
      if (!(event.target instanceof Node && panel?.contains(event.target)))
        hide();
    };
    const outside = (event: PointerEvent) => {
      const current = active.current;
      const panel = current && document.getElementById(`preview-${current.id}`);
      if (
        event.target instanceof Node &&
        !panel?.contains(event.target) &&
        !current?.anchor.contains(event.target)
      )
        hide();
    };
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("resize", hide);
    window.addEventListener("keydown", keydown, true);
    window.addEventListener("blur", hide);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      if (closeTimer.current) clearTimeout(closeTimer.current);
      active.current = null;
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("keydown", keydown, true);
      window.removeEventListener("blur", hide);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [hide]);
  return { target, show, hide, open, keep, leave, leaveFocus };
}

export function ProductPreview({
  card,
  anchor,
  focus = false,
  onKeep,
  onLeave,
  onBlur,
  onClose,
}: {
  card: Card;
  anchor: HTMLElement;
  focus?: boolean;
  onKeep: () => void;
  onLeave: () => void;
  onBlur: (next: EventTarget | null) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const [photo, setPhoto] = useState(0);
  const photos = [
    ...new Set(
      [...card.image_urls, card.image_url].filter((url): url is string =>
        Boolean(url),
      ),
    ),
  ];
  const index = Math.min(photo, Math.max(0, photos.length - 1));
  const gallery = photos.length > 1;
  function move(direction: number) {
    setPhoto((index + direction + photos.length) % photos.length);
  }
  useEffect(() => {
    if (focus && gallery)
      ref.current
        ?.querySelector<HTMLButtonElement>("[data-gallery-next]")
        ?.focus({ preventScroll: true });
  }, [focus, gallery]);
  const [position, setPosition] = useState({ top: 12, left: 12 });
  useLayoutEffect(() => {
    const rect = anchor.getBoundingClientRect();
    const box = ref.current!.getBoundingClientRect();
    const below = rect.bottom + 8;
    setPosition({
      left: Math.max(
        12,
        Math.min(window.innerWidth - box.width - 12, rect.left + 72),
      ),
      top: Math.max(
        12,
        Math.min(
          window.innerHeight - box.height - 12,
          below + box.height < window.innerHeight
            ? below
            : rect.top - box.height - 8,
        ),
      ),
    });
  }, [anchor, card]);
  return createPortal(
    <aside
      id={`preview-${card.id}`}
      role={gallery ? "region" : "tooltip"}
      aria-label={gallery ? `Перегляд товару ${card.sku}` : undefined}
      data-product-preview
      ref={ref}
      className="hover-card"
      style={position}
      onMouseEnter={onKeep}
      onMouseLeave={onLeave}
      onFocus={onKeep}
      onBlur={(event) => onBlur(event.relatedTarget)}
      onKeyDown={(event) => {
        if (!gallery || event.altKey || event.ctrlKey || event.metaKey) return;
        if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
          event.preventDefault();
          event.stopPropagation();
          move(event.key === "ArrowRight" ? 1 : -1);
        }
      }}
    >
      {gallery && (
        <div className="flex items-center justify-between mb-3">
          <span className="text-[10px] font-semibold tracking-wider text-muted">
            ФОТО ТОВАРУ
          </span>
          <button
            type="button"
            className="icon-btn text-muted"
            aria-label="Закрити перегляд фото"
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>
      )}
      <div
        role={gallery ? "group" : undefined}
        aria-roledescription={gallery ? "карусель" : undefined}
        aria-label={gallery ? `Фото товару ${card.sku}` : undefined}
      >
        <ProductImage
          key={photos[index] || "empty"}
          src={photos[index]}
          title={
            card.image_metadata?.[photos[index]]?.altText || (gallery
              ? `${card.title} — фото ${index + 1} з ${photos.length}`
              : card.title)
          }
          preview
        />
        {gallery && (
          <div className="flex items-center justify-between mt-3">
            <button
              type="button"
              className="icon-btn text-muted"
              aria-label="Попереднє фото"
              onClick={() => move(-1)}
            >
              <ChevronLeft size={18} aria-hidden="true" />
            </button>
            <span
              className="text-xs text-muted tabular-nums"
              aria-live="polite"
              aria-atomic="true"
            >
              Фото {index + 1} з {photos.length}
            </span>
            <button
              type="button"
              className="icon-btn text-muted"
              data-gallery-next
              aria-label="Наступне фото"
              onClick={() => move(1)}
            >
              <ChevronRight size={18} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
      <div className="mt-4 text-xs text-muted">{card.sku}</div>
      <h3 className="font-semibold mt-1 line-clamp-2">{card.title}</h3>
      <p className="text-xs text-muted mt-2 line-clamp-3">
        {card.short_summary || card.description || "Опис ще не додано"}
      </p>
      <div className="font-semibold text-brand mt-3">
        {card.price === null
          ? "Ціну не визначено"
          : `${card.price} ${card.currency}`}
      </div>
    </aside>,
    document.body,
  );
}
