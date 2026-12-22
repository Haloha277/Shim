import { attachSpaLifecycleListeners, type LifecycleRegistration } from "../../../src/background/lifecycle";
import { createRegistration, type UserScriptsAPI } from "../../../src/background/user-script-engine";
import { parseMetadata } from "../../../src/shared/metadata";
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
interface AndroidMessageSender { frameId?: number; }
interface AndroidRuntime extends typeof browser.runtime {
  onUserScriptMessage?: {
    addListener(listener: (message: unknown, sender: AndroidMessageSender) => void): void;
  };
}
const runtime = browser.runtime as AndroidRuntime;
const api = (browser as unknown as { userScripts?: AndroidUserScriptsAPI }).userScripts;
let activeRegistrations: LifecycleRegistration[] = [];
let detachLifecycle: (() => void) | undefined;
const received: Array<AndroidE2EResult & { frameId: number }> = [];
let resultsPageOpened = false;

function makeScript(id: string, name: string, directives: string, body: string): UserScript {
  const source = [
    "// ==UserScript==",
    "// @name " + name,
    "// @match <all_urls>",
    ...directives.split("\n").filter(Boolean).map((line) => "// " + line),
    "// @grant none",
    "// ==/UserScript==",
    body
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
  return has("all-frames", (item) => item.frameId === 0 && item.href.includes("lifecycle.html")) &&
    has("no-frames", (item) => item.frameId === 0) &&
    has("document-body", (item) => item.frameId === 0 && item.bodyPresent) &&
    has("all-frames", (item) => item.frameId > 0 && item.href.includes("frame.html")) &&
    has("all-frames", (item) => item.frameId === 0 && item.href.includes("push=1")) &&
    has("all-frames", (item) => item.frameId === 0 && item.href.includes("replace=1")) &&
    has("all-frames", (item) => item.frameId === 0 && item.href.includes("#shim-hash"));
}

runtime.onUserScriptMessage?.addListener((message, sender) => {
  if (!message || typeof message !== "object") return;
  const result = message as Partial<AndroidE2EResult>;
  if (result.__shimAndroidE2E !== true || typeof result.script !== "string" ||
      typeof result.href !== "string" || typeof result.readyState !== "string" ||
      typeof result.bodyPresent !== "boolean" || (result.frame !== "top" && result.frame !== "iframe") ||
      typeof result.count !== "number") return;
  received.push({ ...result as AndroidE2EResult, frameId: sender.frameId ?? -1 });
  void browser.storage.local.set({ androidE2eResults: received });
  console.info("[SHIM_ANDROID_E2E_RESULT] " + JSON.stringify(received[received.length - 1]));
  if (!resultsPageOpened && hasExpectedResults()) {
    resultsPageOpened = true;
    void browser.tabs.create({ url: browser.runtime.getURL("results.html") });
  }
});

browser.runtime.onMessage.addListener(async (message) => {
  if (!message || typeof message !== "object" ||
      (message as { type?: string }).type !== "SHIM_ANDROID_E2E_START") return undefined;
  if (!api) throw new Error("Firefox userScripts API is unavailable.");
  if (detachLifecycle) detachLifecycle();
  const definitions = [
    makeScript("android-all-frames", "Android all frames", "run-at document-start", reportBody("all-frames")),
    makeScript("android-no-frames", "Android noframes", "run-at document-start\nnoframes", reportBody("no-frames")),
    makeScript("android-document-body", "Android document body", "run-at document-body", reportBody("document-body"))
  ];
  activeRegistrations = [];
  const registrations = [];
  for (const script of definitions) {
    const registration = await createRegistration(script, {});
    await api.configureWorld({ worldId: registration.worldId, messaging: true });
    activeRegistrations.push({ script, registration });
    registrations.push(registration);
  }
  await api.unregister();
  await api.register(registrations);
  received.length = 0;
  await browser.storage.local.set({ androidE2eResults: [] });
  detachLifecycle = attachSpaLifecycleListeners(
    browser.webNavigation as unknown as Parameters<typeof attachSpaLifecycleListeners>[0],
    browser.tabs as unknown as Parameters<typeof attachSpaLifecycleListeners>[1],
    () => api,
    () => activeRegistrations
  );
  await browser.tabs.create({ url: "http://10.0.2.2:8765/lifecycle.html" });
  return { ok: true };
});

const openRunnerPage = (): void => {
  void browser.tabs.create({ url: browser.runtime.getURL("popup.html") });
};
browser.runtime.onInstalled.addListener(openRunnerPage);
browser.runtime.onStartup.addListener(openRunnerPage);
