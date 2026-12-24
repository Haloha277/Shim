export interface PermissionChangeDetails {
  permissions?: string[];
  origins?: string[];
}

interface PermissionEvent {
  addListener(listener: (details: PermissionChangeDetails) => void): void;
  removeListener?(listener: (details: PermissionChangeDetails) => void): void;
}

export interface PermissionEvents {
  onAdded: PermissionEvent;
  onRemoved: PermissionEvent;
}

export function attachPermissionSyncListeners(
  events: PermissionEvents,
  callbacks: {
    initialize(): void | Promise<void>;
    scheduleSync(): void | Promise<void>;
    invalidateLifecycle(): void;
  }
): () => void {
  const onRemoved = (details: PermissionChangeDetails): void => {
    const executionPermissionRemoved = details.permissions?.includes("userScripts") ?? false;
    const hostPermissionRemoved = (details.origins?.length ?? 0) > 0;
    if (!executionPermissionRemoved && !hostPermissionRemoved) return;
    callbacks.invalidateLifecycle();
    void callbacks.scheduleSync();
  };
  const onAdded = (details: PermissionChangeDetails): void => {
    if (details.permissions?.includes("userScripts")) {
      void callbacks.initialize();
      return;
    }
    if ((details.origins?.length ?? 0) > 0) void callbacks.scheduleSync();
  };

  events.onRemoved.addListener(onRemoved);
  events.onAdded.addListener(onAdded);
  return () => {
    events.onRemoved.removeListener?.(onRemoved);
    events.onAdded.removeListener?.(onAdded);
  };
}
