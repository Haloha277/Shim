/* global window, document, location, console, MutationObserver */
// ==UserScript==
// @name         Shim Lifecycle & SPA Verification
// @namespace    https://github.com/Haloha277/Shim
// @version      1.0.0
// @description  Verifies document-start timing, SPA route reinjection, frame targeting and lifecycle deduplication.
// @match        *://*/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(() => {
  const key = "__shimLifecycleTestState";
  const state = globalThis[key] || (globalThis[key] = { executions: 0, routes: [], startedAt: Date.now() });
  state.executions += 1;
  const frame = window === window.top ? "top" : "iframe";
  const entry = {
    execution: state.executions,
    frame,
    href: location.href,
    readyState: document.readyState,
    bodyPresentAtExecution: Boolean(document.body),
    timestamp: new Date().toISOString()
  };
  state.routes.push(entry);
  console.info("[Shim Lifecycle Test] EXECUTION", entry);

  const render = () => {
    if (!document.body || document.getElementById("shim-lifecycle-test")) return;
    const panel = document.createElement("pre");
    panel.id = "shim-lifecycle-test";
    panel.style.cssText = "position:fixed;z-index:2147483647;right:8px;bottom:8px;max-width:min(420px,90vw);max-height:45vh;overflow:auto;padding:10px;background:#101820;color:#d7f7e8;border:1px solid #52c99a;border-radius:8px;font:12px/1.45 monospace;white-space:pre-wrap";
    document.body.appendChild(panel);
    const update = () => {
      panel.textContent = [
        "SHIM LIFECYCLE TEST",
        "Frame: " + frame,
        "Executions: " + state.executions,
        "readyState: " + document.readyState,
        "body at execution: " + entry.bodyPresentAtExecution,
        "Current URL: " + location.href,
        "",
        ...state.routes.slice(-8).map((item) => "#" + item.execution + " [" + item.frame + "] " + item.href)
      ].join("\n");
    };
    update();
    window.addEventListener("popstate", update);
    window.addEventListener("hashchange", update);
    const observer = new MutationObserver(() => {
      if (!document.body.contains(panel)) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  };
  if (document.body) render();
  else {
    const observer = new MutationObserver(() => {
      if (!document.body) return;
      observer.disconnect();
      render();
    });
    observer.observe(document, { childList: true, subtree: true });
  }
})();
