import { useState } from "react";
import { Monitor, X } from "lucide-react";
import { useMobile } from "./useMobile";

export function MobileWarning() {
  const mobile = useMobile();
  const [dismissed, setDismissed] = useState(() => {
    try {
      return sessionStorage.getItem("pcm-mobile-warning-v1") === "dismissed";
    } catch {
      return false;
    }
  });
  if (!mobile || dismissed) return null;
  return (
    <aside
      aria-label="Мобільні обмеження"
      role="alert"
      className="fixed top-20 left-4 right-4 z-[65] rounded-2xl border border-amber-300 bg-amber-50 text-amber-950 shadow-xl p-4 text-sm"
    >
      <div className="flex gap-3 items-start">
        <Monitor className="shrink-0" size={20} />
        <p className="pr-5">
          Some heavy features are unavailable. Please use a Desktop for full
          experience.
        </p>
        <button
          className="absolute top-2 right-2 p-2 rounded-lg"
          aria-label="Закрити мобільне попередження"
          onClick={() => {
            setDismissed(true);
            try {
              sessionStorage.setItem("pcm-mobile-warning-v1", "dismissed");
            } catch {}
          }}
        >
          <X size={16} />
        </button>
      </div>
      <p className="text-xs mt-2 ml-8">
        На телефоні доступно до 5 фото за AI-пакет. Великі пакети зручніше
        обробляти на комп'ютері.
      </p>
    </aside>
  );
}
