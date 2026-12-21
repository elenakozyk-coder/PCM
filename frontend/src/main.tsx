import React from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import { App } from "./App";
import "./styles.css";
import { readRecoveryLink } from "./workspaceSafety";

if (["/login", "/register", "/dashboard", "/products"].includes(location.pathname)) {
  history.replaceState(null, "", "/" + location.search + (location.hash || "#" + location.pathname));
}

// Read once before StrictMode's repeated initialization; keep the token in memory.
const recovery = readRecoveryLink();

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <HashRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <App initialRecovery={recovery} />
    </HashRouter>
  </React.StrictMode>,
);
