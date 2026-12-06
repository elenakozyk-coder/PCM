import { useEffect, useState } from "react";

const preferredDark = () => {
  try {
    const saved = localStorage.getItem("theme");
    if (saved === "dark" || saved === "light") return saved === "dark";
  } catch {
    /* Private browsing may restrict storage. */
  }
  return true;
};

export function useTheme() {
  const [dark, setDark] = useState(preferredDark);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
    try {
      localStorage.setItem("theme", dark ? "dark" : "light");
    } catch {
      /* Theme still works in memory. */
    }
  }, [dark]);
  useEffect(() => {
    const listener = (event: StorageEvent) => {
      if (event.key === "theme") setDark(preferredDark());
    };
    window.addEventListener("storage", listener);
    return () => window.removeEventListener("storage", listener);
  }, []);
  return [dark, setDark] as const;
}
