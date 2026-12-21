import { useSearchParams } from "react-router-dom";

export function useHashQueryParam(name: string): string | null {
  const [params] = useSearchParams();
  const queryStart = window.location.hash.indexOf("?");
  const hashParams = new URLSearchParams(queryStart < 0 ? "" : window.location.hash.slice(queryStart + 1));
  return hashParams.get(name)?.trim() || params.get(name)?.trim() ||
    new URLSearchParams(window.location.search).get(name)?.trim() || null;
}
