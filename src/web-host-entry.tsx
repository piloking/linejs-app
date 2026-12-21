// Web extension host entry (vite.webhost.config.ts, IIFE single file
// dist-webhost/linejs-web-host.js, loaded by site/host.html).
// The page is embedded as a hidden iframe by lineextweb.js on
// external sites; see src/ui/WebHost.tsx for the protocol.
import { render } from "preact";
import { installConsoleCapture } from "./debug/log";
import { setLocale } from "./i18n";
import { loadUi } from "./state/settings";
import { WebHost } from "./ui/WebHost";
// ?inline + manual <style>: a plain CSS import would be extracted to
// a separate .css asset in lib mode, breaking the single-file bundle
// (same approach as bookmarklet-entry.ts).
import cssText from "./styles.css?inline";

installConsoleCapture();

const style = document.createElement("style");
style.textContent = cssText;
document.head.append(style);
document.documentElement.dataset.theme = loadUi().theme;

const root = document.getElementById("root");
if (root) {
  setLocale(loadUi().locale).finally(() => {
    render(<WebHost />, root);
  });
}
