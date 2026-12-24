import { attachSpaLifecycleListeners, type LifecycleRegistration } from "../../../src/background/lifecycle";
import { createRegistration, worldIdFor, type UserScriptsAPI } from "../../../src/background/user-script-engine";
import { parseMetadata } from "../../../src/shared/metadata";
import { writeClipboard } from "../../../src/background/clipboard";
import { isConnectAllowed } from "../../../src/shared/permissions";
import type { UserScript } from "../../../src/shared/types";

interface AndroidE2EResult {
  __shimAndroidE2E: true;
  script: string;
  href: string;
  readyState: string;
  bodyPresent: boolean;
  frame: "top" | "iframe";
  count: number;
}
interface AndroidUserScriptsAPI extends UserScriptsAPI {
  configureWorld(options: { worldId: string; messaging: boolean }): Promise<void>;
}
interface AndroidMessageSender { frameId?: number; tab?: { id?: number }; documentId?: string; userScriptWorldId?: string; }
type AndroidRuntime = typeof browser.runtime & {
  onUserScriptMessage?: {
    addListener(listener: (message: unknown, sender: AndroidMessageSender) => Promise<unknown> | void): void;
  };
};
const runtime = browser.runtime as AndroidRuntime;
function getApi(): AndroidUserScriptsAPI | undefined {
  return (browser as unknown as { userScripts?: AndroidUserScriptsAPI }).userScripts;
}
let activeRegistrations: LifecycleRegistration[] = [];
let detachLifecycle: (() => void) | undefined;
const received: Array<AndroidE2EResult & { frameId: number }> = [];
const diagnostics: string[] = [];
let diagnosticQueue = Promise.resolve();
function recordDiagnostic(label: string, detail: unknown): void {
  diagnostics.push(label + ": " + JSON.stringify(detail));
  if (diagnostics.length > 100) diagnostics.shift();
  diagnosticQueue = diagnosticQueue.then(() =>
    browser.storage.local.set({ androidE2eDiagnostics: diagnostics })
  );
}
let resultsPageOpened = false;
const menuTest = { registered: false, callback: false, unregistered: false, addElement: false, clipboard: false, unsafeWindowUnavailable: false, xhrResponseText: false };
async function updateMenuTestStatus(): Promise<void> {
  await browser.storage.local.set({ androidMenuE2EStatus: { ...menuTest } });
}
let lifecycleRestorePromise: Promise<void> | undefined;

function makeScript(id: string, name: string, directives: string, body: string): UserScript {
  const source = [
    "// ==UserScript==",
    "// @name " + name,
    "// @match <all_urls>",
    ...directives.split("\n").filter(Boolean).map((line) => "// @" + line),

    "// ==/UserScript==",
    "try {",
    body,
    "} catch (error) { void browser.runtime.sendMessage({ __shimAndroidMenuE2E: true, type: \"script-error\", script: " + JSON.stringify(id) + ", error: String(error) }); }"
  ].join("\n");
  return {
    id,
    source,
    metadata: parseMetadata(source),
    enabled: true,
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
}

const reportBody = (script: string): string => [
  "globalThis.__shimAndroidE2ECount = (globalThis.__shimAndroidE2ECount || 0) + 1;",
  "void browser.runtime.sendMessage({",
  "__shimAndroidE2E: true,",
  "script: " + JSON.stringify(script) + ",",
  "href: location.href,",
  "readyState: document.readyState,",
  "bodyPresent: Boolean(document.body),",
  "frame: window === window.top ? 'top' : 'iframe',",
  "count: globalThis.__shimAndroidE2ECount",
  "});"
].join("\n");

function hasExpectedResults(): boolean {
  const has = (script: string, predicate: (item: AndroidE2EResult & { frameId: number }) => boolean) =>
    received.some((item) => item.script === script && predicate(item));
  return menuTest.registered && menuTest.callback && menuTest.unregistered && menuTest.addElement && menuTest.clipboard && menuTest.unsafeWindowUnavailable && menuTest.xhrResponseText &&
    has("all-frames", (item) => item.frameId === 0 && item.href.includes("lifecycle.html")) &&
    has("no-frames", (item) => item.frameId === 0) &&
    has("document-body", (item) => item.frameId === 0 && item.bodyPresent) &&
    has("document-end", (item) => item.frameId === 0 && item.bodyPresent && item.readyState !== "loading") &&
    has("document-idle", (item) => item.frameId === 0 && item.bodyPresent && item.readyState === "complete") &&
    has("all-frames", (item) => item.frameId > 0 && item.href.includes("frame.html")) &&
    has("all-frames", (item) => item.frameId === 0 && item.href.includes("push=1")) &&
    has("all-frames", (item) => item.frameId === 0 && item.href.includes("replace=1")) &&
    has("all-frames", (item) => item.frameId === 0 && item.href.includes("#shim-hash")) &&
    received.filter((item) => item.script === "all-frames" && item.frameId === 0 && item.href.endsWith("?replace=1")).length >= 2 &&
    received.filter((item) => item.script === "all-frames" && item.frameId === 0 && item.href.endsWith("?replace=1#shim-hash")).length >= 2 &&
    has("all-frames", (item) => item.frameId === 0 && item.href.endsWith("?rapid=4"));
}

function maybeOpenResultsPage(): void {
  if (resultsPageOpened || !hasExpectedResults()) return;
  resultsPageOpened = true;
  void browser.tabs.create({ url: browser.runtime.getURL("tests/e2e/android/results.html") });
}

async function restoreLifecycle(): Promise<void> {
  const currentApi = getApi();
  if (!currentApi) throw new Error("Firefox userScripts API is unavailable.");
  if (lifecycleRestorePromise) return lifecycleRestorePromise;
  lifecycleRestorePromise = (async () => {
    const stored = await browser.storage.local.get(["androidE2eScripts", "androidE2eResults"]) as {
      androidE2eScripts?: Array<{ id: string; source: string }>;
      androidE2eResults?: Array<AndroidE2EResult & { frameId: number }>;
    };
    received.splice(0, received.length, ...(stored.androidE2eResults ?? []));
    const definitions = stored.androidE2eScripts ?? [];
    if (!definitions.length) return;
    const next: LifecycleRegistration[] = [];
    const registrations = [];
    for (const definition of definitions) {
      const script: UserScript = {
        id: definition.id,
        source: definition.source,
        metadata: parseMetadata(definition.source),
        enabled: true,
        createdAt: 1,
        updatedAt: 1
      };
      const registration = await createRegistration(script, {});
      await currentApi.configureWorld({ worldId: registration.worldId, messaging: true });
      next.push({ script, registration });
      registrations.push(registration);
    }
    const existingIds = new Set((await currentApi.getScripts()).map((item) => item.id));
    if (!registrations.every((item) => existingIds.has(item.id))) {
      await currentApi.unregister();
      await currentApi.register(registrations);
    }
    activeRegistrations = next;
    detachLifecycle?.();
    const tracedApiProvider = (): AndroidUserScriptsAPI | undefined => {
      const api = getApi();
      if (!api) return undefined;
      return {
        configureWorld: (options) => api.configureWorld(options),
        getScripts: () => api.getScripts(),
        register: (scripts) => api.register(scripts),
        unregister: (filter) => api.unregister(filter),
        execute: async (injection) => {
          recordDiagnostic("execute-request", {
            target: injection.target,
            world: injection.world,
            worldId: injection.worldId,
            url: injection.js[0]?.code.slice(0, 120)
          });
          try {
            const result = await api.execute(injection);
            recordDiagnostic("execute-result", result.map((item) => ({ frameId: item.frameId, documentId: item.documentId, ...(item.error ? { error: String(item.error) } : {}) })));
            return result;
          } catch (error) {
            recordDiagnostic("execute-error", String(error));
            throw error;
          }
        }
      };
    };
    const navigation = browser.webNavigation as unknown as Parameters<typeof attachSpaLifecycleListeners>[0];
    navigation.onHistoryStateUpdated.addListener((details) => recordDiagnostic("history-event", details));
    navigation.onReferenceFragmentUpdated.addListener((details) => recordDiagnostic("fragment-event", details));
    detachLifecycle = attachSpaLifecycleListeners(
      navigation,
      browser.tabs as unknown as Parameters<typeof attachSpaLifecycleListeners>[1],
      tracedApiProvider,
      () => activeRegistrations
    );
    if (!resultsPageOpened && hasExpectedResults()) {
      resultsPageOpened = true;
      void browser.tabs.create({ url: browser.runtime.getURL("tests/e2e/android/results.html") });
    }
  })().finally(() => {
    lifecycleRestorePromise = undefined;
  });
  return lifecycleRestorePromise;
}

let userScriptMessageListenerRegistered = false;
const requestEventQueues = new Map<string, Array<Record<string, unknown>>>();
const pendingXhrRequests = new Set<string>();
const requestEventKey = (worldId: string, requestId: string): string => worldId + ":" + requestId;
const onAndroidUserScriptMessage = async (message: unknown, sender: AndroidMessageSender): Promise<unknown> => {
  if (!message || typeof message !== "object") return;
  const payload = message as { __shim?: boolean; method?: string; args?: unknown[]; __shimAndroidMenuE2E?: boolean; type?: string; count?: number; ok?: boolean; targetAvailable?: boolean; pageGlobalVisible?: boolean; probeError?: string; api?: string; script?: string; finalText?: string; stateThreeText?: string; error?: string };
  if (payload.__shim === true && payload.method === "pollNetworkEvents" && sender.userScriptWorldId === worldIdFor("android-xhr")) {
    const requestId = payload.args?.[0];
    if (typeof requestId !== "string") throw new Error("Invalid Android XHR poll request ID.");
    const key = requestEventKey(sender.userScriptWorldId, requestId);
    const queue = requestEventQueues.get(key);
    const events = queue ? queue.splice(0) : [];
    if (queue && queue.length === 0 && !pendingXhrRequests.has(key)) requestEventQueues.delete(key);
    return events;
  }
  if (payload.__shim === true && payload.method === "xmlHttpRequest" && sender.userScriptWorldId === worldIdFor("android-xhr")) {
    const requestId = payload.args?.[0];
    const details = payload.args?.[1] as { url?: unknown } | undefined;
    const registration = activeRegistrations.find((item) => item.registration.worldId === worldIdFor("android-xhr"));
    if (typeof requestId !== "string" || typeof details?.url !== "string" || !registration ||
        !isConnectAllowed(registration.script.metadata, details.url)) {
      throw new Error("Android XHR harness denied the request.");
    }
    const key = requestEventKey(sender.userScriptWorldId, requestId);
    recordDiagnostic("xhr-request-received", { requestId, url: details.url });
    const queue: Array<Record<string, unknown>> = [];
    requestEventQueues.set(key, queue);
    pendingXhrRequests.add(key);
    try {
      const response = await fetch(details.url, { credentials: "omit", redirect: "error", mode: "cors", signal: AbortSignal.timeout(5000) });
      const responseHeaders: string[] = [];
      response.headers.forEach((value, name) => responseHeaders.push(name + ": " + value));
      const responseInfo = {
        status: response.status, statusText: response.statusText,
        finalUrl: response.url, responseHeaders: responseHeaders.join("\\r\\n")
      };
      queue.push({ type: "request-state", readyState: 2, ...responseInfo });
      const reader = response.body?.getReader();
      const decoder = new TextDecoder();
      let responseText = "";
      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const decoded = decoder.decode(value, { stream: true });
          if (decoded) {
            responseText += decoded;
            queue.push({ type: "request-state", readyState: 3, ...responseInfo, responseTextChunk: decoded });
          }
          queue.push({ type: "progress", loaded: new TextEncoder().encode(responseText).length, lengthComputable: false });
        }
      }
      responseText += decoder.decode();
      return { readyState: 4, ...responseInfo, responseText, response: responseText };
    } catch (error) {
      recordDiagnostic("xhr-fetch-error", String(error));
      throw error;
    } finally {
      pendingXhrRequests.delete(key);
    }
  }
  if (payload.__shim === true && payload.method === "setClipboard" && sender.userScriptWorldId === worldIdFor("android-menu")) {
    await writeClipboard(payload.args?.[0] as string, payload.args?.[1], browser.permissions, navigator.clipboard);
    return true;
  }
  if (payload.__shim === true && payload.method === "registerMenuCommand" && sender.userScriptWorldId === worldIdFor("android-menu")) {
    const tabId = sender.tab?.id, id = payload.args?.[0];
    if (Number.isInteger(tabId) && (typeof id === "string" || typeof id === "number")) {
      menuTest.registered = true;
      void updateMenuTestStatus().then(maybeOpenResultsPage);
      const api = getApi();
      if (api) {
        const commandId = JSON.stringify(String(id));
        void api.execute({
          target: { tabId: tabId as number, ...(sender.documentId ? { documentIds: [sender.documentId] } : { frameIds: [sender.frameId ?? 0] }) },
          js: [{ code: "globalThis.__shimMenuCommands?.get(" + commandId + ")?.callback?.(new MouseEvent('click'));" }],
          world: "USER_SCRIPT", worldId: sender.userScriptWorldId, injectImmediately: true
        }).then((outcomes) => recordDiagnostic("menu-command-execute", outcomes), (error) => recordDiagnostic("menu-command-execute-error", String(error)));
      }
    }
    return;
  }
  if (payload.__shim === true && payload.method === "unregisterMenuCommand" && sender.userScriptWorldId === worldIdFor("android-menu")) {
    menuTest.unregistered = true; void updateMenuTestStatus().then(maybeOpenResultsPage); return;
  }
  if (payload.__shimAndroidMenuE2E === true && (sender.userScriptWorldId === worldIdFor("android-menu") || sender.userScriptWorldId === worldIdFor("android-unsafe-window") || sender.userScriptWorldId === worldIdFor("android-xhr"))) {
    if (payload.type === "script-error") recordDiagnostic("userscript-error", { script: payload.script, error: payload.error, worldId: sender.userScriptWorldId });
    if (payload.type === "callback" && payload.count === 1) menuTest.callback = true;
    if (payload.type === "addElement" && payload.ok === true) menuTest.addElement = true;
    if (payload.type === "clipboard" && payload.ok === true) menuTest.clipboard = true;
    if (payload.type === "xhr-start") {
      recordDiagnostic("xhr-script-start", { api: payload.api, worldId: sender.userScriptWorldId });
    }
    if (payload.type === "xhr") {
      recordDiagnostic("xhr-result", { ok: payload.ok, finalText: payload.finalText, stateThreeText: payload.stateThreeText, error: payload.error });
      if (payload.ok === true) menuTest.xhrResponseText = true;
    }
    if (payload.type === "unsafeWindow") {
      recordDiagnostic("unsafeWindow-probe", {
        ok: payload.ok, targetAvailable: payload.targetAvailable,
        pageGlobalVisible: payload.pageGlobalVisible,
        probeError: payload.probeError
      });
      if (payload.ok === true) menuTest.unsafeWindowUnavailable = true;
    }
    void updateMenuTestStatus().then(maybeOpenResultsPage); return;
  }
  const result = message as Partial<AndroidE2EResult>;
  if (result.__shimAndroidE2E !== true || typeof result.script !== "string" ||
      typeof result.href !== "string" || typeof result.readyState !== "string" ||
      typeof result.bodyPresent !== "boolean" || (result.frame !== "top" && result.frame !== "iframe") ||
      typeof result.count !== "number") return;
  received.push({ ...result as AndroidE2EResult, frameId: sender.frameId ?? -1 });
  void browser.storage.local.set({ androidE2eResults: received });
  console.info("[SHIM_ANDROID_E2E_RESULT] " + JSON.stringify(received[received.length - 1]));
  maybeOpenResultsPage();
};
function ensureUserScriptMessageListener(): void {
  if (userScriptMessageListenerRegistered || !runtime.onUserScriptMessage) return;
  runtime.onUserScriptMessage.addListener(onAndroidUserScriptMessage);
  userScriptMessageListenerRegistered = true;
}

browser.runtime.onMessage.addListener(async (message) => {
  if (!message || typeof message !== "object" ||
      (message as { type?: string }).type !== "SHIM_ANDROID_E2E_START") return undefined;
  if (!getApi()) throw new Error("Firefox userScripts API is unavailable.");
  ensureUserScriptMessageListener();
  const definitions = [
    makeScript("android-all-frames", "Android all frames", "run-at document-start", reportBody("all-frames")),
    makeScript("android-no-frames", "Android noframes", "run-at document-start\nnoframes", reportBody("no-frames")),
    makeScript("android-document-body", "Android document body", "run-at document-body", reportBody("document-body")),
    makeScript("android-document-end", "Android document end", "run-at document-end", reportBody("document-end")),
    makeScript("android-document-idle", "Android document idle", "run-at document-idle", reportBody("document-idle")),
    makeScript("android-unsafe-window", "Android unsafeWindow", "run-at document-idle\ngrant unsafeWindow", [
      "let targetAvailable = false, pageGlobalVisible = false, probeError = '';",
      "try { targetAvailable = typeof unsafeWindow === 'object'; } catch (error) { probeError = String(error); }",
      "try { pageGlobalVisible = typeof window.__shimPageGlobalProbe !== 'undefined'; } catch (error) { probeError = String(error); }",
      "const ok = !targetAvailable && !pageGlobalVisible;",
      "void browser.runtime.sendMessage({ __shimAndroidMenuE2E: true, type: 'unsafeWindow', ok, targetAvailable, pageGlobalVisible, probeError });"
    ].join("\n")),
    makeScript("android-xhr", "Android GM XHR responseText", "run-at document-idle\ngrant GM_xmlhttpRequest\nconnect 10.0.2.2", [
      "const expected = 'Shim GM_xmlhttpRequest response text fixture.\\n';",
      "let readyStateThreeText = '';",
      "void browser.runtime.sendMessage({ __shimAndroidMenuE2E: true, type: 'xhr-start', api: typeof GM_xmlhttpRequest });",
      "try { GM_xmlhttpRequest({ url: 'http://10.0.2.2:8765/xhr.txt', onreadystatechange(event) { if (event.readyState === 3 && typeof event.responseText === 'string') readyStateThreeText = event.responseText; }, onload(response) {",
      "  const ok = response.status === 200 && response.responseText === expected && readyStateThreeText.length > 0 && expected.startsWith(readyStateThreeText);",
      "  void browser.runtime.sendMessage({ __shimAndroidMenuE2E: true, type: 'xhr', ok, finalText: response.responseText, stateThreeText: readyStateThreeText });",
      "}, onerror(error) { void browser.runtime.sendMessage({ __shimAndroidMenuE2E: true, type: 'xhr', ok: false, error: String(error.error || 'request failed') }); } }); } catch (error) { void browser.runtime.sendMessage({ __shimAndroidMenuE2E: true, type: 'xhr', ok: false, error: String(error) }); }"
    ].join("\n")),
    makeScript("android-menu", "Android menu and DOM APIs", "run-at document-start\ngrant GM_registerMenuCommand\ngrant GM_unregisterMenuCommand\ngrant GM_addElement\ngrant GM_setClipboard", [
      "const added = GM_addElement('div', { id: 'shim-android-added', textContent: 'added' });",
      "void browser.runtime.sendMessage({ __shimAndroidMenuE2E: true, type: 'addElement', ok: Boolean(added && added.isConnected && added.textContent === 'added') });",
      "GM_setClipboard('Shim Android clipboard E2E', 'text', () => {",
      "  void browser.runtime.sendMessage({ __shimAndroidMenuE2E: true, type: 'clipboard', ok: true });",
      "});",
      "globalThis.__shimMenuCommandRuns = 0;",
      "const __shimMenuId = GM_registerMenuCommand('Android menu command', () => {",
      "  globalThis.__shimMenuCommandRuns += 1;",
      "  void browser.runtime.sendMessage({ __shimAndroidMenuE2E: true, type: 'callback', count: globalThis.__shimMenuCommandRuns });",
      "  GM_unregisterMenuCommand(__shimMenuId);",
      "});"
    ].join("\n"))
  ];
  received.length = 0;
  diagnostics.length = 0;
  resultsPageOpened = false;
  menuTest.registered = false; menuTest.callback = false; menuTest.unregistered = false; menuTest.addElement = false; menuTest.clipboard = false; menuTest.unsafeWindowUnavailable = false; menuTest.xhrResponseText = false;
  await updateMenuTestStatus();
  await browser.storage.local.set({
    androidE2eResults: [],
    androidE2eDiagnostics: [],
    androidE2eScripts: definitions.map((script) => ({ id: script.id, source: script.source }))
  });
  await restoreLifecycle();
  await browser.tabs.create({ url: "http://10.0.2.2:8765/lifecycle.html" });
  setTimeout(() => {
    if (resultsPageOpened) return;
    resultsPageOpened = true;
    console.warn("[SHIM_ANDROID_E2E] Opening diagnostic results page after SPA fixture window.");
    void browser.tabs.create({ url: browser.runtime.getURL("tests/e2e/android/results.html") });
  }, 15000);
  return { ok: true };
});

const openRunnerPage = (): void => {
  void browser.tabs.create({ url: browser.runtime.getURL("tests/e2e/android/popup.html") });
};
if (getApi()) void restoreLifecycle().catch((error: unknown) => console.error("[SHIM_ANDROID_E2E] Restore failed:", error));
browser.runtime.onInstalled.addListener(openRunnerPage);
browser.runtime.onStartup.addListener(openRunnerPage);
