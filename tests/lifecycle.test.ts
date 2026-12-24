import { describe, expect, it, vi } from "vitest";
import { attachSpaLifecycleListeners, wrapSpaExecutionForRunAt, type LifecycleNavigationEvents, type LifecycleRegistration, type LifecycleTabEvents, type NavigationDetails } from "../src/background/lifecycle";
import { parseMetadata } from "../src/shared/metadata";
import type { UserScript } from "../src/shared/types";
import type { UserScriptsAPI } from "../src/background/user-script-engine";

function harness() {
  let historyListener: ((details: NavigationDetails) => void) | undefined;
  let committedListener: ((details: NavigationDetails) => void) | undefined;
  let removedListener: ((tabId: number) => void) | undefined;
  const navigation: LifecycleNavigationEvents = {
    onHistoryStateUpdated: {
      addListener: (listener) => { historyListener = listener; },
      removeListener: (listener) => { if (historyListener === listener) historyListener = undefined; }
    },
    onReferenceFragmentUpdated: { addListener: vi.fn(), removeListener: vi.fn() },
    onCommitted: {
      addListener: (listener) => { committedListener = listener; },
      removeListener: (listener) => { if (committedListener === listener) committedListener = undefined; }
    }
  };
  const tabs: LifecycleTabEvents = {
    onRemoved: {
      addListener: (listener) => { removedListener = listener; },
      removeListener: (listener) => { if (removedListener === listener) removedListener = undefined; }
    }
  };
  const script: UserScript = {
    id: "lifecycle-test",
    source: "// ==UserScript==\n// @name Lifecycle test\n// @match https://example.com/*\n// ==/UserScript==\n",
    metadata: parseMetadata("// ==UserScript==\n// @name Lifecycle test\n// @match https://example.com/*\n// ==/UserScript==\n"),
    enabled: true,
    createdAt: 1,
    updatedAt: 1
  };
  const registration = {
    id: script.id,
    js: [{ code: "globalThis.lifecycleRuns = (globalThis.lifecycleRuns || 0) + 1;" }],
    matches: ["https://example.com/*"],
    runAt: "document_start",
    allFrames: true,
    world: "USER_SCRIPT",
    worldId: "shim-lifecycle-test"
  } as LifecycleRegistration["registration"];
  const execute = vi.fn(async () => [{ frameId: 0 }]);
  const api = { execute } as unknown as UserScriptsAPI;
  const detach = attachSpaLifecycleListeners(navigation, tabs, () => api, () => [{ script, registration }]);
  const navigate = (url = "https://example.com/page") => historyListener?.({
    tabId: 7, frameId: 0, url, documentId: undefined
  });
  const commit = (url = "https://example.com/page") => committedListener?.({
    tabId: 7, frameId: 0, url
  });
  const removeTab = () => removedListener?.(7);
  return { execute, navigate, commit, removeTab, detach };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe("SPA lifecycle injection epochs", () => {
  it("deduplicates repeated navigation events for the same URL", async () => {
    const h = harness();
    h.navigate();
    h.navigate();
    await Promise.resolve();
    expect(h.execute).toHaveBeenCalledTimes(1);
    h.detach();
  });

  it("allows the same URL to be reinjected after a new document commits, even while the old injection is pending", async () => {
    const first = deferred<Array<{ frameId: number; error?: string }>>();
    const second = deferred<Array<{ frameId: number; error?: string }>>();
    const h = harness();
    h.execute.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    h.navigate();
    h.commit();
    h.navigate();
    await Promise.resolve();
    expect(h.execute).toHaveBeenCalledTimes(2);
    first.resolve([{ frameId: 0, error: "old document was replaced" }]);
    await Promise.resolve();
    h.navigate();
    await Promise.resolve();
    expect(h.execute).toHaveBeenCalledTimes(2);
    second.resolve([{ frameId: 0 }]);
    h.detach();
  });

  it("ignores navigation events after disposal", async () => {
    const h = harness();
    h.detach();
    h.navigate();
    await Promise.resolve();
    expect(h.execute).not.toHaveBeenCalled();
  });

  it("clears the tab's deduplication state when the tab is removed", async () => {
    const h = harness();
    h.navigate();
    await Promise.resolve();
    h.removeTab();
    h.navigate();
    await Promise.resolve();
    expect(h.execute).toHaveBeenCalledTimes(2);
    h.detach();
  });
});

describe("deferred SPA run-at guards", () => {
  it("rechecks the expected URL when document_end execution is deferred", () => {
    const code = wrapSpaExecutionForRunAt("globalThis.ran = true;", "document_end", "https://example.com/page");
    expect(code).toContain('if (location.href !== "https://example.com/page") return;');
  });

  it("rechecks the expected URL when document_idle execution is deferred", () => {
    const code = wrapSpaExecutionForRunAt("globalThis.ran = true;", "document_idle", "https://example.com/page");
    expect(code).toContain('if (location.href !== "https://example.com/page") return;');
  });
});
