import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { TitleScreen } from "./TitleScreen";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TitleScreen />
  </StrictMode>,
);
