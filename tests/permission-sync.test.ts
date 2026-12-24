import { describe, expect, it, vi } from "vitest";
import { attachPermissionSyncListeners, type PermissionChangeDetails, type PermissionEvents } from "../src/background/permission-sync";

function createHarness() {
  let added: ((details: PermissionChangeDetails) => void) | undefined;
  let removed: ((details: PermissionChangeDetails) => void) | undefined;
  const events: PermissionEvents = {
    onAdded: {
      addListener: (listener) => { added = listener; },
      removeListener: (listener) => { if (added === listener) added = undefined; }
    },
    onRemoved: {
      addListener: (listener) => { removed = listener; },
      removeListener: (listener) => { if (removed === listener) removed = undefined; }
    }
  };
  const order: string[] = [];
  const callbacks = {
    initialize: vi.fn(),
    scheduleSync: vi.fn(() => { order.push("scheduleSync"); }),
    invalidateLifecycle: vi.fn(() => { order.push("invalidateLifecycle"); })
  };
  const detach = attachPermissionSyncListeners(events, callbacks);
  return {
    callbacks, detach, order,
    add: (details: PermissionChangeDetails) => added?.(details),
    remove: (details: PermissionChangeDetails) => removed?.(details)
  };
}

describe("permission lifecycle synchronization", () => {
  it("schedules a sync when a previously missing host origin is granted", () => {
    const h = createHarness();
    h.add({ origins: ["https://example.com/*"] });
    expect(h.callbacks.scheduleSync).toHaveBeenCalledOnce();
    expect(h.callbacks.initialize).not.toHaveBeenCalled();
  });

  it("initializes when userScripts permission is granted", () => {
    const h = createHarness();
    h.add({ permissions: ["userScripts"] });
    expect(h.callbacks.initialize).toHaveBeenCalledOnce();
    expect(h.callbacks.scheduleSync).not.toHaveBeenCalled();
  });

  it("does nothing for incomplete or unrelated added-permission events", () => {
    const h = createHarness();
    h.add({});
    h.add({ permissions: ["downloads"] });
    h.add({ origins: [] });
    expect(h.callbacks.initialize).not.toHaveBeenCalled();
    expect(h.callbacks.scheduleSync).not.toHaveBeenCalled();
  });

  it("invalidates SPA lifecycle registrations before syncing after userScripts revocation", () => {
    const h = createHarness();
    h.remove({ permissions: ["userScripts"] });
    expect(h.callbacks.invalidateLifecycle).toHaveBeenCalledOnce();
    expect(h.callbacks.scheduleSync).toHaveBeenCalledOnce();
    expect(h.order).toEqual(["invalidateLifecycle", "scheduleSync"]);
  });

  it("resynchronizes when a granted host origin is revoked", () => {
    const h = createHarness();
    h.remove({ origins: ["https://example.com/*"] });
    expect(h.callbacks.invalidateLifecycle).toHaveBeenCalledOnce();
    expect(h.callbacks.scheduleSync).toHaveBeenCalledOnce();
  });

  it("does not tear down userscripts when an unrelated permission is revoked", () => {
    const h = createHarness();
    h.remove({ permissions: ["downloads"] });
    expect(h.callbacks.invalidateLifecycle).not.toHaveBeenCalled();
    expect(h.callbacks.scheduleSync).not.toHaveBeenCalled();
  });

  it("detaches listeners without leaving stale callbacks active", () => {
    const h = createHarness();
    h.detach();
    h.add({ origins: ["https://example.com/*"] });
    h.remove({});
    expect(h.callbacks.scheduleSync).not.toHaveBeenCalled();
    expect(h.callbacks.invalidateLifecycle).not.toHaveBeenCalled();
  });
});
