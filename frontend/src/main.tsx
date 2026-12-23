import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { keepRecoveryCopy, LibraryGate, saveRescueCopy } from "./editor";
import { installLocale } from "./i18n";
import { AppErrorBoundary } from "./layout";
import { installTheme } from "./store";
import "./focus.css";

// Before the first render, so the night-blue theme never flashes white and `<html lang>` matches.
installTheme();
installLocale();

const root = document.getElementById("root");
if (!root) throw new Error("#root element not found");

createRoot(root).render(
  <StrictMode>
    {/* Outside the panels, an error shows a message with a rescue copy, not a blank window. */}
    <AppErrorBoundary onRescue={saveRescueCopy} onError={keepRecoveryCopy}>
      {/* The app is shown once the component library has come from the backend. */}
      <LibraryGate>
        <App />
      </LibraryGate>
    </AppErrorBoundary>
  </StrictMode>,
);
