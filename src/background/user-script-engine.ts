import type { UserScript, UserScriptMetadata } from "../shared/types";
import { getScriptValues } from "../shared/storage";
import { scriptMatches } from "../shared/matcher";

export interface RegisteredUserScript {
  id: string;
  js: Array<{ code: string }>;
  matches: string[];
  includeGlobs?: string[];
  excludeMatches?: string[];
  excludeGlobs?: string[];
  runAt: "document_start" | "document_end" | "document_idle";
  allFrames: boolean;
  world: "USER_SCRIPT";
  worldId: string;
}
export interface UserScriptsAPI {
  configureWorld(options: { worldId: string; messaging: boolean }): Promise<void>;
  getScripts(): Promise<RegisteredUserScript[]>;
  register(scripts: RegisteredUserScript[]): Promise<void>;
  unregister(filter?: { ids?: string[] }): Promise<void>;
  execute(injection: {
    target: { tabId: number; documentIds?: string[]; frameIds?: number[] };
    js: Array<{ code: string }>;
    world: "USER_SCRIPT";
    worldId: string;
    injectImmediately: boolean;
  }): Promise<Array<{ documentId?: string; frameId: number; error?: string }>>;
}
export interface UserScriptMessageSender {
  userScriptWorldId?: string;
  tab?: { id?: number };
  frameId?: number;
  documentId?: string;
  url?: string;
  origin?: string;
}
export function isUserScriptSenderAllowed(script: UserScript, sender: UserScriptMessageSender): boolean {
  if (!script.enabled || sender.userScriptWorldId !== worldIdFor(script.id) ||
      !Number.isInteger(sender.tab?.id) || (sender.tab?.id ?? -1) < 0 ||
      !Number.isInteger(sender.frameId) || (sender.frameId ?? -1) < 0 ||
      typeof sender.url !== "string") return false;
  let senderUrl: URL;
  try { senderUrl = new URL(sender.url); } catch { return false; }
  if (!["http:", "https:", "file:", "ftp:"].includes(senderUrl.protocol)) return false;
  if (script.metadata.noframes && sender.frameId !== 0) return false;
  return scriptMatches(script.metadata, senderUrl.href);
}
export interface UserScriptPort {
  name: string;
  sender?: UserScriptMessageSender;
  onMessage: { addListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
  postMessage(message: unknown): void;
  disconnect(): void;
}

const LEGACY: Record<string, string> = {
  getValue: "GM_getValue", setValue: "GM_setValue", deleteValue: "GM_deleteValue",
  listValues: "GM_listValues", addValueChangeListener: "GM_addValueChangeListener",
  removeValueChangeListener: "GM_removeValueChangeListener", openInTab: "GM_openInTab",
  download: "GM_download", notification: "GM_notification", xmlHttpRequest: "GM_xmlhttpRequest",
  addElement: "GM_addElement", setClipboard: "GM_setClipboard",
  registerMenuCommand: "GM_registerMenuCommand", unregisterMenuCommand: "GM_unregisterMenuCommand"
};
const MODERN: Record<string, string> = {
  getValue: "GM.getValue", setValue: "GM.setValue", deleteValue: "GM.deleteValue",
  listValues: "GM.listValues", addValueChangeListener: "GM.addValueChangeListener",
  removeValueChangeListener: "GM.removeValueChangeListener", openInTab: "GM.openInTab",
  download: "GM.download", notification: "GM.notification", xmlHttpRequest: "GM.xmlHttpRequest",
  addElement: "GM.addElement", setClipboard: "GM.setClipboard",
  registerMenuCommand: "GM.registerMenuCommand", unregisterMenuCommand: "GM.unregisterMenuCommand"
};
export function worldIdFor(id: string): string {
  // Encode every Unicode code point instead of replacing punctuation with "-",
  // which could make distinct script IDs share the same privileged JS world.
  return "shim-" + Array.from(id, (character) => character.codePointAt(0)!.toString(16)).join("-");
}
function hasGrant(metadata: UserScriptMetadata, legacy: string, modern?: string): boolean {
  return metadata.grants.includes(legacy) || Boolean(modern && metadata.grants.includes(modern));
}
function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function apiBootstrap(script: UserScript, values: Record<string, unknown>, resources: Record<string, { text: string; url: string }>): string {
  const info = {
    script: {
      name: script.metadata.name, namespace: script.metadata.namespace || "",
      version: script.metadata.version || "", description: script.metadata.description || "",
      author: script.metadata.author || "", matches: script.metadata.match,
      includes: script.metadata.include, excludes: script.metadata.exclude, grants: script.metadata.grants
    },
    scriptHandler: "Shim", version: "0.9.1"
  };
  const lines = [
    "(() => {",
    "const __shimValues = " + safeJson(values) + ";",
    "const __shimInfo = Object.freeze(" + safeJson(info) + ");",
    "const __shimResources = " + safeJson(resources) + ";",
    "const __shimHas = (key) => Object.prototype.hasOwnProperty.call(__shimValues, String(key));",
    "const __shimSend = (method, args) => browser.runtime.sendMessage({ __shim: true, method, args });",
    "const __shimNetworkCallbacks = new Map();",
    "const __shimGM = {};",
    "globalThis.__shimMenuCommands = new Map(); let __shimMenuSequence = 1;",
    "const __shimRegisterMenuCommand = (name, callback, optionsOrAccessKey) => {",
    "if (typeof callback !== 'function') throw new TypeError('GM_registerMenuCommand requires a callback.');",
    "const options = typeof optionsOrAccessKey === 'string' ? { accessKey: optionsOrAccessKey } : (optionsOrAccessKey && typeof optionsOrAccessKey === 'object' ? optionsOrAccessKey : {});",
    "const id = options.id !== undefined ? options.id : __shimMenuSequence++;",
    "if (typeof id !== 'string' && typeof id !== 'number') throw new TypeError('Invalid menu command ID.');",
    "const command = { callback, name: String(name).slice(0, 256) }; globalThis.__shimMenuCommands.set(String(id), command);",
    "const pending = __shimSend('registerMenuCommand', [id, command.name, { accessKey: options.accessKey, title: options.title }]); pending.catch(() => {}); return { id, pending };",
    "};",
    "const __shimUnregisterMenuCommand = (id) => { const key = String(id); const removed = globalThis.__shimMenuCommands.delete(key); return removed ? __shimSend('unregisterMenuCommand', [id]) : Promise.resolve(false); };",
    "const __shimAddElement = (...args) => {",
    "let parent, tagName, attributes;",
    "if (typeof args[0] === 'string') { tagName = args[0]; attributes = args[1] || {}; parent = document.head || document.body || document.documentElement; }",
    "else { parent = args[0]; tagName = args[1]; attributes = args[2] || {}; }",
    "if (!parent || typeof parent.appendChild !== 'function' || typeof tagName !== 'string' || !/^[a-z][a-z0-9-]*$/i.test(tagName) || !attributes || typeof attributes !== 'object' || Array.isArray(attributes)) return null;",
    "try { const element = document.createElement(tagName); for (const [name, value] of Object.entries(attributes)) {",
    "if (!/^[a-zA-Z_:][a-zA-Z0-9:._-]*$/.test(name) || name.toLowerCase() === 'srcdoc' || value === undefined || value === null) continue;",
    "if (/^on/i.test(name)) { if (typeof value === 'function' && name in element) element[name] = value; continue; }",
    "if (name === 'style' && typeof value === 'object') { Object.assign(element.style, value); continue; }",
    "if (name in element) { try { element[name] = value; continue; } catch {} }",
    "if (typeof value === 'boolean') { if (value) element.setAttribute(name, ''); else element.removeAttribute(name); } else element.setAttribute(name, String(value));",
    "} parent.appendChild(element); return element; } catch { return null; }",
    "};",
    "const __shimSetClipboard = (data, info) => __shimSend('setClipboard', [String(data), info === undefined ? 'text' : info]);",
    "const __shimValueListeners = new Map(); let __shimListenerSequence = 1; let __shimContextId = \"\"; let __shimNotifyValueChange = () => {};"
  ];
  if (hasGrant(script.metadata, "GM_info")) lines.push("Object.defineProperty(globalThis, 'GM_info', { value: __shimInfo });");
  if (hasGrant(script.metadata, "GM_getResourceText", "GM.getResourceText")) {
    lines.push("globalThis.GM_getResourceText = (name) => __shimResources[String(name)]?.text ?? null;");
    lines.push("__shimGM.getResourceText = (name) => Promise.resolve(globalThis.GM_getResourceText(name));");
  }
  if (hasGrant(script.metadata, "GM_getResourceURL", "GM.getResourceUrl")) {
    lines.push("globalThis.GM_getResourceURL = (name) => __shimResources[String(name)]?.url ?? null;");
    lines.push("__shimGM.getResourceUrl = (name) => Promise.resolve(globalThis.GM_getResourceURL(name));");
  }
  if (hasGrant(script.metadata, "GM_addStyle", "GM.addStyle")) {
    lines.push("const __shimAddStyle = (css) => { const el = document.createElement('style'); el.textContent = String(css); (document.head || document.documentElement).appendChild(el); return el; };");
    lines.push("globalThis.GM_addStyle = __shimAddStyle; __shimGM.addStyle = __shimAddStyle;");
  }
  if (hasGrant(script.metadata, LEGACY.getValue!, MODERN.getValue)) {
    lines.push("globalThis.GM_getValue = (key, fallback) => __shimHas(key) ? __shimValues[String(key)] : fallback;");
    lines.push("__shimGM.getValue = (key, fallback) => Promise.resolve(globalThis.GM_getValue(key, fallback));");
  }
  const hasValueListeners = hasGrant(script.metadata, LEGACY.addValueChangeListener!, MODERN.addValueChangeListener);
  if (hasValueListeners) {
    lines.push("__shimNotifyValueChange = (key, oldValue, newValue, remote) => { for (const [id, listener] of __shimValueListeners) { if (listener.key !== key) continue; try { listener.callback(key, oldValue, newValue, remote); } catch (error) { Promise.resolve().then(() => { throw error; }); } } };");
    lines.push("__shimContextId = (globalThis.crypto?.randomUUID?.() || ('ctx-' + Date.now() + '-' + Math.random().toString(36).slice(2)));");
    lines.push("const __shimValuePort = browser.runtime.connect({ name: 'shim-value-listeners' });");
    lines.push("__shimValuePort.postMessage({ __shim: true, type: 'register-value-context', contextId: __shimContextId });");
    lines.push("__shimValuePort.onMessage.addListener((message) => { if (!message || message.__shim !== true || message.type !== 'value-changed' || typeof message.key !== 'string') return; const key = message.key; const oldValue = message.oldValue; const newValue = message.deleted ? undefined : message.newValue; if (message.deleted) delete __shimValues[key]; else __shimValues[key] = newValue; __shimNotifyValueChange(key, oldValue, newValue, true); });");
    lines.push("globalThis.GM_addValueChangeListener = (key, callback) => { if (typeof callback !== 'function') throw new TypeError('GM_addValueChangeListener requires a callback.'); const id = __shimListenerSequence++; __shimValueListeners.set(id, { key: String(key), callback }); return id; };");
    lines.push("__shimGM.addValueChangeListener = globalThis.GM_addValueChangeListener;");
  }
  if (hasGrant(script.metadata, LEGACY.removeValueChangeListener!, MODERN.removeValueChangeListener)) {
    lines.push("globalThis.GM_removeValueChangeListener = (id) => __shimValueListeners.delete(Number(id));");
    lines.push("__shimGM.removeValueChangeListener = globalThis.GM_removeValueChangeListener;");
  }
  if (hasGrant(script.metadata, LEGACY.setValue!, MODERN.setValue)) {
    lines.push("globalThis.GM_setValue = (key, value) => { const name = String(key); const had = __shimHas(name); const oldValue = __shimValues[name]; __shimValues[name] = value; if (!had || JSON.stringify(oldValue) !== JSON.stringify(value)) __shimNotifyValueChange(name, oldValue, value, false); void __shimSend('setValue', [name, value, __shimContextId]); };");
    lines.push("__shimGM.setValue = (key, value) => { globalThis.GM_setValue(key, value); return Promise.resolve(); };");
  }
  if (hasGrant(script.metadata, LEGACY.deleteValue!, MODERN.deleteValue)) {
    lines.push("globalThis.GM_deleteValue = (key) => { const name = String(key); const had = __shimHas(name); const oldValue = __shimValues[name]; delete __shimValues[name]; if (had) __shimNotifyValueChange(name, oldValue, undefined, false); void __shimSend('deleteValue', [name, __shimContextId]); };");
    lines.push("__shimGM.deleteValue = (key) => { globalThis.GM_deleteValue(key); return Promise.resolve(); };");
  }
  if (hasGrant(script.metadata, LEGACY.listValues!, MODERN.listValues)) {
    lines.push("globalThis.GM_listValues = () => Object.keys(__shimValues);");
    lines.push("__shimGM.listValues = () => Promise.resolve(globalThis.GM_listValues());");
  }
  if (hasGrant(script.metadata, LEGACY.openInTab!, MODERN.openInTab)) {
    lines.push("globalThis.GM_openInTab = (url, options) => __shimSend('openInTab', [String(url), options || {}]);");
    lines.push("__shimGM.openInTab = globalThis.GM_openInTab;");
  }
  if (hasGrant(script.metadata, LEGACY.download!, MODERN.download)) {
    lines.push("const __shimDownloadCallbacks = new Map();");
    lines.push("const __shimDownloadPort = browser.runtime.connect({ name: 'shim-download-events' });");
    lines.push("__shimDownloadPort.postMessage({ __shim: true, type: 'register-download-context' });");
    lines.push("__shimDownloadPort.onMessage.addListener((message) => { if (!message || message.__shim !== true || typeof message.requestId !== 'string') return; const callbacks = __shimDownloadCallbacks.get(message.requestId); if (!callbacks) return; __shimDownloadCallbacks.delete(message.requestId); if (message.type === 'download-complete') { if (typeof callbacks.onload === 'function') callbacks.onload({ id: message.downloadId }); } else if (message.type === 'download-error' && typeof callbacks.onerror === 'function') callbacks.onerror({ error: String(message.error || 'Download failed.') }); });");
    lines.push("const __shimDownload = (details, name) => { const options = typeof details === 'string' ? { url: details, name } : { ...(details || {}) }; const id = 'download-' + Date.now() + '-' + Math.random().toString(36).slice(2); const clean = {}; for (const key of ['url', 'name', 'saveAs', 'conflictAction', 'method', 'headers', 'data']) if (options[key] !== undefined) clean[key] = options[key]; __shimDownloadCallbacks.set(id, { onload: options.onload, onerror: options.onerror }); __shimSend('download', [id, clean]).catch((error) => { const callbacks = __shimDownloadCallbacks.get(id); __shimDownloadCallbacks.delete(id); if (callbacks && typeof callbacks.onerror === 'function') callbacks.onerror({ error: String(error) }); }); return { abort: () => { void __shimSend('abortDownload', [id]); } }; };");
    lines.push("globalThis.GM_download = __shimDownload;");
    lines.push("__shimGM.download = (details) => new Promise((resolve, reject) => { __shimDownload({ ...(details || {}), onload: resolve, onerror: reject }); });");
  }
  if (hasGrant(script.metadata, LEGACY.notification!, MODERN.notification)) {
    lines.push("globalThis.GM_notification = (details, title) => __shimSend('notification', [details, title]);");
    lines.push("__shimGM.notification = globalThis.GM_notification;");
  }
  if (hasGrant(script.metadata, LEGACY.registerMenuCommand!, MODERN.registerMenuCommand)) {
    lines.push("globalThis.GM_registerMenuCommand = (name, callback, options) => __shimRegisterMenuCommand(name, callback, options).id;");
    lines.push("__shimGM.registerMenuCommand = (name, callback, options) => { const result = __shimRegisterMenuCommand(name, callback, options); return result.pending.then(() => result.id); };");
  }
  if (hasGrant(script.metadata, LEGACY.unregisterMenuCommand!, MODERN.unregisterMenuCommand)) {
    lines.push("globalThis.GM_unregisterMenuCommand = (id) => { void __shimUnregisterMenuCommand(id).catch(() => {}); };");
    lines.push("__shimGM.unregisterMenuCommand = (id) => __shimUnregisterMenuCommand(id).then(() => undefined);");
  }
  if (hasGrant(script.metadata, "unsafeWindow")) {
    lines.push("console.warn('[Shim] @grant unsafeWindow is not supported in Firefox MV3 USER_SCRIPT world; page globals remain isolated.');");
  }
  if (hasGrant(script.metadata, LEGACY.addElement!, MODERN.addElement)) {
    lines.push("globalThis.GM_addElement = __shimAddElement;");
    lines.push("__shimGM.addElement = (...args) => Promise.resolve(__shimAddElement(...args));");
  }
  if (hasGrant(script.metadata, LEGACY.setClipboard!, MODERN.setClipboard)) {
    lines.push("globalThis.GM_setClipboard = (data, info, callback) => { const pending = __shimSetClipboard(data, info); if (typeof callback === 'function') pending.then(() => callback(), (error) => callback(error)); };");
    lines.push("__shimGM.setClipboard = (data, info) => __shimSetClipboard(data, info).then(() => undefined);");
  }
  if (hasGrant(script.metadata, LEGACY.xmlHttpRequest!, MODERN.xmlHttpRequest)) {
    lines.push("const __shimDecodeBinary = (value) => { const raw = atob(value.data); const bytes = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i); return value.__shimBinary === 'blob' ? new Blob([bytes], { type: value.type || 'application/octet-stream' }) : bytes.buffer; };");
    lines.push("const __shimDispatchNetworkEvent = (id, message) => { const state = __shimNetworkCallbacks.get(id); if (!state || !message) return; const callbacks = state.callbacks; if (message.type === 'request-state' && typeof callbacks.onreadystatechange === 'function') { const event = { readyState: message.readyState }; for (const key of ['status', 'statusText', 'finalUrl', 'responseHeaders']) if (message[key] !== undefined) event[key] = message[key]; if (typeof message.responseTextChunk === 'string') { state.responseText += message.responseTextChunk; event.responseText = state.responseText; } try { callbacks.onreadystatechange(event); } catch (error) { console.error('[Shim] Userscript request callback failed: onreadystatechange', error); } } if (message.type === 'progress' && typeof callbacks.onprogress === 'function') { try { callbacks.onprogress({ loaded: message.loaded, total: message.total || 0, lengthComputable: message.lengthComputable === true }); } catch (error) { console.error('[Shim] Userscript request callback failed: onprogress', error); } } };");
    lines.push("const __shimRequest = (details) => { const id = 'req-' + Date.now() + '-' + Math.random().toString(36).slice(2); const clean = {}; for (const key of Object.keys(details || {})) { if (!key.startsWith('on') && typeof details[key] !== 'function') clean[key] = details[key]; } const callbacks = details || {}; __shimNetworkCallbacks.set(id, { callbacks, responseText: '' }); const call = (name, event) => { const fn = callbacks[name] || callbacks['on' + name]; if (typeof fn === 'function') { try { fn.call(callbacks, event); } catch (error) { console.error('[Shim] Userscript request callback failed:', name, error); } } }; let __shimAborted = false; let __shimDispatched = false; let __shimSettled = false; let __shimPolling = true; let __shimPollTimer; let __shimPollPending = Promise.resolve(); const pollOnce = () => __shimSend('pollNetworkEvents', [id]).then((events) => { if (Array.isArray(events)) for (const event of events) __shimDispatchNetworkEvent(id, event); }); const poll = () => { if (!__shimPolling) return; __shimPollPending = __shimPollPending.then(pollOnce).catch((error) => { console.error('[Shim] Userscript request event polling failed:', error); }).then(() => { if (__shimPolling) __shimPollTimer = setTimeout(poll, 25); }); }; const stopPolling = async () => { __shimPolling = false; if (__shimPollTimer !== undefined) clearTimeout(__shimPollTimer); const settle = () => new Promise((resolve) => setTimeout(resolve, 500)); await Promise.race([__shimPollPending, settle()]); try { await Promise.race([pollOnce(), settle()]); } catch (error) { console.error('[Shim] Userscript final request event poll failed:', error); } }; const finish = (event = {}) => { if (__shimSettled) return; __shimSettled = true; __shimNetworkCallbacks.delete(id); call('onloadend', { type: 'loadend', readyState: 4, ...event }); }; call('onloadstart', { type: 'loadstart', readyState: 1 }); const promise = __shimSend('xmlHttpRequest', [id, clean]); __shimDispatched = true; poll(); promise.then(async (response) => { await stopPolling(); if (response && response.response && (response.response.__shimBinary === 'arraybuffer' || response.response.__shimBinary === 'blob')) response.response = __shimDecodeBinary(response.response); call('readystatechange', response); call('load', response); finish(response); }, async (error) => { await stopPolling(); const message = String(error); const event = { error: message, readyState: 4 }; call('readystatechange', event); if (message.includes('timed out')) call('timeout', event); else if (message.includes('aborted')) call('abort', event); else call('error', event); finish(event); }); return { abort: () => { if (__shimSettled || __shimAborted) return; __shimAborted = true; if (__shimDispatched) void __shimSend('abortRequest', [id]); } }; };");
    lines.push("globalThis.GM_xmlhttpRequest = __shimRequest;");
    lines.push("__shimGM.xmlHttpRequest = (details) => { let handle; const promise = new Promise((resolve, reject) => { handle = __shimRequest({ ...details, onload: resolve, onerror: reject, ontimeout: reject, onabort: reject }); }); promise.abort = () => { if (handle) handle.abort(); }; return promise; };");
  }
  lines.push("if (Object.keys(__shimGM).length) Object.defineProperty(globalThis, 'GM', { value: Object.freeze(__shimGM), configurable: true });");
  lines.push("})();");
  return lines.join("\n");
}

function matchGuard(metadata: UserScriptMetadata, source: string, bootstrap = "", requiredSources: string[] = []): string {
  const lines = [
    "(() => {",
    "const m = " + safeJson(metadata) + ";",
    "const u = new URL(location.href);",
    "const glob = (p) => new RegExp('^' + p.replace(/[.+^$\\u007b\\u007d()|[\\]\\\\]/g, '\\\\$&').replace(/\\*/g, '.*').replace(/\\?/g, '.') + '$', 'i');",
    "const web = (p) => { if (p === '<all_urls>') return ['http:','https:','file:','ftp:'].includes(u.protocol); const x = p.match(/^(\\*|https?|file|ftp):\\/\\/([^/]*)(\\/.*)$/i); if (!x) return false; const scheme = x[1] === '*' ? ['http:','https:'].includes(u.protocol) : x[1].toLowerCase() + ':' === u.protocol; const host = x[2] === '*' || x[2] === u.hostname || (x[2].startsWith('*.') && (u.hostname === x[2].slice(2) || u.hostname.endsWith('.' + x[2].slice(2)))); return scheme && host && glob(x[3]).test(u.pathname + u.search + u.hash); };",
    "const inc = (p) => { if (p.startsWith('/') && p.endsWith('/') && p.length > 2) { try { return new RegExp(p.slice(1,-1)).test(u.href); } catch { return false; } } return glob(p).test(u.href); };",
    "if (!(m.match.some(web) || m.include.some(inc)) || m.excludeMatch.some(web) || m.exclude.some(inc)) return;",
    bootstrap,
    ...requiredSources,
    source,
    "})();"
  ];
  return lines.join("\n");
}

export function wrapDocumentBody(code: string): string {
  return [
    "(() => {",
    "let observer;",
    "let executed = false;",
    "const execute = () => {",
    "if (executed || !document.body) return false;",
    "executed = true;",
    "observer?.disconnect();",
    "observer = undefined;",
    code,
    "return true;",
    "};",
    "if (execute()) return;",
    "observer = new MutationObserver(() => { execute(); });",
    "observer.observe(document, { childList: true, subtree: true });",
    "if (document.body) execute();",
    "})();"
  ].join("\n");
}

function candidateGlobs(metadata: UserScriptMetadata): string[] {
  const patterns = [...metadata.match, ...metadata.include];
  if (patterns.some((pattern) => pattern.startsWith("/") && pattern.endsWith("/"))) return ["*"];
  return patterns.map((pattern) => pattern === "<all_urls>" ? "*" : pattern);
}


interface LoadedDependencies {
  requires: string[];
  resources: Record<string, { text: string; url: string }>;
}
const MAX_DEPENDENCY_BYTES = 2 * 1024 * 1024;
const MAX_DEPENDENCY_TOTAL = 8 * 1024 * 1024;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
function arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer;
}
function parseDependencyAddress(raw: string): { url: URL; algorithm?: AlgorithmIdentifier; expected?: string } {
  const url = new URL(raw);
  const fragment = url.hash.slice(1);
  url.hash = "";
  if (!fragment) return { url };
  const match = fragment.match(/^sha(256|384|512)=([A-Fa-f0-9]+|[A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw new Error("Unsupported dependency integrity fragment.");
  return { url, algorithm: "SHA-" + match[1]!, expected: match[2]! };
}
async function readDependency(raw: string): Promise<{ bytes: Uint8Array; contentType: string }> {
  const parsed = parseDependencyAddress(raw);
  if (parsed.url.protocol !== "https:" || parsed.url.username || parsed.url.password) {
    throw new Error("Remote @require and @resource URLs must use HTTPS without embedded credentials.");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(parsed.url.href, {
      credentials: "omit", redirect: "error", cache: "no-store",
      referrerPolicy: "no-referrer", signal: controller.signal
    });
    if (!response.ok) throw new Error("Dependency request failed with HTTP " + response.status + ".");
    const declared = Number(response.headers.get("content-length") || 0);
    if (declared > MAX_DEPENDENCY_BYTES) throw new Error("A dependency exceeds the 2 MB size limit.");
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_DEPENDENCY_BYTES) {
          await reader.cancel();
          throw new Error("A dependency exceeds the 2 MB size limit.");
        }
        chunks.push(value);
      }
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    if (parsed.algorithm && parsed.expected) {
      const digest = new Uint8Array(await crypto.subtle.digest(parsed.algorithm, arrayBufferOf(bytes)));
      const hex = [...digest].map((value) => value.toString(16).padStart(2, "0")).join("");
      const base64 = bytesToBase64(digest);
      if (parsed.expected.toLowerCase() !== hex && parsed.expected !== base64) {
        throw new Error("Dependency integrity verification failed.");
      }
    }
    const rawType = response.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream";
    const contentType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(rawType) ? rawType : "application/octet-stream";
    return { bytes, contentType };
  } catch (error) {
    if (controller.signal.aborted) throw new Error("Dependency request timed out.");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
async function loadDependencies(metadata: UserScriptMetadata): Promise<LoadedDependencies> {
  if (metadata.requires.length > 20 || Object.keys(metadata.resources).length > 50) {
    throw new Error("This script declares too many remote dependencies.");
  }
  const requires: string[] = [];
  const resources: Record<string, { text: string; url: string }> = {};
  let total = 0;
  for (const address of metadata.requires) {
    const asset = await readDependency(address);
    total += asset.bytes.byteLength;
    if (total > MAX_DEPENDENCY_TOTAL) throw new Error("Combined dependencies exceed the 8 MB safety limit.");
    requires.push(new TextDecoder().decode(asset.bytes));
  }
  for (const [name, address] of Object.entries(metadata.resources)) {
    const asset = await readDependency(address);
    total += asset.bytes.byteLength;
    if (total > MAX_DEPENDENCY_TOTAL) throw new Error("Combined dependencies exceed the 8 MB safety limit.");
    resources[name] = {
      text: new TextDecoder().decode(asset.bytes),
      url: "data:" + asset.contentType + ";base64," + bytesToBase64(asset.bytes)
    };
  }
  return { requires, resources };
}

export async function createRegistration(script: UserScript, initialValues?: Record<string, unknown>): Promise<RegisteredUserScript> {
  const dependencies = await loadDependencies(script.metadata);
  const grants = script.metadata.grants.filter((grant) => grant !== "none");
  const bootstrap = grants.length
    ? apiBootstrap(script, initialValues ?? await getScriptValues(script.id), dependencies.resources)
    : "";
  let code = matchGuard(script.metadata, script.source, bootstrap, dependencies.requires);
  if (script.metadata.runAt === "document-body") code = wrapDocumentBody(code);
  const js = [{ code }];
  const hasMatchRules = script.metadata.match.length > 0;
  const matches = hasMatchRules ? script.metadata.match : ["<all_urls>"];
  // Firefox combines matches and includeGlobs as an intersection. When both
  // @match and @include exist, leave the browser-side glob unrestricted and
  // let the in-world guard apply the userscript-spec OR semantics.
  const includeGlobs = hasMatchRules
    ? (script.metadata.include.length ? ["*"] : undefined)
    : candidateGlobs(script.metadata);
  return {
    id: script.id, js, matches, ...(includeGlobs ? { includeGlobs } : {}),
    excludeMatches: script.metadata.excludeMatch.filter((pattern) => !pattern.startsWith("/") || !pattern.endsWith("/")),
    excludeGlobs: script.metadata.exclude.filter((pattern) => !pattern.startsWith("/") || !pattern.endsWith("/")),
    runAt: script.metadata.runAt === "document-start" || script.metadata.runAt === "document-body"
      ? "document_start"
      : script.metadata.runAt === "document-end" ? "document_end" : "document_idle",
    allFrames: !script.metadata.noframes, world: "USER_SCRIPT", worldId: worldIdFor(script.id)
  };
}

export function isGrantAllowed(script: UserScript, method: string): boolean {
  const legacy = LEGACY[method];
  const modern = MODERN[method];
  return Boolean(legacy && hasGrant(script.metadata, legacy, modern));
}

const BRIDGE_GRANT_METHODS: Record<string, string> = {
  pollNetworkEvents: "xmlHttpRequest",
  abortRequest: "xmlHttpRequest",
  abortDownload: "download"
};

/** Checks the declared GM grant for both public APIs and their internal bridge operations. */
export function isBridgeGrantAllowed(script: UserScript, method: string): boolean {
  return isGrantAllowed(script, BRIDGE_GRANT_METHODS[method] ?? method);
}
