import { scriptMatches } from "../shared/matcher";
import type { UserScript } from "../shared/types";
import type { RegisteredUserScript, UserScriptsAPI } from "./user-script-engine";
import { worldIdFor } from "./user-script-engine";

export interface NavigationDetails {
  tabId: number;
  frameId: number;
  url: string;
  documentId?: string;
  documentLifecycle?: string;
}
interface Event<T> {
  addListener(listener: (details: T) => void): void;
  removeListener?(listener: (details: T) => void): void;
}
interface TabRemovedEvent {
  addListener(listener: (tabId: number) => void): void;
  removeListener?(listener: (tabId: number) => void): void;
}
export interface LifecycleNavigationEvents {
  onHistoryStateUpdated: Event<NavigationDetails>;
  onReferenceFragmentUpdated: Event<NavigationDetails>;
  onCommitted: Event<NavigationDetails>;
}
export interface LifecycleTabEvents {
  onRemoved: TabRemovedEvent;
}
export interface LifecycleRegistration {
  script: UserScript;
  registration: RegisteredUserScript;
}
type ApiProvider = () => UserScriptsAPI | undefined;

export function wrapSpaExecutionForRunAt(
  code: string,
  runAt: RegisteredUserScript["runAt"],
  expectedUrl?: string
): string {
  const urlGuard = expectedUrl ? "if (location.href !== " + JSON.stringify(expectedUrl) + ") return;" : "";
  if (runAt === "document_start") return code;
  if (runAt === "document_end") {
    return [
      "(() => {",
      "let executed = false;",
      "const run = () => {",
      "if (executed) return;",
      "executed = true;",
      urlGuard,
      code,
      "};",
      "if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, { once: true });",
      "else run();",
      "})();"
    ].join("\n");
  }
  return [
    "(() => {",
    "let scheduled = false;",
    "const schedule = () => {",
    "if (scheduled) return;",
    "scheduled = true;",
    "const run = () => {",
    urlGuard,
    code,
    "};",
    "if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 1000 });",
    "else setTimeout(run, 0);",
    "};",
    "if (document.readyState === 'complete') schedule();",
    "else window.addEventListener('load', schedule, { once: true });",
    "})();"
  ].join("\n");
}

export function attachSpaLifecycleListeners(
  navigation: LifecycleNavigationEvents,
  tabs: LifecycleTabEvents,
  getApi: ApiProvider,
  getRegistrations: () => Iterable<LifecycleRegistration>
): () => void {
  const inFlight = new Set<string>();
  const lastUrlByFrameAndScript = new Map<string, string>();
  const epochByFrame = new Map<string, number>();
  const epochByTab = new Map<number, number>();
  let disposed = false;
  const frameKey = (tabId: number, frameId: number): string => tabId + ":" + frameId;
  const epochFor = (tabId: number, frameId: number): string =>
    (epochByTab.get(tabId) ?? 0) + ":" + (epochByFrame.get(frameKey(tabId, frameId)) ?? 0);
  const advanceFrameEpoch = (tabId: number, frameId: number): void => {
    const key = frameKey(tabId, frameId);
    epochByFrame.set(key, (epochByFrame.get(key) ?? 0) + 1);
  };

  const clearFrame = (tabId: number, frameId: number): void => {
    advanceFrameEpoch(tabId, frameId);
    const prefix = tabId + ":" + frameId + ":";
    for (const key of lastUrlByFrameAndScript.keys()) {
      if (key.startsWith(prefix)) lastUrlByFrameAndScript.delete(key);
    }
  };

  const onCommitted = (details: NavigationDetails): void => {
    clearFrame(details.tabId, details.frameId);
  };
  const onTabRemoved = (tabId: number): void => {
    epochByTab.set(tabId, (epochByTab.get(tabId) ?? 0) + 1);
    const prefix = tabId + ":";
    for (const key of lastUrlByFrameAndScript.keys()) {
      if (key.startsWith(prefix)) lastUrlByFrameAndScript.delete(key);
    }
  };

  const onNavigation = (details: NavigationDetails): void => {
    if (!disposed) void handleNavigation(details);
  };

  async function handleNavigation(details: NavigationDetails): Promise<void> {
    if (disposed || details.tabId < 0 || !details.url ||
        (details.documentLifecycle && details.documentLifecycle !== "active")) return;
    let parsed: URL;
    try { parsed = new URL(details.url); } catch { return; }
    if (!["http:", "https:", "file:", "ftp:"].includes(parsed.protocol)) return;

    const api = getApi();
    if (!api?.execute) return;
    const frameId = details.frameId;
    const frameEpoch = epochFor(details.tabId, frameId);
    const candidates = [...getRegistrations()].filter(({ script }) =>
      script.enabled && (!script.metadata.noframes || frameId === 0) &&
      scriptMatches(script.metadata, details.url)
    );

    await Promise.all(candidates.map(async ({ script, registration }) => {
      const frameScriptKey = [details.tabId, frameId, script.id].join(":");
      if (lastUrlByFrameAndScript.get(frameScriptKey) === details.url) return;
      lastUrlByFrameAndScript.set(frameScriptKey, details.url);
      const inFlightKey = frameScriptKey + ":" + frameEpoch + ":" + (details.documentId || "frame") + ":" + details.url;
      if (inFlight.has(inFlightKey)) return;
      inFlight.add(inFlightKey);
      try {
        const registeredCode = registration.js[0]?.code;
        if (!registeredCode) return;
        const expectedUrl = JSON.stringify(details.url);
        const lifecycleCode = wrapSpaExecutionForRunAt(registeredCode, registration.runAt, details.url);
        const code = "if (location.href === " + expectedUrl + ") {\n" + lifecycleCode + "\n}";
        const target = details.documentId
          ? { tabId: details.tabId, documentIds: [details.documentId] }
          : { tabId: details.tabId, frameIds: [frameId] };
        const results = await api.execute({
          target, js: [{ code }], world: "USER_SCRIPT",
          worldId: worldIdFor(script.id), injectImmediately: true
        });
        let injectionFailed = false;
        for (const result of results) {
          if (result.error) {
            injectionFailed = true;
            console.warn("[Shim] SPA userscript injection failed:", script.metadata.name, result.error);
          }
        }
        if (injectionFailed && epochFor(details.tabId, frameId) === frameEpoch && lastUrlByFrameAndScript.get(frameScriptKey) === details.url) {
          lastUrlByFrameAndScript.delete(frameScriptKey);
        }
      } catch (error) {
        if (epochFor(details.tabId, frameId) === frameEpoch && lastUrlByFrameAndScript.get(frameScriptKey) === details.url) {
          lastUrlByFrameAndScript.delete(frameScriptKey);
        }
        console.warn("[Shim] SPA lifecycle injection failed:", script.metadata.name, error);
      } finally {
        inFlight.delete(inFlightKey);
      }
    }));
  }

  navigation.onHistoryStateUpdated.addListener(onNavigation);
  navigation.onReferenceFragmentUpdated.addListener(onNavigation);
  navigation.onCommitted.addListener(onCommitted);
  tabs.onRemoved.addListener(onTabRemoved);

  return () => {
    if (disposed) return;
    disposed = true;
    navigation.onHistoryStateUpdated.removeListener?.(onNavigation);
    navigation.onReferenceFragmentUpdated.removeListener?.(onNavigation);
    navigation.onCommitted.removeListener?.(onCommitted);
    tabs.onRemoved.removeListener?.(onTabRemoved);
    inFlight.clear();
    lastUrlByFrameAndScript.clear();
    epochByFrame.clear();
    epochByTab.clear();
  };
}
