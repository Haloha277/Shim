import { describe, expect, it, vi } from "vitest";
import { parseMetadata } from "../src/shared/metadata";
import { createRegistration, isBridgeGrantAllowed, isUserScriptSenderAllowed, worldIdFor, wrapDocumentBody } from "../src/background/user-script-engine";
import type { UserScript } from "../src/shared/types";
import { attachSpaLifecycleListeners, wrapSpaExecutionForRunAt, type NavigationDetails } from "../src/background/lifecycle";

function makeScript(source: string): UserScript {
  return { id: "test-script-1", source, metadata: parseMetadata(source), enabled: true, createdAt: 1, updatedAt: 1 };
}
describe("userscript world identifiers", () => {
  it("keeps distinct script IDs in distinct isolated worlds", () => {
    expect(worldIdFor("script/a")).not.toBe(worldIdFor("script?a"));
    expect(worldIdFor("script-a")).not.toBe(worldIdFor("script_a"));
    expect(worldIdFor("脚本-1")).toBe(worldIdFor("脚本-1"));
  });
});


describe("userscript bridge internal grant authorization", () => {
  it("allows XHR polling and abort only when GM_xmlhttpRequest is granted", () => {
    const granted = makeScript("// ==UserScript==\\n// @name XHR\\n// @match https://example.com/*\\n// @grant GM_xmlhttpRequest\\n// ==/UserScript==\\n");
    const denied = makeScript("// ==UserScript==\\n// @name No XHR\\n// @match https://example.com/*\\n// @grant GM_getValue\\n// ==/UserScript==\\n");

    expect(isBridgeGrantAllowed(granted, "pollNetworkEvents")).toBe(true);
    expect(isBridgeGrantAllowed(granted, "abortRequest")).toBe(true);
    expect(isBridgeGrantAllowed(denied, "pollNetworkEvents")).toBe(false);
    expect(isBridgeGrantAllowed(denied, "abortRequest")).toBe(false);
  });

  it("allows download abort only when GM_download is granted", () => {
    const granted = makeScript("// ==UserScript==\\n// @name Download\\n// @match https://example.com/*\\n// @grant GM_download\\n// ==/UserScript==\\n");
    const denied = makeScript("// ==UserScript==\\n// @name No download\\n// @match https://example.com/*\\n// @grant GM_getValue\\n// ==/UserScript==\\n");

    expect(isBridgeGrantAllowed(granted, "abortDownload")).toBe(true);
    expect(isBridgeGrantAllowed(denied, "abortDownload")).toBe(false);
  });
});

describe("userscript bridge sender authorization", () => {
  const script = makeScript("// ==UserScript==\n// @name Restricted\n// @match https://example.com/*\n// @grant GM_getValue\n// ==/UserScript==\nGM_getValue('x');");
  const sender = {
    userScriptWorldId: worldIdFor(script.id), tab: { id: 4 }, frameId: 0,
    documentId: "document-1", url: "https://example.com/page"
  };

  it("accepts only the matching enabled script world and matching page URL", () => {
    expect(isUserScriptSenderAllowed(script, sender)).toBe(true);
    expect(isUserScriptSenderAllowed(script, { ...sender, url: "https://evil.example/page" })).toBe(false);
    expect(isUserScriptSenderAllowed(script, { ...sender, userScriptWorldId: "shim-another-script" })).toBe(false);
    expect(isUserScriptSenderAllowed(script, { ...sender, tab: { id: -1 } })).toBe(false);
    expect(isUserScriptSenderAllowed(script, { ...sender, frameId: -1 })).toBe(false);
    expect(isUserScriptSenderAllowed(script, { ...sender, url: "javascript:alert(1)" })).toBe(false);
    expect(isUserScriptSenderAllowed(script, { ...sender, url: "" })).toBe(false);
  });

  it("enforces @noframes for bridge messages and ports", () => {
    const topOnly = makeScript("// ==UserScript==\n// @name Top only\n// @match https://example.com/*\n// @noframes\n// @grant GM_getValue\n// ==/UserScript==\nGM_getValue('x');");
    const frameSender = { ...sender, userScriptWorldId: worldIdFor(topOnly.id), frameId: 3 };
    expect(isUserScriptSenderAllowed(topOnly, frameSender)).toBe(false);
    expect(isUserScriptSenderAllowed(topOnly, { ...frameSender, frameId: 0 })).toBe(true);
  });

  it("rejects disabled scripts even if a stale world attempts to use the bridge", () => {
    expect(isUserScriptSenderAllowed({ ...script, enabled: false }, sender)).toBe(false);
  });
});

describe("Firefox userscript registration", () => {
  it("registers scripts in isolated USER_SCRIPT worlds and maps run-at", async () => {
    const item = makeScript("// ==UserScript==\n// @name Test\n// @match https://example.com/*\n// @run-at document-start\n// @grant none\n// ==/UserScript==\ndocument.documentElement.dataset.shim = 'ready';");
    const registration = await createRegistration(item, {});
    expect(registration.world).toBe("USER_SCRIPT");
    expect(registration.runAt).toBe("document_start");
    expect(registration.includeGlobs).toBeUndefined();
    expect(registration.matches).toEqual(["https://example.com/*"]);
    expect(registration.js[0]?.code).toContain("document.documentElement.dataset.shim");
    expect(() => new Function(registration.js[0]?.code ?? "")).not.toThrow();
  });
  it("keeps @match and @include as OR conditions without broadening host matches", async () => {
    const item = makeScript("// ==UserScript==\n// @name Mixed rules\n// @match https://example.com/*\n// @include https://other.example/*\n// @grant none\n// ==/UserScript==\nconsole.log('ok');");
    const registration = await createRegistration(item, {});
    expect(registration.matches).toEqual(["https://example.com/*"]);
    expect(registration.includeGlobs).toEqual(["*"]);
  });
  it("uses include globs only when @include is the sole positive rule", async () => {
    const item = makeScript("// ==UserScript==\n// @name Include only\n// @include https://example.com/*\n// @grant none\n// ==/UserScript==\nconsole.log('ok');");
    const registration = await createRegistration(item, {});
    expect(registration.matches).toEqual(["<all_urls>"]);
    expect(registration.includeGlobs).toEqual(["https://example.com/*"]);
  });
  it("uses an isolated world per script and exposes only requested GM APIs", async () => {
    const item = makeScript("// ==UserScript==\n// @name Storage\n// @match https://example.com/*\n// @grant GM_getValue\n// @grant GM_setValue\n// ==/UserScript==\nconsole.log(GM_getValue('key'));");
    const registration = await createRegistration(item, {});
    expect(registration.worldId).toBe(worldIdFor(item.id));
    expect(registration.js).toHaveLength(1);
    expect(registration.js[0]?.code).toContain("GM_getValue");
    expect(registration.js[0]?.code).toContain("GM_setValue");
    const code = registration.js[0]?.code ?? "";
    expect(code.indexOf("if (!(m.match")).toBeLessThan(code.indexOf("const __shimValues"));
    expect(() => new Function(registration.js[0]?.code ?? "")).not.toThrow();

  });
  it("exposes value change listeners only when explicitly granted", async () => {
    const item = makeScript("// ==UserScript==\n// @name Value listeners\n// @match https://example.com/*\n// @grant GM_addValueChangeListener\n// @grant GM_removeValueChangeListener\n// ==/UserScript==\nGM_addValueChangeListener('counter', () => {});");
    const registration = await createRegistration(item, {});
    const code = registration.js[0]?.code ?? "";
    expect(code).toContain("GM_addValueChangeListener");
    expect(code).toContain("GM_removeValueChangeListener");
    expect(code).toContain("register-value-context");
    expect(code).toContain("value-changed");
    expect(() => new Function(code)).not.toThrow();
  });
  it("does not expose value change listeners without grants", async () => {
    const item = makeScript("// ==UserScript==\n// @name No value listeners\n// @match https://example.com/*\n// @grant none\n// ==/UserScript==\nconsole.log('safe');");
    const registration = await createRegistration(item, {});
    expect(registration.js[0]?.code).not.toContain("GM_addValueChangeListener");
  });
  it("exposes GM_download only when explicitly granted", async () => {
    const item = makeScript("// ==UserScript==\n// @name Download API\n// @match https://example.com/*\n// @grant GM_download\n// ==/UserScript==\nGM_download('https://example.com/file.zip', 'file.zip');");
    const registration = await createRegistration(item, {});
    const code = registration.js[0]?.code ?? "";
    expect(code).toContain("GM_download");
    expect(code).toContain("__shimSend('download'");
    expect(code).toContain("shim-download-events");
    expect(code).toContain("download-complete");
    expect(() => new Function(code)).not.toThrow();
  });
  it("does not expose GM_download without a grant", async () => {
    const item = makeScript("// ==UserScript==\n// @name No download API\n// @match https://example.com/*\n// @grant none\n// ==/UserScript==\nconsole.log('safe');");
    const registration = await createRegistration(item, {});
    expect(registration.js[0]?.code).not.toContain("GM_download");
  });
  it("exposes the network request API only when explicitly granted", async () => {
    const item = makeScript("// ==UserScript==\n// @name Network\n// @match https://example.com/*\n// @grant GM_xmlhttpRequest\n// @connect api.example.org\n// ==/UserScript==\nGM_xmlhttpRequest({ url: 'https://api.example.org' });");
    const registration = await createRegistration(item, {});
    expect(registration.js[0]?.code).toContain("GM_xmlhttpRequest");
    expect(registration.js[0]?.code).toContain("abortRequest");
    expect(() => new Function(registration.js[0]?.code ?? "")).not.toThrow();
  });
  it("decodes binary GM_xmlhttpRequest responses in the userscript world", async () => {
    const item = makeScript("// ==UserScript==\n// @name Binary network\n// @match https://example.com/*\n// @grant GM_xmlhttpRequest\n// @connect api.example.org\n// ==/UserScript==\nGM_xmlhttpRequest({ url: 'https://api.example.org/file', responseType: 'arraybuffer' });");
    const registration = await createRegistration(item, {});
    const code = registration.js[0]?.code ?? "";
    expect(code).toContain("__shimDecodeBinary");
    expect(code).toContain("new Uint8Array(raw.length)");
    expect(code).toContain("new Blob([bytes]");
    expect(() => new Function(code)).not.toThrow();
  });
  it("wires intermediate ready-state and download-progress events through message polling", async () => {
    const item = makeScript("// ==UserScript==\n// @name Network progress\n// @match https://example.com/*\n// @grant GM_xmlhttpRequest\n// @connect api.example.org\n// ==/UserScript==\nGM_xmlhttpRequest({ url: 'https://api.example.org', onprogress() {}, onreadystatechange() {} });");
    const registration = await createRegistration(item, {});
    const code = registration.js[0]?.code ?? "";
    expect(code).not.toContain("shim-network-events");
    expect(code).toContain("pollNetworkEvents");
    expect(code).toContain("const pollOnce = () => __shimSend('pollNetworkEvents', [id])");
    expect(code).toContain("const __shimDispatchNetworkEvent = (id, message)");
    expect(code).toContain("Userscript request event polling failed");
    expect(code).toContain("callbacks.onprogress");
    expect(code).toContain("callbacks.onreadystatechange");
    expect(() => new Function(code)).not.toThrow();
  });
  it("rejects the modern GM.xmlHttpRequest promise on timeout and abort", async () => {
    const item = makeScript("// ==UserScript==\n// @name Modern request\n// @match https://example.com/*\n// @grant GM.xmlHttpRequest\n// ==/UserScript==\nGM.xmlHttpRequest({ url: 'https://example.com' });");
    const registration = await createRegistration(item, {});
    const code = registration.js[0]?.code ?? "";
    expect(code).toContain("ontimeout: reject");
    expect(code).toContain("onabort: reject");
    expect(() => new Function(code)).not.toThrow();
  });
  it("routes GM_xmlhttpRequest timeout, abort, and ready-state callbacks separately", async () => {
    const item = makeScript("// ==UserScript==\n// @name Request lifecycle\n// @match https://example.com/*\n// @grant GM_xmlhttpRequest\n// @connect api.example.org\n// ==/UserScript==\nGM_xmlhttpRequest({ url: 'https://api.example.org', ontimeout() {}, onabort() {}, onreadystatechange() {} });");
    const registration = await createRegistration(item, {});
    const code = registration.js[0]?.code ?? "";
    expect(code).toContain("call('timeout', event)");
    expect(code).toContain("call('abort', event)");
    expect(code).toContain("call('readystatechange', event)");
    expect(code).toContain("message.includes('timed out')");
    expect(code).toContain("message.includes('aborted')");
    expect(() => new Function(code)).not.toThrow();
  });
  it("dispatches loadstart and loadend for successful and failed network requests", async () => {
    const item = makeScript("// ==UserScript==\n// @name Request lifecycle events\n// @match https://example.com/*\n// @grant GM_xmlhttpRequest\n// ==/UserScript==\nGM_xmlhttpRequest({ url: 'https://example.com', onloadstart() {}, onloadend() {} });");
    const registration = await createRegistration(item, {});
    const code = registration.js[0]?.code ?? "";
    expect(code).toContain("call('onloadstart'");
    expect(code).toContain("call('onloadend'");
    expect(code).toContain("call('readystatechange', event)");
    expect(code).toContain("message[key]");
    expect(code).toContain("'responseHeaders'");
    expect(code).toContain("callback failed: onreadystatechange");
    expect(code).toContain("const state = __shimNetworkCallbacks.get(id)");
    expect(code).toContain("state.responseText += message.responseTextChunk");
    expect(code).toContain("event.responseText = state.responseText");
    expect(code).toContain("__shimNetworkCallbacks.set(id, { callbacks, responseText: '' })");
    expect(code).toContain("const __shimDispatchNetworkEvent = (id, message)");
    expect(code).toContain("const pollOnce = () => __shimSend('pollNetworkEvents', [id])");
    expect(code).toContain("await stopPolling()");
    expect(code).toContain("call('onloadend', { type: 'loadend', readyState: 4, ...event })");
    expect(code).toContain("call('timeout', event)");
    expect(code).toContain("call('abort', event)");
    expect(code).toContain("call('error', event)");
    expect(() => new Function(code)).not.toThrow();
  });
  it("allows an immediate abort after dispatching a request", async () => {
    const item = makeScript("// ==UserScript==\n// @name Early abort\n// @match https://example.com/*\n// @grant GM_xmlhttpRequest\n// ==/UserScript==\nGM_xmlhttpRequest({ url: 'https://example.com' });");
    const registration = await createRegistration(item, {});
    const code = registration.js[0]?.code ?? "";
    expect(code).toContain("let __shimAborted = false; let __shimDispatched = false");
    expect(code).toContain("__shimDispatched = true; poll();");
    expect(code).toContain("if (__shimDispatched) void __shimSend('abortRequest', [id])");
    expect(code).toContain("if (__shimSettled || __shimAborted) return");
    expect(() => new Function(code)).not.toThrow();
  });
  it("registers polling-based network events only for granted scripts", async () => {
    const granted = makeScript("// ==UserScript==\n// @name Network event polling\n// @match https://example.com/*\n// @grant GM_xmlhttpRequest\n// ==/UserScript==\nGM_xmlhttpRequest({ url: 'https://example.com' });");
    const registration = await createRegistration(granted, {});
    expect(registration.js[0]?.code).toContain("pollNetworkEvents");
    const denied = makeScript("// ==UserScript==\n// @name No network grant\n// @match https://example.com/*\n// @grant none\n// ==/UserScript==\nconsole.log('safe');");
    const deniedRegistration = await createRegistration(denied, {});
    expect(deniedRegistration.js[0]?.code).not.toContain("pollNetworkEvents");
  });
  it("exposes menu command APIs only when explicitly granted", async () => {
    const item = makeScript("// ==UserScript==\n// @name Menu commands\n// @match https://example.com/*\n// @grant GM_registerMenuCommand\n// @grant GM_unregisterMenuCommand\n// ==/UserScript==\nconst id = GM_registerMenuCommand('Hello', () => {}); GM_unregisterMenuCommand(id);");
    const registration = await createRegistration(item, {});
    const code = registration.js[0]?.code ?? "";
    expect(code).toContain("GM_registerMenuCommand"); expect(code).toContain("GM_unregisterMenuCommand");
    expect(code).toContain("__shimSend('registerMenuCommand'"); expect(code).toContain("__shimSend('unregisterMenuCommand'");
    expect(() => new Function(code)).not.toThrow();
  });
  it("supports modern GM menu command methods when granted", async () => {
    const item = makeScript("// ==UserScript==\n// @name Modern menu\n// @match https://example.com/*\n// @grant GM.registerMenuCommand\n// @grant GM.unregisterMenuCommand\n// ==/UserScript==\nGM.registerMenuCommand('Hello', () => {});");
    const registration = await createRegistration(item, {});
    expect(registration.js[0]?.code).toContain("__shimGM.registerMenuCommand");
    expect(registration.js[0]?.code).toContain("__shimGM.unregisterMenuCommand");
  });
  it("warns and keeps unsafeWindow unavailable when granted in Firefox USER_SCRIPT world", async () => {
    const granted = makeScript("// ==UserScript==\n// @name Unsafe window\n// @match https://example.com/*\n// @grant unsafeWindow\n// ==/UserScript==\nconsole.log(unsafeWindow.location.href);");
    const registration = await createRegistration(granted, {});
    const code = registration.js[0]?.code ?? "";
    expect(code).not.toContain("window.wrappedJSObject");
    expect(code).not.toContain("Object.defineProperty(globalThis, 'unsafeWindow'");
    expect(code).toContain("@grant unsafeWindow is not supported in Firefox MV3 USER_SCRIPT world");
    expect(() => new Function(code)).not.toThrow();
    const denied = makeScript("// ==UserScript==\n// @name No unsafe window\n// @match https://example.com/*\n// @grant none\n// ==/UserScript==\nconsole.log('safe');");
    const deniedRegistration = await createRegistration(denied, {});
    expect(deniedRegistration.js[0]?.code).not.toContain("Object.defineProperty(globalThis, 'unsafeWindow'");
  });
  it("exposes GM_addElement in legacy and modern forms only when granted", async () => {
    const item = makeScript("// ==UserScript==\n// @name Add element\n// @match https://example.com/*\n// @grant GM_addElement\n// @grant GM.addElement\n// ==/UserScript==\nGM_addElement('div', { id: 'shim-test' });");
    const registration = await createRegistration(item, {});
    const code = registration.js[0]?.code ?? "";
    expect(code).toContain("globalThis.GM_addElement");
    expect(code).toContain("__shimGM.addElement");
    expect(code).toContain("document.createElement(tagName)");
    expect(() => new Function(code)).not.toThrow();
  });
  it("exposes GM_setClipboard only when granted and routes clipboard writes through the bridge", async () => {
    const item = makeScript("// ==UserScript==\n// @name Clipboard\n// @match https://example.com/*\n// @grant GM_setClipboard\n// @grant GM.setClipboard\n// ==/UserScript==\nGM_setClipboard('copy me');");
    const registration = await createRegistration(item, {});
    const code = registration.js[0]?.code ?? "";
    expect(code).toContain("globalThis.GM_setClipboard");
    expect(code).toContain("__shimGM.setClipboard");
    expect(code).toContain("__shimSend('setClipboard'");
    expect(() => new Function(code)).not.toThrow();
  });
  it("does not expose network request APIs without a grant", async () => {
    const item = makeScript("// ==UserScript==\n// @name No network\n// @match https://example.com/*\n// @grant none\n// ==/UserScript==\nconsole.log('safe');");
    const registration = await createRegistration(item, {});
    expect(registration.js[0]?.code).not.toContain("GM_xmlhttpRequest");
    expect(registration.js[0]?.code).not.toContain("__shimDecodeBinary");
  });
  it("loads @require before the script and exposes @resource APIs only with grants", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const address = String(input);
      return new Response(address.endsWith("lib.js") ? "globalThis.__shimRequireLoaded = true;" : "<svg>asset</svg>", {
        status: 200,
        headers: { "content-type": address.endsWith("lib.js") ? "text/javascript" : "image/svg+xml" }
      });
    });
    try {
      const item = makeScript("// ==UserScript==\n// @name Dependencies\n// @match https://example.com/*\n// @require https://cdn.example.org/lib.js\n// @resource logo https://cdn.example.org/logo.svg\n// @grant GM_getResourceText\n// @grant GM_getResourceURL\n// ==/UserScript==\nconsole.log(GM_getResourceText('logo'));");
      const registration = await createRegistration(item, {});
      const code = registration.js[0]?.code ?? "";
      expect(code).toContain("globalThis.__shimRequireLoaded = true;");
      expect(code).toContain("GM_getResourceText");
      expect(code).toContain("data:image/svg+xml;base64,");
      expect(code.indexOf("if (!(m.match")).toBeLessThan(code.indexOf("globalThis.GM_getResourceText"));
      expect(() => new Function(code)).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("rejects insecure remote dependencies", async () => {
    const item = makeScript("// ==UserScript==\n// @name Insecure dependency\n// @match https://example.com/*\n// @require http://cdn.example.org/lib.js\n// @grant none\n// ==/UserScript==\nconsole.log('no');");
    await expect(createRegistration(item, {})).rejects.toThrow(/must use HTTPS/);
  });
  it("does not expose GM value APIs for grant none", async () => {
    const item = makeScript("// ==UserScript==\n// @name No grants\n// @match https://example.com/*\n// @grant none\n// ==/UserScript==\nconsole.log('safe');");
    const registration = await createRegistration(item, {});
    expect(registration.js).toHaveLength(1);
    expect(registration.js[0]?.code).not.toContain("GM_getValue");
  });
});
describe("document-body lifecycle scheduler", () => {
  it("runs immediately when body already exists", () => {
    const code = wrapDocumentBody("globalThis.__shimBodyRan = true;");
    expect(code).toContain("if (execute()) return;");
    expect(code).toContain("observer?.disconnect()");
    expect(code).toContain("let executed = false");
    expect(code).toContain("if (executed || !document.body) return false;");
    expect(code).toContain("observer = undefined");
    expect(code).toContain("observer.observe(document, { childList: true, subtree: true })");
    expect(() => new Function(code)).not.toThrow();
  });
  it("disconnects the observer before executing the userscript when body appears", () => {
    const code = wrapDocumentBody("globalThis.__shimBodyRan = true;");
    expect(code.indexOf("observer?.disconnect()")).toBeLessThan(code.indexOf("globalThis.__shimBodyRan = true"));
    expect(code).toContain("if (document.body) execute();");
  });
  it("registers document-body at document_start and keeps noframes top-frame-only", async () => {
    const item = makeScript("// ==UserScript==\n// @name Body\n// @match https://example.com/*\n// @run-at document-body\n// @noframes\n// @grant none\n// ==/UserScript==\ndocument.body.dataset.ready = 'yes';");
    const registration = await createRegistration(item, {});
    expect(registration.runAt).toBe("document_start");
    expect(registration.allFrames).toBe(false);
    expect(registration.js[0]?.code).toContain("observer?.disconnect()");
  });
});


describe("SPA run-at scheduling", () => {
  it("keeps document-start and document-body execution wrappers unchanged", () => {
    const code = "globalThis.__shimRun = true;";
    expect(wrapSpaExecutionForRunAt(code, "document_start")).toBe(code);
  });

  it("defers document-end SPA execution until DOMContentLoaded while parsing", () => {
    const code = wrapSpaExecutionForRunAt("globalThis.__shimRun = true;", "document_end");
    expect(code).toContain("document.readyState === 'loading'");
    expect(code).toContain("document.addEventListener('DOMContentLoaded', run, { once: true })");
    expect(code).toContain("else run()");
    expect(() => new Function(code)).not.toThrow();
  });

  it("defers document-idle SPA execution until complete and schedules an idle task", () => {
    const code = wrapSpaExecutionForRunAt("globalThis.__shimRun = true;", "document_idle");
    expect(code).toContain("document.readyState === 'complete'");
    expect(code).toContain("window.addEventListener('load', schedule, { once: true })");
    expect(code).toContain("requestIdleCallback(run, { timeout: 1000 })");
    expect(code).toContain("setTimeout(run, 0)");
    expect(() => new Function(code)).not.toThrow();
  });
});

describe("SPA lifecycle navigation", () => {
  const makeHarness = (scriptOverride?: UserScript) => {
    const listeners = <T,>() => {
      const callbacks = new Set<(details: T) => void>();
      return {
        addListener: (callback: (details: T) => void) => callbacks.add(callback),
        removeListener: (callback: (details: T) => void) => callbacks.delete(callback),
        emit: (details: T) => { for (const callback of callbacks) callback(details); },
        size: () => callbacks.size
      };
    };
    const navigation = {
      onHistoryStateUpdated: listeners<NavigationDetails>(),
      onReferenceFragmentUpdated: listeners<NavigationDetails>(),
      onCommitted: listeners<NavigationDetails>()
    };
    const removed = listeners<number>();
    const calls: unknown[] = [];
    const api = {
      execute: vi.fn(async (details: unknown) => { calls.push(details); return [{ frameId: 0 }]; })
    };
    const script = scriptOverride ?? makeScript("// ==UserScript==\n// @name SPA\n// @match https://example.com/*\n// @grant none\n// ==/UserScript==\nwindow.__shimSpaRuns = (window.__shimSpaRuns || 0) + 1;");
    const registration = { id: script.id, js: [{ code: "window.__shimSpaRuns = (window.__shimSpaRuns || 0) + 1;" }], matches: ["https://example.com/*"], runAt: "document_start" as const, allFrames: true, world: "USER_SCRIPT" as const, worldId: worldIdFor(script.id) };
    const dispose = attachSpaLifecycleListeners(
      navigation as never, { onRemoved: removed } as never,
      () => api as never, () => [{ script, registration }]
    );
    return { navigation, removed, api, calls, script, dispose };
  };

  it("injects a matching same-document history navigation into the exact document", async () => {
    const h = makeHarness();
    h.navigation.onHistoryStateUpdated.emit({ tabId: 7, frameId: 0, documentId: "doc-a", url: "https://example.com/route" });
    await vi.waitFor(() => expect(h.api.execute).toHaveBeenCalledTimes(1));
    const injection = h.api.execute.mock.calls[0]?.[0] as {
      target: { tabId: number; documentIds?: string[] };
      world: string;
      injectImmediately: boolean;
      js: Array<{ code: string }>;
    };
    expect(injection).toMatchObject({
      target: { tabId: 7, documentIds: ["doc-a"] },
      world: "USER_SCRIPT", injectImmediately: true
    });
    expect(injection.js[0]?.code).toContain('if (location.href === "https://example.com/route") {');
    expect(() => new Function(injection.js[0]?.code ?? "")).not.toThrow();
    h.dispose();
  });

  it("deduplicates duplicate route events and permits a later distinct route", async () => {
    const h = makeHarness();
    const event = { tabId: 7, frameId: 0, documentId: "doc-a", url: "https://example.com/a" };
    h.navigation.onHistoryStateUpdated.emit(event);
    h.navigation.onHistoryStateUpdated.emit(event);
    await vi.waitFor(() => expect(h.api.execute).toHaveBeenCalledTimes(1));
    h.navigation.onHistoryStateUpdated.emit({ ...event, url: "https://example.com/b" });
    await vi.waitFor(() => expect(h.api.execute).toHaveBeenCalledTimes(2));
    h.dispose();
  });

  it("targets a subframe and excludes it for @noframes", async () => {
    const iframeScript = makeScript("// ==UserScript==\n// @name Top only\n// @match https://example.com/*\n// @noframes\n// @grant none\n// ==/UserScript==\nvoid 0;");
    const h = makeHarness(iframeScript);
    h.navigation.onHistoryStateUpdated.emit({ tabId: 7, frameId: 2, documentId: "frame-doc", url: "https://example.com/inside" });
    await Promise.resolve();
    expect(h.api.execute).not.toHaveBeenCalled();
    h.navigation.onHistoryStateUpdated.emit({ tabId: 7, frameId: 0, documentId: "top-doc", url: "https://example.com/top" });
    await vi.waitFor(() => expect(h.api.execute).toHaveBeenCalledTimes(1));
    h.dispose();
  });

  it("clears route de-duplication on document commits and tab removal", async () => {
    const h = makeHarness();
    const event = { tabId: 9, frameId: 0, documentId: "doc", url: "https://example.com/a" };
    h.navigation.onHistoryStateUpdated.emit(event);
    await vi.waitFor(() => expect(h.api.execute).toHaveBeenCalledTimes(1));
    h.navigation.onCommitted.emit(event);
    h.navigation.onHistoryStateUpdated.emit(event);
    await vi.waitFor(() => expect(h.api.execute).toHaveBeenCalledTimes(2));
    h.removed.emit(9);
    h.dispose();
  });

  it("ignores inactive documents and non-web URLs", async () => {
    const h = makeHarness();
    h.navigation.onHistoryStateUpdated.emit({ tabId: 1, frameId: 0, url: "https://example.com/a", documentLifecycle: "prerender" });
    h.navigation.onHistoryStateUpdated.emit({ tabId: 1, frameId: 0, url: "about:blank" });
    await Promise.resolve();
    expect(h.api.execute).not.toHaveBeenCalled();
    h.dispose();
  });
});
