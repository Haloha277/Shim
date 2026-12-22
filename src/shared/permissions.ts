import type { UserScriptMetadata, PermissionDecision } from "./types";

const PRIVILEGED = new Set(["GM_xmlhttpRequest", "GM_download", "GM_cookie", "GM_notification", "GM_openInTab", "GM_setClipboard"]);

export function evaluateGrant(metadata: UserScriptMetadata, grant: string): PermissionDecision {
  if (!grant || grant === "none") return { allowed: false, reason: "No capability requested." };
  if (!metadata.grants.includes(grant)) return { allowed: false, reason: "Grant is not declared in @grant metadata." };
  if (PRIVILEGED.has(grant)) return { allowed: true, reason: "The capability still requires its API-specific policy checks." };
  if (grant === "unsafeWindow") return { allowed: false, reason: "Page-world access is not supported." };
  if (grant.startsWith("GM_") || grant.startsWith("GM.")) return { allowed: true };
  return { allowed: false, reason: "Unknown capability; deny by default." };
}

export function isConnectAllowed(metadata: UserScriptMetadata, target: string): boolean {
  try {
    const hostname = new URL(target).hostname.toLowerCase();
    return metadata.connects.some((entry) => {
      const rule = entry.trim().toLowerCase();
      if (rule === "*") return true;
      if (rule.startsWith("*.")) {
        const domain = rule.slice(2);
        return hostname === domain || hostname.endsWith("." + domain);
      }
      return hostname === rule;
    });
  } catch {
    return false;
  }
}

/**
 * Return the minimum browser host permissions needed for a userscript.
 * @include rules may contain arbitrary URL globs/regular expressions, so they
 * cannot safely be reduced to a finite origin list.
 */
export function hostPatternsForMetadata(metadata: UserScriptMetadata): string[] {
  if (metadata.include.length > 0 || metadata.match.length === 0 || metadata.connects.includes("*")) {
    return ["<all_urls>"];
  }
  const patterns = [...metadata.match];
  const addHttpsOrigin = (address: string): void => {
    try {
      const url = new URL(address);
      if (url.protocol === "https:" && !url.username && !url.password) patterns.push(url.origin + "/*");
    } catch { /* Invalid dependency URLs are rejected by the execution engine. */ }
  };
  for (const address of metadata.requires) addHttpsOrigin(address);
  for (const address of Object.values(metadata.resources)) addHttpsOrigin(address);
  for (const entry of metadata.connects) {
    const host = entry.trim().toLowerCase();
    if (!host || host === "self") continue;
    patterns.push(`*://${host}/*`);
  }
  return [...new Set(patterns)];
}
