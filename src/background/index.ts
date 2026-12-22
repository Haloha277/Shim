import { listScripts, setScriptValue, deleteScriptValue } from "../shared/storage";
import { scriptMatches } from "../shared/matcher";
import { createRegistration, isGrantAllowed, worldIdFor } from "./user-script-engine";
import type { UserScriptsAPI, UserScriptMessageSender } from "./user-script-engine";
import type { UserScript } from "../shared/types";

function getUserScriptsApi(): UserScriptsAPI | undefined {\n  return (browser as unknown as { userScripts?: UserScriptsAPI }).userScripts;\n}
const runtime = browser.runtime as typeof browser.runtime & {
  onUserScriptMessage?: { addListener(listener: (message: unknown, sender: UserScriptMessageSender) => Promise<unknown> | unknown): void };
};
let syncQueue: Promise<void> = Promise.resolve();

async function hasPermission(): Promise<boolean> {
  return browser.permissions.contains({ permissions: ["userScripts"] });
}
async function syncScripts(): Promise<void> {
  if (!userScripts || !(await hasPermission())) return;
  const scripts = (await listScripts()).filter((script) => script.enabled);
  const registrations = await Promise.all(scripts.map(createRegistration));
  for (const script of scripts) {
    if (script.metadata.grants.some((grant) => grant.startsWith("GM_") || grant.startsWith("GM."))) {
      await userScripts.configureWorld({ worldId: worldIdFor(script.id), messaging: true });
    }
  }
  await userScripts.unregister();
  if (registrations.length) await userScripts.register(registrations);
}
function scheduleSync(): void {
  syncQueue = syncQueue.then(syncScripts).catch((error: unknown) => console.error("[Shim] Script synchronization failed:", error));
}
async function onUserScriptMessage(message: unknown, sender: UserScriptMessageSender): Promise<unknown> {
  if (!message || typeof message !== "object" || !sender.userScriptWorldId) return undefined;
  const payload = message as { __shim?: boolean; method?: string; args?: unknown[] };
  if (payload.__shim !== true || typeof payload.method !== "string" || !Array.isArray(payload.args)) return undefined;
  const scripts = await listScripts();
  const script = scripts.find((item) => item.enabled && worldIdFor(item.id) === sender.userScriptWorldId);
  if (!script || !isGrantAllowed(script, payload.method)) throw new Error("Shim denied an undeclared userscript capability.");
  const first = payload.args[0];
  switch (payload.method) {
    case "setValue":
      if (typeof first !== "string") throw new Error("GM value keys must be strings.");
      await setScriptValue(script.id, first, payload.args[1]); return true;
    case "deleteValue":
      if (typeof first !== "string") throw new Error("GM value keys must be strings.");
      await deleteScriptValue(script.id, first); return true;
    case "openInTab": {
      if (typeof first !== "string") throw new Error("GM_openInTab requires a URL.");
      const url = new URL(first);
      if (!["http:", "https:"].includes(url.protocol)) throw new Error("Only HTTP and HTTPS URLs can be opened.");
      const options = payload.args[1] && typeof payload.args[1] === "object" ? payload.args[1] as { active?: boolean } : {};
      return browser.tabs.create({ url: url.href, active: options.active !== false });
    }
    case "notification": {
      const details = first && typeof first === "object" ? first as { title?: string; text?: string; image?: string } : { title: String(payload.args[1] ?? ""), text: String(first ?? "") };
      return browser.notifications.create({
        type: "basic", title: String(details.title ?? "Shim userscript"), message: String(details.text ?? ""),
        ...(details.image ? { iconUrl: details.image } : {})
      });
    }
    default: throw new Error("Unsupported Shim userscript API: " + payload.method);
  }
}
async function initialize(): Promise<void> {
  if (!userScripts || !(await hasPermission())) return;
  runtime.onUserScriptMessage?.addListener(onUserScriptMessage);
  await syncScripts();
}
browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes["shim:scripts:v1"]) scheduleSync();
});
browser.permissions.onAdded.addListener((permissions) => {
  if (permissions.permissions?.includes("userScripts")) void initialize().catch((error: unknown) => console.error("[Shim] Initialization failed:", error));
});
browser.runtime.onInstalled.addListener(() => { void initialize().catch((error: unknown) => console.error("[Shim] Initialization failed:", error)); });
browser.runtime.onStartup.addListener(() => { void initialize().catch((error: unknown) => console.error("[Shim] Startup failed:", error)); });
void initialize().catch((error: unknown) => console.error("[Shim] Startup failed:", error));

browser.runtime.onMessage.addListener(async (message) => {
  if (!message || typeof message !== "object") return undefined;
  const request = message as { type?: string; href?: string };
  if (request.type === "SHIM_GET_MATCHING_SCRIPTS" && typeof request.href === "string") {
    return (await listScripts()).filter((script) => script.enabled && scriptMatches(script.metadata, request.href!));
  }
  if (request.type === "SHIM_GET_STATUS") {
    const scripts: UserScript[] = await listScripts();
    return { total: scripts.length, enabled: scripts.filter((script) => script.enabled).length, executionAvailable: Boolean(getUserScriptsApi() && await hasPermission()) };
  }
  return undefined;
});