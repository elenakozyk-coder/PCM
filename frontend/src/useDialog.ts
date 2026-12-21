import { useEffect, useRef, type RefObject } from "react";

function restoreFocus(element: HTMLElement | null) {
  if (!element?.isConnected) return;
  if (!element.matches(":disabled,[aria-disabled='true']")) {
    element.focus();
    return;
  }
  // A catalogue refresh can temporarily disable the button that opened a dialog.
  // Restore it once enabled, unless the user has already moved elsewhere.
  const stop = () => {
    observer.disconnect();
    window.clearTimeout(timeout);
    for (const event of ["pointerdown", "keydown", "focusin"])
      document.removeEventListener(event, stop, true);
  };
  const observer = new MutationObserver(() => {
    if (!element.isConnected) return stop();
    if (!element.matches(":disabled,[aria-disabled='true']")) {
      stop();
      element.focus();
    }
  });
  const timeout = window.setTimeout(stop, 5000);
  observer.observe(element, {
    attributes: true,
    attributeFilter: ["disabled", "aria-disabled"],
  });
  for (const event of ["pointerdown", "keydown", "focusin"])
    document.addEventListener(event, stop, true);
}

/** Keep focus inside a dialog without moving it again on every state change. */
export function useDialog<T extends HTMLElement>(
  panel: RefObject<T | null>,
  onClose: () => void,
  busy = false,
) {
  const current = useRef({ onClose, busy });
  current.current = { onClose, busy };
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    if (!panel.current?.contains(document.activeElement)) panel.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).at(-1) !== panel.current) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (!current.current.busy) current.current.onClose();
      }
      if (event.key !== "Tab") return;
      const elements = Array.from(
        panel.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),input:not(:disabled),textarea:not(:disabled),select:not(:disabled),a[href],[tabindex="0"]',
        ) || [],
      ).filter(
        (element) =>
          element.getClientRects().length > 0 && !element.closest("[hidden]"),
      );
      const first = elements[0];
      const last = elements[elements.length - 1];
      const active = document.activeElement;
      if (!first || !elements.includes(active as HTMLElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
        if (!first) panel.current?.focus();
      } else if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
      document.body.style.overflow = overflow;
      restoreFocus(previous);
    };
  }, [panel]);
}
