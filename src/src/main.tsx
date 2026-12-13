import { initialize } from "./services/config";
import ReactDOM from "react-dom/client";
import "@fontsource/plus-jakarta-sans/400.css";
import "@fontsource/plus-jakarta-sans/500.css";
import "@fontsource/plus-jakarta-sans/600.css";
import "@fontsource/plus-jakarta-sans/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import App from "./App";
import "./i18n";

performance.mark("snapshot-request");
initialize().catch(console.error).then(() => {
  performance.mark("snapshot-ready");
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<App />);
});
