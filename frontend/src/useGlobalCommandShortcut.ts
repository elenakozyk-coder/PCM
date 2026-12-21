import { useEffect, type Dispatch, type SetStateAction } from "react";

export function useGlobalCommandShortcut(enabled: boolean, setOpen: Dispatch<SetStateAction<boolean>>) {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.altKey) return;
      if (!(event.ctrlKey || event.metaKey) ||
          (event.key.toLowerCase() !== "k" && event.code !== "KeyK")) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) setOpen((open) => !open);
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [enabled, setOpen]);
}
