import { parseMetadata } from "./metadata";
import type { UserScript, UserScriptMetadata } from "./types";

export interface UpdateCandidate {
  source: string;
  metadata: UserScriptMetadata;
  isNewer: boolean;
}

function parseVersion(value: string): { core: number[]; pre: string[] } {
  const normalized = value.trim().replace(/^v/i, "");
  const [corePart = "", prePart = ""] = normalized.split("-", 2);
  const core = corePart.split(".").map((part) => {
    const match = part.match(/^\d+/);
    return match ? Number(match[0]) : 0;
  });
  const pre = prePart ? prePart.split(".") : [];
  return { core, pre };
}

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  const length = Math.max(a.core.length, b.core.length);
  for (let i = 0; i < length; i++) {
    const av = a.core[i] ?? 0;
    const bv = b.core[i] ?? 0;
    if (av !== bv) return av > bv ? 1 : -1;
  }
  if (!a.pre.length && b.pre.length) return 1;
  if (a.pre.length && !b.pre.length) return -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const av = a.pre[i];
    const bv = b.pre[i];
    if (av === undefined) return -1;
    if (bv === undefined) return 1;
    if (av === bv) continue;
    const an = /^\d+$/.test(av);
    const bn = /^\d+$/.test(bv);
    if (an && bn) return Number(av) > Number(bv) ? 1 : -1;
    if (an !== bn) return an ? -1 : 1;
    return av.localeCompare(bv, undefined, { sensitivity: "base" });
  }
  return 0;
}

export function inspectUpdate(existing: UserScript, source: string): UpdateCandidate {
  if (!source.trim() || source.length > 2_000_000) throw new Error("Update source is empty or exceeds the 2 MB limit.");
  const metadata = parseMetadata(source);
  if (metadata.name !== existing.metadata.name ||
      (metadata.namespace || "") !== (existing.metadata.namespace || "")) {
    throw new Error("The downloaded script identity does not match the installed script.");
  }
  if (!metadata.version || !existing.metadata.version) {
    throw new Error("Both installed and downloaded scripts must declare @version.");
  }
  return { source, metadata, isNewer: compareVersions(metadata.version, existing.metadata.version) > 0 };
}
