import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./dashboard.css";

// StrictMode runs each component's render and effects twice in development,
// which exposes effects without cleanup and impure renders. No effect in production.
createRoot(document.getElementById("root")).render(
  <StrictMode>
    <App />
  </StrictMode>
);
