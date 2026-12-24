import { listScripts, saveScript, setScriptValue, deleteScriptValue, getScriptValues } from "../shared/storage";
import { shouldRewriteRedirectToGet, shouldStripAuthorizationOnRedirect } from "../shared/http-redirect";
import { scriptMatches } from "../shared/matcher";
import { isConnectAllowed } from "../shared/permissions";
import { hostPatternsForMetadata } from "../shared/permissions";
import { createRegistration, isGrantAllowed, isUserScriptSenderAllowed, worldIdFor } from "./user-script-engine";
import { attachSpaLifecycleListeners } from "./lifecycle";
import { writeClipboard } from "./clipboard";
import type { UserScriptsAPI, UserScriptMessageSender, UserScriptPort } from "./user-script-engine";
import type { UserScript } from "../shared/types";

type ShimPermissions = {
  contains(details: { permissions?: string[]; origins?: string[] }): Promise<boolean>;
  onAdded: { addListener(listener: (details: { permissions?: string[]; origins?: string[] }) => void): void };
  onRemoved: { addListener(listener: (details: { permissions?: string[]; origins?: string[] }) => void): void };
};
const permissions = browser.permissions as unknown as ShimPermissions;
function getUserScriptsApi(): UserScriptsAPI | undefined {
  return (browser as unknown as { userScripts?: UserScriptsAPI }).userScripts;
}
const runtime = browser.runtime as typeof browser.runtime & {
  onUserScriptMessage?: { addListener(listener: (message: unknown, sender: UserScriptMessageSender) => Promise<unknown> | unknown): void };
  onUserScriptConnect?: { addListener(listener: (port: UserScriptPort) => void): void };
};
let syncQueue: Promise<void> = Promise.resolve();
let syncGeneration = 0;
let messageListenerRegistered = false;
let userScriptConnectListenerRegistered = false;
const lifecycleRegistrations = new Map<string, { script: UserScript; registration: Awaited<ReturnType<typeof createRegistration>> }>();
const valueListenerPorts = new Map<UserScriptPort, { scriptId: string; contextId: string }>();
const activeRequests = new Map<string, AbortController>();
const cancelledRequests = new Set<string>();
const activeDownloads = new Map<string, { downloadId: number; scriptId: string; worldId: string; requestId: string }>();
const downloadEventPorts = new Map<UserScriptPort, { scriptId: string; worldId: string }>();
const requestEventQueues = new Map<string, Array<Record<string, unknown>>>();
const requestEventKey = (worldId: string, requestId: string): string => worldId + ":" + requestId;
type MenuCommand = { tabId: number; scriptId: string; worldId: string; commandId: string; caption: string; title?: string; accessKey?: string; documentId?: string };
const menuCommands = new Map<string, MenuCommand>();
const menuCommandKey = (tabId: number, scriptId: string, commandId: string): string => tabId + ":" + scriptId + ":" + commandId;
const clearMenuCommandsForTab = (tabId: number): void => {
  for (const [key, command] of menuCommands) if (command.tabId === tabId) menuCommands.delete(key);
};
browser.tabs.onRemoved.addListener(clearMenuCommandsForTab);
(browser.webNavigation as unknown as { onCommitted: { addListener(listener: (details: { tabId: number; frameId: number }) => void): void } }).onCommitted.addListener((details) => {
  if (details.frameId === 0) clearMenuCommandsForTab(details.tabId);
});
type ShimDownloadsApi = { download(options: { url: string; filename?: string; saveAs?: boolean; conflictAction?: "uniquify" | "overwrite" | "prompt"; method?: string; body?: string; headers?: Array<{ name: string; value: string }> }): Promise<number>; cancel(id: number): Promise<void>; onChanged?: { addListener(listener: (delta: { id: number; state?: { current: string }; error?: { current: string } }) => void): void } };
const downloadsApi = (browser as unknown as { downloads?: ShimDownloadsApi }).downloads;

async function hasPermission(): Promise<boolean> {
  return permissions.contains({ permissions: ["userScripts"] });
}

async function syncScripts(generation: number): Promise<void> {
  const isCurrent = (): boolean => generation === syncGeneration;
  const api = getUserScriptsApi();
  if (!api) {
    if (isCurrent()) lifecycleRegistrations.clear();
    return;
  }
  if (!isCurrent()) return;

  // Remove the previous browser-side snapshot before awaiting permissions,
  // dependency downloads, or storage reads. Otherwise a disabled or edited
  // script can continue running while its replacement is being prepared.
  try {
    await api.unregister();
  } catch (error) {
    // Permission revocation can make unregister unavailable. Suppress only
    // when the execution permission is actually gone; preserve real API errors.
    if (await hasPermission()) throw error;
  }
  lifecycleRegistrations.clear();
  if (!isCurrent()) return;
  if (!(await hasPermission())) return;
  if (!isCurrent()) return;

  const scripts = (await listScripts()).filter((script) => script.enabled);
  if (!isCurrent()) return;
  const activeIds = new Set(scripts.map((script) => script.id));
  for (const [key, command] of menuCommands) if (!activeIds.has(command.scriptId)) menuCommands.delete(key);
  for (const [port, context] of valueListenerPorts) {
    if (!activeIds.has(context.scriptId)) { valueListenerPorts.delete(port); try { port.disconnect(); } catch { /* Port already closed. */ } }
  }
  const permittedScripts: UserScript[] = [];
  for (const script of scripts) {
    const origins = hostPatternsForMetadata(script.metadata);
    if (await permissions.contains({ origins })) permittedScripts.push(script);
    if (!isCurrent()) return;
  }
  const registrations: Awaited<ReturnType<typeof createRegistration>>[] = [];
  const registeredScripts: UserScript[] = [];
  const nextLifecycleRegistrations = new Map<string, { script: UserScript; registration: Awaited<ReturnType<typeof createRegistration>> }>();
  for (const script of permittedScripts) {
    if (!isCurrent()) return;
    try {
      const registration = await createRegistration(script);
      if (!isCurrent()) return;
      registrations.push(registration);
      registeredScripts.push(script);
      nextLifecycleRegistrations.set(script.id, { script, registration });
    } catch (error) {
      console.warn("[Shim] Skipping script with unavailable or invalid dependencies:", script.metadata.name, error);
    }
  }
  for (const script of registeredScripts) {
    if (!isCurrent()) return;
    if (script.metadata.grants.some((grant) => grant.startsWith("GM_") || grant.startsWith("GM."))) {
      await api.configureWorld({ worldId: worldIdFor(script.id), messaging: true });
    }
  }
  if (!isCurrent()) return;
  if (registrations.length) await api.register(registrations);
  if (!isCurrent()) {
    // A newer sync was requested while registration was pending. Do not leave
    // the stale snapshot active; the serialized queue will apply the new one.
    await api.unregister();
    return;
  }
  for (const [id, item] of nextLifecycleRegistrations) lifecycleRegistrations.set(id, item);
}

const webNavigation = browser.webNavigation as unknown as Parameters<typeof attachSpaLifecycleListeners>[0];
const lifecycleTabs = browser.tabs as unknown as Parameters<typeof attachSpaLifecycleListeners>[1];
attachSpaLifecycleListeners(
  webNavigation,
  lifecycleTabs,
  getUserScriptsApi,
  () => lifecycleRegistrations.values()
);

function scheduleSync(): Promise<void> {
  const generation = ++syncGeneration;
  syncQueue = syncQueue.then(() => syncScripts(generation)).catch((error: unknown) => {
    console.error("[Shim] Script synchronization failed:", error);
  });
  return syncQueue;
}


function valuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  try { return JSON.stringify(left) === JSON.stringify(right); } catch { return false; }
}

function broadcastValueChange(
  scriptId: string, key: string, oldValue: unknown, newValue: unknown,
  deleted: boolean, sourceContextId: string
): void {
  for (const [port, context] of valueListenerPorts) {
    if (context.scriptId !== scriptId || context.contextId === sourceContextId) continue;
    try {
      port.postMessage({
        __shim: true, type: "value-changed", key, oldValue,
        ...(deleted ? { deleted: true } : { newValue })
      });
    } catch {
      valueListenerPorts.delete(port);
    }
  }
}

function onUserScriptConnect(port: UserScriptPort): void {
  const worldId = port.sender?.userScriptWorldId;
  if (!worldId || (port.name !== "shim-value-listeners" && port.name !== "shim-download-events") ||
      typeof port.sender?.url !== "string" || !Number.isInteger(port.sender?.tab?.id) ||
      !Number.isInteger(port.sender?.frameId)) {
    try { port.disconnect(); } catch { /* Port already closed. */ }
    return;
  }
  if (port.name === "shim-download-events") {
    port.onMessage.addListener((message) => {
      if (!message || typeof message !== "object") return;
      const payload = message as { __shim?: boolean; type?: string };
      if (payload.__shim !== true || payload.type !== "register-download-context") return;
      void listScripts().then(async (scripts) => {
        const script = scripts.find((item) => isUserScriptSenderAllowed(item, port.sender!));
        if (!script || !isGrantAllowed(script, "download") ||
            !(await permissions.contains({ permissions: ["downloads"] }))) {
          try { port.disconnect(); } catch { /* Port already closed. */ }
          return;
        }
        downloadEventPorts.set(port, { scriptId: script.id, worldId });
      }).catch((error: unknown) => {
        console.error("[Shim] Could not register a download event port:", error);
        try { port.disconnect(); } catch { /* Port already closed. */ }
      });
    });
    port.onDisconnect.addListener(() => downloadEventPorts.delete(port));
    return;
  }
  const onPortMessage = (message: unknown): void => {
    if (!message || typeof message !== "object") return;
    const payload = message as { __shim?: boolean; type?: string; contextId?: string };
    if (payload.__shim !== true || payload.type !== "register-value-context" ||
        typeof payload.contextId !== "string" || payload.contextId.length > 128) return;
    const contextId = payload.contextId;
    void listScripts().then((scripts) => {
      const script = scripts.find((item) => isUserScriptSenderAllowed(item, port.sender!));
      if (!script || !isGrantAllowed(script, "addValueChangeListener")) {
        try { port.disconnect(); } catch { /* Port already closed. */ }
        return;
      }
      valueListenerPorts.set(port, { scriptId: script.id, contextId });
    }).catch((error: unknown) => {
      console.error("[Shim] Could not register a value listener port:", error);
      try { port.disconnect(); } catch { /* Port already closed. */ }
    });
  };
  port.onMessage.addListener(onPortMessage);
  port.onDisconnect.addListener(() => valueListenerPorts.delete(port));
}

function finishDownload(downloadId: number, state: "complete" | "interrupted", error?: string): void {
  for (const [key, item] of activeDownloads) {
    if (item.downloadId !== downloadId) continue;
    const message = state === "complete"
      ? { __shim: true, type: "download-complete", requestId: item.requestId, downloadId }
      : { __shim: true, type: "download-error", requestId: item.requestId, downloadId, error: error || "Download interrupted." };
    for (const [port, context] of downloadEventPorts) {
      if (context.scriptId !== item.scriptId || context.worldId !== item.worldId) continue;
      try { port.postMessage(message); } catch { downloadEventPorts.delete(port); }
    }
    activeDownloads.delete(key);
  }
}

downloadsApi?.onChanged?.addListener((delta) => {
  const state = delta.state?.current;
  if (state === "complete" || state === "interrupted") finishDownload(delta.id, state, delta.error?.current);
});

function emitNetworkEvent(worldId: string, requestId: string, event: Record<string, unknown>): void {
  const key = requestEventKey(worldId, requestId);
  let queue = requestEventQueues.get(key);
  if (!queue) {
    queue = [];
    requestEventQueues.set(key, queue);
  }
  if (queue.length < 512) queue.push(event);
}

function decodeRequestBase64(encoded: string): Uint8Array {
  const raw = atob(encoded);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index++) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

function deserializeRequestBody(data: unknown): BodyInit | undefined {
  if (data === undefined || data === null) return undefined;
  if (!data || typeof data !== "object" || !("__shimBodyType" in data)) {
    if (typeof data === "string") return data;
    throw new Error("Unsupported GM_xmlhttpRequest body serialization.");
  }
  const payload = data as Record<string, unknown>;
  const kind = payload.__shimBodyType;
  if (kind === "text" || kind === "json" || kind === "urlsearchparams") {
    if (typeof payload.value !== "string") throw new Error("Invalid serialized request body.");
    return payload.value;
  }
  if (kind === "binary" || kind === "blob") {
    if (typeof payload.data !== "string") throw new Error("Invalid binary request body.");
    const bytes = decodeRequestBase64(payload.data);
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    return kind === "blob" ? new Blob([buffer], { type: typeof payload.mimeType === "string" ? payload.mimeType : "" }) : buffer;
  }
  if (kind === "formdata") {
    if (!Array.isArray(payload.entries) || payload.entries.length > 500) throw new Error("Invalid FormData request body.");
    const form = new FormData();
    for (const rawEntry of payload.entries) {
      if (!rawEntry || typeof rawEntry !== "object") continue;
      const entry = rawEntry as Record<string, unknown>;
      if (typeof entry.name !== "string" || entry.name.length > 1024) continue;
      if (entry.kind === "text" && typeof entry.value === "string") form.append(entry.name, entry.value);
      else if (entry.kind === "file" && typeof entry.data === "string") {
        const bytes = decodeRequestBase64(entry.data);
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
        const blob = new Blob([buffer], { type: typeof entry.mimeType === "string" ? entry.mimeType : "application/octet-stream" });
        form.append(entry.name, blob, typeof entry.filename === "string" ? entry.filename.slice(0, 255) : "blob");
      }
    }
    return form;
  }
  throw new Error("Unsupported GM_xmlhttpRequest body type.");
}

async function performXmlHttpRequest(
  script: UserScript,
  worldId: string,
  requestId: string,
  details: Record<string, unknown>
): Promise<unknown> {
  if (typeof details.url !== "string" || details.url.length > 8192) throw new Error("GM_xmlhttpRequest requires a valid URL.");
  let currentUrl = new URL(details.url);
  const requestKey = worldId + ":" + requestId;
  if (cancelledRequests.delete(requestKey)) throw new Error("The request was aborted.");
  let method = String(details.method || "GET").toUpperCase();
  if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].includes(method)) {
    activeRequests.delete(requestKey);
    throw new Error("This HTTP method is not supported.");
  }
  const responseType = typeof details.responseType === "string" ? details.responseType : "text";
  if (!["text", "json", "arraybuffer", "blob"].includes(responseType)) {
    activeRequests.delete(requestKey);
    throw new Error("Unsupported responseType. Use text, json, arraybuffer, or blob.");
  }
  const redirectMode = typeof details.redirect === "string" ? details.redirect : "follow";
  if (!["follow", "error", "manual"].includes(redirectMode)) {
    activeRequests.delete(requestKey);
    throw new Error("Invalid redirect mode. Use follow, error, or manual.");
  }
  let body = deserializeRequestBody(details.data);
  if (method === "GET" || method === "HEAD") body = undefined;
  const headers = new Headers();
  if (details.headers && typeof details.headers === "object") {
    const entries = Array.isArray(details.headers)
      ? details.headers as Array<[string, unknown]>
      : Object.entries(details.headers as Record<string, unknown>);
    for (const [name, value] of entries) {
      if (typeof name !== "string") continue;
      const lower = name.toLowerCase();
      if (["cookie", "host", "origin", "referer", "content-length"].includes(lower) ||
          lower.startsWith("sec-") || lower.startsWith("proxy-")) {
        activeRequests.delete(requestKey);
        throw new Error("Restricted request header: " + name);
      }
      if (typeof value !== "string") {
        activeRequests.delete(requestKey);
        throw new Error("Request header values must be strings.");
      }
      headers.set(name, value);
    }
  }
  const bodyDescriptor = details.data && typeof details.data === "object"
    ? details.data as Record<string, unknown> : undefined;
  if (bodyDescriptor?.__shimBodyType === "urlsearchparams" && !headers.has("content-type")) {
    headers.set("content-type", "application/x-www-form-urlencoded;charset=UTF-8");
  } else if (bodyDescriptor?.__shimBodyType === "json" && !headers.has("content-type")) {
    headers.set("content-type", "application/json;charset=UTF-8");
  } else if (bodyDescriptor?.__shimBodyType === "blob" && typeof bodyDescriptor.mimeType === "string" &&
      bodyDescriptor.mimeType && !headers.has("content-type")) {
    headers.set("content-type", bodyDescriptor.mimeType);
  } else if (bodyDescriptor?.__shimBodyType === "formdata") {
    headers.delete("content-type");
  }
  if ((typeof details.user === "string" || typeof details.password === "string") && !headers.has("authorization")) {
    const credentials = new TextEncoder().encode(String(details.user || "") + ":" + String(details.password || ""));
    let binary = "";
    for (let offset = 0; offset < credentials.length; offset += 0x8000) {
      binary += String.fromCharCode(...credentials.subarray(offset, offset + 0x8000));
    }
    headers.set("authorization", "Basic " + btoa(binary));
  }
  const controller = new AbortController();
  activeRequests.set(requestKey, controller);
  emitNetworkEvent(worldId, requestId, { type: "request-state", readyState: 1 });
  const timeout = typeof details.timeout === "number" && Number.isFinite(details.timeout)
    ? Math.max(0, Math.min(details.timeout, 120000)) : 0;
  const timeoutId = timeout ? setTimeout(() => controller.abort("timeout"), timeout) : undefined;
  const credentials: RequestCredentials = details.anonymous === true || details.withCredentials === false ? "omit" : "include";
  const cache: RequestCache = details.nocache === true ? "no-store" : details.revalidate === true ? "no-cache" : "default";
  try {
    let response: Response | undefined;
    for (let redirects = 0; redirects <= 5; redirects++) {
      if (currentUrl.protocol !== "https:" && currentUrl.protocol !== "http:") {
        throw new Error("Only HTTP and HTTPS URLs are supported.");
      }
      if (currentUrl.username || currentUrl.password) {
        throw new Error("Request URLs and redirects must not contain embedded credentials.");
      }
      if (!isConnectAllowed(script.metadata, currentUrl.href)) {
        throw new Error("Request host is not allowed by this script's @connect metadata.");
      }
      response = await fetch(currentUrl.href, {
        method, headers, ...(body === undefined || method === "GET" || method === "HEAD" ? {} : { body }),
        credentials, redirect: "manual", cache, referrerPolicy: "no-referrer", signal: controller.signal
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      if (redirectMode === "error") throw new Error("The request was redirected and redirect mode is error.");
      if (redirectMode === "manual") break;
      const location = response.headers.get("location");
      if (!location) break;
      if (redirects === 5) throw new Error("Too many redirects.");
      const nextUrl = new URL(location, currentUrl);
      if (shouldStripAuthorizationOnRedirect(currentUrl.href, nextUrl.href)) headers.delete("authorization");
      await response.body?.cancel().catch(() => undefined);
      currentUrl = nextUrl;
      if (shouldRewriteRedirectToGet(response.status, method)) {
        method = "GET";
        body = undefined;
        for (const header of ["content-type", "content-encoding", "content-language", "content-location"]) headers.delete(header);
      }
    }
    if (!response || response.type === "opaqueredirect") throw new Error("The server returned an unreadable redirect.");
    const responseHeaders: string[] = [];
    response.headers.forEach((value, name) => responseHeaders.push(name + ": " + value));
    const responseEvent = {
      status: response.status, statusText: response.statusText, finalUrl: currentUrl.href,
      responseHeaders: responseHeaders.join("\r\n"),
      ...(details.context === undefined ? {} : { context: details.context })
    };
    emitNetworkEvent(worldId, requestId, { type: "request-state", readyState: 2, ...responseEvent });
    const contentLength = Number(response.headers.get("content-length"));
    const lengthComputable = Number.isFinite(contentLength) && contentLength >= 0;
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    const mimeSource = typeof details.overrideMimeType === "string" ? details.overrideMimeType : response.headers.get("content-type") || "";
    const charset = mimeSource.match(/charset\s*=\s*["']?([^;"'\s]+)/i)?.[1] || "utf-8";
    let decoder: TextDecoder | undefined;
    if (responseType !== "arraybuffer" && responseType !== "blob") {
      try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder(); }
    }
    let partialText = "";
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > 5 * 1024 * 1024) {
          await reader.cancel();
          throw new Error("Response exceeded the 5 MB safety limit.");
        }
        chunks.push(value);
        const responseTextChunk = decoder ? decoder.decode(value, { stream: true }) : "";
        partialText += responseTextChunk;
        emitNetworkEvent(worldId, requestId, {
          type: "request-state", readyState: 3, ...responseEvent,
          ...(decoder ? { responseTextChunk } : {})
        });
        emitNetworkEvent(worldId, requestId, {
          type: "progress", loaded: total,
          ...(lengthComputable ? { total: contentLength } : {}),
          lengthComputable
        });
      }
    }
    if (decoder) partialText += decoder.decode();
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const responseText = decoder ? partialText : "";
    let responseValue: unknown = responseText;
    if (responseType === "json") {
      try { responseValue = JSON.parse(responseText) as unknown; } catch { responseValue = null; }
    } else if (responseType === "arraybuffer" || responseType === "blob") {
      let binary = "";
      for (let index = 0; index < bytes.length; index += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
      }
      responseValue = {
        __shimBinary: responseType, data: btoa(binary),
        ...(responseType === "blob" ? { type: response.headers.get("content-type") || "application/octet-stream" } : {})
      };
    }
    return {
      readyState: 4, ...responseEvent,
      responseText: responseType === "arraybuffer" || responseType === "blob" ? null : responseText,
      response: responseValue
    };
  } catch (error) {
    if (controller.signal.aborted) {
      const reason = controller.signal.reason === "timeout" ? "timeout" : "abort";
      throw new Error(reason === "timeout" ? "The request timed out." : "The request was aborted.");
    }
    throw error;
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
    activeRequests.delete(requestKey);
  }
}


async function startDownload(
  script: UserScript, worldId: string, requestId: string, details: Record<string, unknown>
): Promise<number> {
  if (!downloadsApi) throw new Error("Firefox downloads API is unavailable.");
  if (!(await permissions.contains({ permissions: ["downloads"] }))) {
    throw new Error("Download permission is not enabled. Open Shim settings and enable downloads.");
  }
  if (typeof details.url !== "string" || details.url.length > 8192) throw new Error("GM_download requires a valid URL.");
  const url = new URL(details.url);
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password) {
    throw new Error("GM_download only accepts HTTP(S) URLs without embedded credentials.");
  }
  if (!isConnectAllowed(script.metadata, url.href)) {
    throw new Error("Download host is not allowed by this script's @connect metadata.");
  }
  const rawName = typeof details.name === "string" ? details.name : "";
  if (rawName.length > 240 || /[\\u0000-\\u001f\\u007f]/.test(rawName) || rawName.includes("/") || rawName.includes("\\\\") || rawName === "." || rawName === "..") {
    throw new Error("GM_download filename must be a safe filename without directory paths.");
  }
  const conflict = details.conflictAction;
  if (conflict !== undefined && !["uniquify", "overwrite", "prompt"].includes(String(conflict))) {
    throw new Error("Unsupported download conflict action.");
  }
  const headers: Array<{ name: string; value: string }> = [];
  if (details.headers && typeof details.headers === "object" && !Array.isArray(details.headers)) {
    for (const [name, value] of Object.entries(details.headers as Record<string, unknown>)) {
      if (typeof value !== "string" || /[\r\n]/.test(name + value)) throw new Error("Invalid download header.");
      if (/^(cookie|authorization|proxy-authorization|host|origin|referer)$/i.test(name)) {
        throw new Error("Sensitive request headers are not permitted for GM_download.");
      }
      headers.push({ name, value });
    }
  }
  if (headers.length > 30) throw new Error("Too many download headers.");
  const method = typeof details.method === "string" ? details.method.toUpperCase() : "GET";
  if (!["GET", "POST"].includes(method)) throw new Error("GM_download supports GET and POST only.");
  const body = details.data === undefined ? undefined : details.data;
  if (body !== undefined && (typeof body !== "string" || body.length > 1_000_000 || method !== "POST")) {
    throw new Error("GM_download data must be a string up to 1 MB and requires POST.");
  }
  const downloadId = await downloadsApi.download({
    url: url.href,
    ...(rawName ? { filename: rawName } : {}),
    saveAs: details.saveAs === true,
    conflictAction: conflict === "overwrite" || conflict === "prompt" ? conflict : "uniquify",
    method,
    ...(typeof body === "string" ? { body } : {}),
    ...(headers.length ? { headers } : {})
  });
  activeDownloads.set(worldId + ":" + requestId, { downloadId, scriptId: script.id, worldId, requestId });
  return downloadId;
}

async function onUserScriptMessage(message: unknown, sender: UserScriptMessageSender): Promise<unknown> {
  if (!message || typeof message !== "object" || !sender.userScriptWorldId ||
      typeof sender.url !== "string" || !Number.isInteger(sender.tab?.id) ||
      !Number.isInteger(sender.frameId)) return undefined;
  const payload = message as { __shim?: boolean; method?: string; args?: unknown[] };
  if (payload.__shim !== true || typeof payload.method !== "string" || !Array.isArray(payload.args)) return undefined;
  const scripts = await listScripts();
  const script = scripts.find((item) => isUserScriptSenderAllowed(item, sender));
  const grantMethod = payload.method === "pollNetworkEvents" ? "xmlHttpRequest" : payload.method;
  if (!script || !isGrantAllowed(script, grantMethod)) {
    throw new Error("Shim denied an undeclared userscript capability.");
  }
  const first = payload.args[0];
  switch (payload.method) {
    case "setValue": {
      if (typeof first !== "string") throw new Error("GM value keys must be strings.");
      const values = await getScriptValues(script.id);
      const had = Object.prototype.hasOwnProperty.call(values, first);
      const oldValue = values[first];
      const newValue = payload.args[1];
      await setScriptValue(script.id, first, newValue);
      if (!had || !valuesEqual(oldValue, newValue)) {
        broadcastValueChange(script.id, first, oldValue, newValue, false,
          typeof payload.args[2] === "string" ? payload.args[2] : "");
      }
      return true;
    }
    case "deleteValue": {
      if (typeof first !== "string") throw new Error("GM value keys must be strings.");
      const values = await getScriptValues(script.id);
      const had = Object.prototype.hasOwnProperty.call(values, first);
      const oldValue = values[first];
      await deleteScriptValue(script.id, first);
      if (had) {
        broadcastValueChange(script.id, first, oldValue, undefined, true,
          typeof payload.args[1] === "string" ? payload.args[1] : "");
      }
      return true;
    }
    case "setClipboard": {
      await writeClipboard(first as string, payload.args[1], permissions, navigator.clipboard);
      return true;
    }
    case "registerMenuCommand": {
      const tabId = sender.tab?.id;
      if (!Number.isInteger(tabId) || sender.frameId !== 0) return false;
      const commandId = first, caption = payload.args[1];
      const options = payload.args[2] && typeof payload.args[2] === "object" ? payload.args[2] as { title?: unknown; accessKey?: unknown } : {};
      if ((typeof commandId !== "string" && typeof commandId !== "number") || typeof caption !== "string" || !caption.trim() || caption.length > 256) {
        throw new Error("Invalid userscript menu command.");
      }
      const key = menuCommandKey(tabId as number, script.id, String(commandId));
      const count = [...menuCommands.values()].filter((item) => item.tabId === tabId && item.scriptId === script.id).length;
      if (!menuCommands.has(key) && count >= 100) throw new Error("A script cannot register more than 100 menu commands per tab.");
      menuCommands.set(key, {
        tabId: tabId as number, scriptId: script.id, worldId: sender.userScriptWorldId!,
        commandId: String(commandId), caption: caption.trim(),
        ...(typeof options.title === "string" ? { title: options.title.slice(0, 512) } : {}),
        ...(typeof options.accessKey === "string" ? { accessKey: options.accessKey.slice(0, 1) } : {}),
        ...(sender.documentId ? { documentId: sender.documentId } : {})
      });
      return true;
    }
    case "unregisterMenuCommand": {
      const tabId = sender.tab?.id;
      if (!Number.isInteger(tabId) || (typeof first !== "string" && typeof first !== "number")) return false;
      return menuCommands.delete(menuCommandKey(tabId as number, script.id, String(first)));
    }
    case "download": {
      if (typeof first !== "string" || first.length > 128) throw new Error("Invalid download request ID.");
      const details = payload.args[1];
      if (!details || typeof details !== "object" || Array.isArray(details)) throw new Error("Invalid download details.");
      return startDownload(script, sender.userScriptWorldId, first, details as Record<string, unknown>);
    }
    case "abortDownload": {
      if (typeof first !== "string") return false;
      const key = sender.userScriptWorldId + ":" + first;
      const download = activeDownloads.get(key);
      if (!download || !downloadsApi) return false;
      await downloadsApi.cancel(download.downloadId);
      finishDownload(download.downloadId, "interrupted", "Download aborted.");
      return true;
    }
    case "openInTab": {
      if (typeof first !== "string") throw new Error("GM_openInTab requires a URL.");
      const url = new URL(first);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only HTTP and HTTPS URLs can be opened.");
      const options = payload.args[1] && typeof payload.args[1] === "object"
        ? payload.args[1] as { active?: boolean }
        : {};
      return browser.tabs.create({ url: url.href, active: options.active !== false });
    }
    case "pollNetworkEvents": {
      if (typeof first !== "string" || first.length > 128) throw new Error("Invalid request ID.");
      const key = requestEventKey(sender.userScriptWorldId, first);
      const queue = requestEventQueues.get(key);
      const events = queue ? queue.splice(0) : [];
      if (queue && queue.length === 0 && !activeRequests.has(key) && !cancelledRequests.has(key)) {
        requestEventQueues.delete(key);
      }
      return events;
    }
    case "xmlHttpRequest": {
      if (typeof first !== "string" || first.length > 128) throw new Error("Invalid request ID.");
      const details = payload.args[1];
      if (!details || typeof details !== "object" || Array.isArray(details)) throw new Error("Invalid request details.");
      return performXmlHttpRequest(script, sender.userScriptWorldId, first, details as Record<string, unknown>);
    }
    case "abortRequest": {
      if (typeof first !== "string") return false;
      const requestKey = sender.userScriptWorldId + ":" + first;
      const controller = activeRequests.get(requestKey);
      if (controller) { controller.abort("abort"); return true; }
      if (cancelledRequests.size >= 256) {
        const oldest = cancelledRequests.values().next().value;
        if (typeof oldest === "string") cancelledRequests.delete(oldest);
      }
      cancelledRequests.add(requestKey);
      return true;
    }
    case "notification": {
      const details = first && typeof first === "object"
        ? first as { title?: string; text?: string; image?: string }
        : { title: String(payload.args[1] ?? ""), text: String(first ?? "") };
      return browser.notifications.create({
        type: "basic",
        title: String(details.title ?? "Shim userscript"),
        message: String(details.text ?? ""),
        ...(details.image ? { iconUrl: details.image } : {})
      });
    }
    default:
      throw new Error("Unsupported Shim userscript API: " + payload.method);
  }
}

async function initialize(): Promise<void> {
  const api = getUserScriptsApi();
  if (!api || !(await hasPermission())) {
    lifecycleRegistrations.clear();
    return;
  }
  if (!messageListenerRegistered && runtime.onUserScriptMessage) {
    runtime.onUserScriptMessage.addListener(onUserScriptMessage);
    messageListenerRegistered = true;
  }
  if (!userScriptConnectListenerRegistered && runtime.onUserScriptConnect) {
    runtime.onUserScriptConnect.addListener(onUserScriptConnect);
    userScriptConnectListenerRegistered = true;
  }
  await scheduleSync();
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes["shim:scripts:v1"]) {
    // Stop SPA reinjection from using stale enabled/source snapshots while sync is pending.
    lifecycleRegistrations.clear();
    scheduleSync();
  }
});
permissions.onRemoved.addListener(() => {
  // Host or userScripts permission revocation must immediately close the SPA execution path.
  lifecycleRegistrations.clear();
  scheduleSync();
});
permissions.onAdded.addListener((details) => {
  if (details.permissions?.includes("userScripts")) {
    void initialize().catch((error: unknown) => console.error("[Shim] Initialization failed:", error));
    return;
  }
  // Newly granted host origins may make previously skipped scripts eligible.
  if ((details.origins?.length ?? 0) > 0) {
    void scheduleSync().catch((error: unknown) => console.error("[Shim] Permission sync failed:", error));
  }
});
browser.runtime.onInstalled.addListener(() => {
  void initialize().catch((error: unknown) => console.error("[Shim] Initialization failed:", error));
});
browser.runtime.onStartup.addListener(() => {
  void initialize().catch((error: unknown) => console.error("[Shim] Startup failed:", error));
});
void initialize().catch((error: unknown) => console.error("[Shim] Startup failed:", error));

browser.runtime.onMessage.addListener(async (message) => {
  if (!message || typeof message !== "object") return undefined;
  const request = message as { type?: string; href?: string; tabId?: number; scriptId?: string; commandId?: string; enabled?: boolean };
  if (request.type === "SHIM_GET_MATCHING_SCRIPTS" && typeof request.href === "string") {
    return (await listScripts()).filter((script) => script.enabled && scriptMatches(script.metadata, request.href as string));
  }
  if (request.type === "SHIM_GET_SITE_STATE" && typeof request.href === "string" && Number.isInteger(request.tabId)) {
    const scripts = (await listScripts()).filter((script) => scriptMatches(script.metadata, request.href as string));
    return {
      scripts: scripts.map((script) => ({ id: script.id, name: script.metadata.name, description: script.metadata.description || "", enabled: script.enabled, origins: hostPatternsForMetadata(script.metadata) })),
      menuCommands: [...menuCommands.values()].filter((item) => item.tabId === request.tabId && scripts.some((script) => script.id === item.scriptId && script.enabled)).map(({ scriptId, commandId, caption, title, accessKey }) => ({ scriptId, commandId, caption, title, accessKey }))
    };
  }
  if (request.type === "SHIM_SET_SITE_SCRIPT_ENABLED" && typeof request.scriptId === "string" && typeof request.href === "string" && typeof request.enabled === "boolean") {
    const scripts = await listScripts();
    const script = scripts.find((item) => item.id === request.scriptId && scriptMatches(item.metadata, request.href as string));
    if (!script) throw new Error("This script does not match the current site.");
    if (request.enabled && !(await permissions.contains({ permissions: ["userScripts"], origins: hostPatternsForMetadata(script.metadata) }))) {
      throw new Error("Execution and site permissions must be granted before enabling this script.");
    }
    await saveScript({ ...script, enabled: request.enabled, updatedAt: Date.now() });
    if (!request.enabled && Number.isInteger(request.tabId)) {
      for (const [key, command] of menuCommands) if (command.scriptId === script.id && command.tabId === request.tabId) menuCommands.delete(key);
    }
    return { ok: true };
  }
  if (request.type === "SHIM_RUN_MENU_COMMAND" && Number.isInteger(request.tabId) && typeof request.scriptId === "string" && typeof request.commandId === "string") {
    const tabId = request.tabId as number;
    const command = menuCommands.get(menuCommandKey(tabId, request.scriptId, request.commandId));
    if (!command) throw new Error("This menu command is no longer available. Reload the page and try again.");
    const tab = await browser.tabs.get(tabId);
    if (!tab.url || !/^https?:/i.test(tab.url)) throw new Error("Menu commands are unavailable on this page.");
    const scripts = await listScripts();
    const script = scripts.find((item) => item.id === command.scriptId && item.enabled && scriptMatches(item.metadata, tab.url!));
    if (!script) { menuCommands.delete(menuCommandKey(tabId, command.scriptId, command.commandId)); throw new Error("The userscript is no longer enabled for this page."); }
    const api = getUserScriptsApi();
    if (!api) throw new Error("Firefox userScripts API is unavailable.");
    const commandId = JSON.stringify(command.commandId);
    const result = await api.execute({
      target: { tabId, ...(command.documentId ? { documentIds: [command.documentId] } : { frameIds: [0] }) },
      js: [{ code: "globalThis.__shimMenuCommands?.get(" + commandId + ")?.callback?.(new MouseEvent('click'));" }],
      world: "USER_SCRIPT", worldId: command.worldId, injectImmediately: true
    });
    const failed = result.find((item) => item.error);
    if (failed) throw new Error(failed.error);
    return { ok: true };
  }
  if (request.type === "SHIM_GET_STATUS") {
    const scripts: UserScript[] = await listScripts();
    return {
      total: scripts.length,
      enabled: scripts.filter((script) => script.enabled).length,
      executionAvailable: Boolean(getUserScriptsApi() && await hasPermission())
    };
  }
  return undefined;
});