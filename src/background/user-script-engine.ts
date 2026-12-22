import type { UserScript, UserScriptMetadata } from "../shared/types";
import { getScriptValues } from "../shared/storage";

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
}
export interface UserScriptMessageSender { userScriptWorldId?: string; }

const LEGACY: Record<string, string> = {
  getValue: "GM_getValue", setValue: "GM_setValue", deleteValue: "GM_deleteValue",
  listValues: "GM_listValues", openInTab: "GM_openInTab", notification: "GM_notification", xmlHttpRequest: "GM_xmlhttpRequest"
};
const MODERN: Record<string, string> = {
  getValue: "GM.getValue", setValue: "GM.setValue", deleteValue: "GM.deleteValue",
  listValues: "GM.listValues", openInTab: "GM.openInTab", notification: "GM.notification", xmlHttpRequest: "GM.xmlHttpRequest"
};
export function worldIdFor(id: string): string {
  return "shim-" + id.replace(/[^a-zA-Z0-9-]/g, "-");
}
function hasGrant(metadata: UserScriptMetadata, legacy: string, modern?: string): boolean {
  return metadata.grants.includes(legacy) || Boolean(modern && metadata.grants.includes(modern));
}
function safeJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}

function apiBootstrap(script: UserScript, values: Record<string, unknown>): string {
  const info = {
    script: {
      name: script.metadata.name, namespace: script.metadata.namespace || "",
      version: script.metadata.version || "", description: script.metadata.description || "",
      author: script.metadata.author || "", matches: script.metadata.match,
      includes: script.metadata.include, excludes: script.metadata.exclude, grants: script.metadata.grants
    },
    scriptHandler: "Shim", version: "0.7.0"
  };
  const lines = [
    "(() => {",
    "const __shimValues = " + safeJson(values) + ";",
    "const __shimInfo = Object.freeze(" + safeJson(info) + ");",
    "const __shimHas = (key) => Object.prototype.hasOwnProperty.call(__shimValues, String(key));",
    "const __shimSend = (method, args) => browser.runtime.sendMessage({ __shim: true, method, args });",
    "const __shimGM = {};"
  ];
  if (hasGrant(script.metadata, "GM_info")) lines.push("Object.defineProperty(globalThis, 'GM_info', { value: __shimInfo });");
  if (hasGrant(script.metadata, "GM_addStyle", "GM.addStyle")) {
    lines.push("const __shimAddStyle = (css) => { const el = document.createElement('style'); el.textContent = String(css); (document.head || document.documentElement).appendChild(el); return el; };");
    lines.push("globalThis.GM_addStyle = __shimAddStyle; __shimGM.addStyle = __shimAddStyle;");
  }
  if (hasGrant(script.metadata, LEGACY.getValue!, MODERN.getValue)) {
    lines.push("globalThis.GM_getValue = (key, fallback) => __shimHas(key) ? __shimValues[String(key)] : fallback;");
    lines.push("__shimGM.getValue = (key, fallback) => Promise.resolve(globalThis.GM_getValue(key, fallback));");
  }
  if (hasGrant(script.metadata, LEGACY.setValue!, MODERN.setValue)) {
    lines.push("globalThis.GM_setValue = (key, value) => { __shimValues[String(key)] = value; void __shimSend('setValue', [String(key), value]); };");
    lines.push("__shimGM.setValue = (key, value) => { globalThis.GM_setValue(key, value); return Promise.resolve(); };");
  }
  if (hasGrant(script.metadata, LEGACY.deleteValue!, MODERN.deleteValue)) {
    lines.push("globalThis.GM_deleteValue = (key) => { delete __shimValues[String(key)]; void __shimSend('deleteValue', [String(key)]); };");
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
  if (hasGrant(script.metadata, LEGACY.notification!, MODERN.notification)) {
    lines.push("globalThis.GM_notification = (details, title) => __shimSend('notification', [details, title]);");
    lines.push("__shimGM.notification = globalThis.GM_notification;");
  }
  if (hasGrant(script.metadata, LEGACY.xmlHttpRequest!, MODERN.xmlHttpRequest)) {
    lines.push("const __shimRequest = (details) => { const id = 'req-' + Date.now() + '-' + Math.random().toString(36).slice(2); const clean = {}; for (const key of Object.keys(details || {})) { if (!key.startsWith('on') && typeof details[key] !== 'function') clean[key] = details[key]; } const promise = __shimSend('xmlHttpRequest', [id, clean]); promise.then((response) => { if (typeof details.onload === 'function') details.onload(response); }, (error) => { if (typeof details.onerror === 'function') details.onerror({ error: String(error) }); }); return { abort: () => { void __shimSend('abortRequest', [id]); } }; };");
    lines.push("globalThis.GM_xmlhttpRequest = __shimRequest;");
    lines.push("__shimGM.xmlHttpRequest = (details) => { let handle; const promise = new Promise((resolve, reject) => { handle = __shimRequest({ ...details, onload: resolve, onerror: reject }); }); promise.abort = () => { if (handle) handle.abort(); }; return promise; };");
  }
  lines.push("if (Object.keys(__shimGM).length) Object.defineProperty(globalThis, 'GM', { value: Object.freeze(__shimGM) });");
  lines.push("})();");
  return lines.join("\n");
}

function matchGuard(metadata: UserScriptMetadata, source: string, bootstrap = ""): string {
  const lines = [
    "(() => {",
    "const m = " + safeJson(metadata) + ";",
    "const u = new URL(location.href);",
    "const glob = (p) => new RegExp('^' + p.replace(/[.+^$\\u007b\\u007d()|[\\]\\\\]/g, '\\\\$&').replace(/\\*/g, '.*').replace(/\\?/g, '.') + '$', 'i');",
    "const web = (p) => { if (p === '<all_urls>') return ['http:','https:','file:','ftp:'].includes(u.protocol); const x = p.match(/^(\\*|https?|file|ftp):\\/\\/([^/]*)(\\/.*)$/i); if (!x) return false; const scheme = x[1] === '*' ? ['http:','https:'].includes(u.protocol) : x[1].toLowerCase() + ':' === u.protocol; const host = x[2] === '*' || x[2] === u.hostname || (x[2].startsWith('*.') && (u.hostname === x[2].slice(2) || u.hostname.endsWith('.' + x[2].slice(2)))); return scheme && host && glob(x[3]).test(u.pathname + u.search + u.hash); };",
    "const inc = (p) => { if (p.startsWith('/') && p.endsWith('/') && p.length > 2) { try { return new RegExp(p.slice(1,-1)).test(u.href); } catch { return false; } } return glob(p).test(u.href); };",
    "if (!(m.match.some(web) || m.include.some(inc)) || m.excludeMatch.some(web) || m.exclude.some(inc)) return;",
    bootstrap,
    source,
    "})();"
  ];
  return lines.join("\n");
}

function candidateGlobs(metadata: UserScriptMetadata): string[] {
  const patterns = [...metadata.match, ...metadata.include];
  if (patterns.some((pattern) => pattern.startsWith("/") && pattern.endsWith("/"))) return ["*"];
  return patterns.map((pattern) => pattern === "<all_urls>" ? "*" : pattern);
}

export async function createRegistration(script: UserScript, initialValues?: Record<string, unknown>): Promise<RegisteredUserScript> {
  const grants = script.metadata.grants.filter((grant) => grant !== "none");
  const bootstrap = grants.length ? apiBootstrap(script, initialValues ?? await getScriptValues(script.id)) : "";
  const js = [{ code: matchGuard(script.metadata, script.source, bootstrap) }];
  return {
    id: script.id, js, matches: ["<all_urls>"], includeGlobs: candidateGlobs(script.metadata),
    excludeMatches: script.metadata.excludeMatch.filter((pattern) => !pattern.startsWith("/") || !pattern.endsWith("/")),
    excludeGlobs: script.metadata.exclude.filter((pattern) => !pattern.startsWith("/") || !pattern.endsWith("/")),
    runAt: script.metadata.runAt === "document-start" ? "document_start" :
      script.metadata.runAt === "document-end" || script.metadata.runAt === "document-body" ? "document_end" : "document_idle",
    allFrames: !script.metadata.noframes, world: "USER_SCRIPT", worldId: worldIdFor(script.id)
  };
}

export function isGrantAllowed(script: UserScript, method: string): boolean {
  const legacy = LEGACY[method];
  const modern = MODERN[method];
  return Boolean(legacy && hasGrant(script.metadata, legacy, modern));
}