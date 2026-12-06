import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import { readRecoveryLink } from "./workspaceSafety";

// Read once before StrictMode's repeated initialization; keep the token in memory.
const recovery = readRecoveryLink();

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App initialRecovery={recovery} />
  </React.StrictMode>,
);
