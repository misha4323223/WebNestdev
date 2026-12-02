import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  // Граница снаружи App: падение любого экрана, включая экран входа, показывает объяснение
  // и кнопку перезагрузки, а не белый лист (см. components/ErrorBoundary.tsx).
  <StrictMode><ErrorBoundary><App /></ErrorBoundary></StrictMode>,
);
