import { useEffect, type ReactNode } from "react";
import { useAuth } from "./AuthContext";

export function ProtectedRoute({
  children,
  fallback,
}: {
  children: ReactNode;
  fallback: ReactNode;
}) {
  const { session, loading, connectionError } = useAuth();
  useEffect(() => {
    if (
      !loading &&
      !connectionError &&
      !session &&
      !["/login", "/register", "/verify-email"].includes(location.pathname)
    ) {
      history.replaceState(null, "", "/login");
      window.dispatchEvent(new PopStateEvent("popstate"));
    }
  }, [session, loading, connectionError]);
  return session ? children : fallback;
}
