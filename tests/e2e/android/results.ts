interface AndroidE2EResult {
  script: string;
  href: string;
  readyState: string;
  bodyPresent: boolean;
  frame: "top" | "iframe";
  count: number;
  frameId: number;
}
const output = document.querySelector<HTMLPreElement>("#output");
const render = async (): Promise<void> => {
  const stored = await browser.storage.local.get("androidE2eResults") as { androidE2eResults?: AndroidE2EResult[] };
  const rows = stored.androidE2eResults ?? [];
  const menuStatusStored = await browser.storage.local.get("androidMenuE2EStatus") as { androidMenuE2EStatus?: { registered?: boolean; callback?: boolean; unregistered?: boolean; addElement?: boolean; clipboard?: boolean; unsafeWindowUnavailable?: boolean; xhrResponseText?: boolean } };
  const menuStatus = menuStatusStored.androidMenuE2EStatus ?? {};
  const has = (script: string, predicate: (item: AndroidE2EResult) => boolean): boolean =>
    rows.some((item) => item.script === script && predicate(item));
  const checks = [
    ["document-start before body", has("all-frames", (item) => item.frameId === 0 && item.readyState === "loading" && !item.bodyPresent)],
    ["document-body after body exists", has("document-body", (item) => item.frameId === 0 && item.bodyPresent)],
    ["document-end after DOM parsing", has("document-end", (item) => item.frameId === 0 && item.bodyPresent && item.readyState !== "loading")],
    ["document-idle after document load", has("document-idle", (item) => item.frameId === 0 && item.bodyPresent && item.readyState === "complete")],
    ["cross-origin iframe injection", has("all-frames", (item) => item.frameId > 0 && item.href.includes("frame.html"))],
    ["@noframes excludes iframe", has("no-frames", (item) => item.frameId === 0) && !has("no-frames", (item) => item.frameId > 0)],
    ["SPA pushState", has("all-frames", (item) => item.frameId === 0 && item.href.includes("push=1"))],
    ["SPA replaceState", has("all-frames", (item) => item.frameId === 0 && item.href.includes("replace=1"))],
    ["SPA hashchange", has("all-frames", (item) => item.frameId === 0 && item.href.includes("#shim-hash"))],
    ["SPA popstate back", rows.filter((item) => item.script === "all-frames" && item.frameId === 0 && item.href.endsWith("?replace=1")).length >= 2],
    ["SPA popstate forward", rows.filter((item) => item.script === "all-frames" && item.frameId === 0 && item.href.endsWith("?replace=1#shim-hash")).length >= 2],
    ["SPA rapid route changes", has("all-frames", (item) => item.frameId === 0 && item.href.endsWith("?rapid=4"))],
    ["GM_registerMenuCommand registers", menuStatus.registered === true],
    ["menu command callback executes in USER_SCRIPT world", menuStatus.callback === true],
    ["GM_unregisterMenuCommand removes command", menuStatus.unregistered === true],
    ["GM_addElement inserts into page DOM", menuStatus.addElement === true],
    ["GM_setClipboard writes through extension clipboard permission", menuStatus.clipboard === true],
    ["unsafeWindow fails closed when wrappedJSObject is unavailable", menuStatus.unsafeWindowUnavailable === true],
    ["GM_xmlhttpRequest streams responseText through readyState 3 and load", menuStatus.xhrResponseText === true]
  ] as const;
  if (output) {
    const storedWithDiagnostics = await browser.storage.local.get("androidE2eDiagnostics") as { androidE2eDiagnostics?: string[] };
    output.textContent = checks.map(([name, passed]) => (passed ? "PASS: " : "WAIT/FAIL: ") + name).join("\n") +
      "\n\nEvents received: " + rows.length +
      "\n\n" + rows.map((item) => item.script + " | frame=" + item.frameId + " | " + item.href + " | readyState=" + item.readyState + " | body=" + item.bodyPresent).join("\n") +
      "\n\nDiagnostics:\n" + (storedWithDiagnostics.androidE2eDiagnostics ?? []).join("\n");
  }
};
void render();
browser.storage.onChanged.addListener(() => { void render(); });
