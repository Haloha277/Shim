import { describe, expect, it } from "vitest";
import { hostPatternsForMetadata, isConnectAllowed } from "../src/shared/permissions";
import { parseMetadata } from "../src/shared/metadata";

describe("@connect policy", () => {
  const metadata = parseMetadata("// ==UserScript==\n// @name Network\n// @match https://example.com/*\n// @grant GM_xmlhttpRequest\n// @connect example.org\n// @connect *.mozilla.org\n// ==/UserScript==");
  it("allows exact hosts and declared subdomains", () => {
    expect(isConnectAllowed(metadata, "https://example.org/api")).toBe(true);
    expect(isConnectAllowed(metadata, "https://developer.mozilla.org/")).toBe(true);
    expect(isConnectAllowed(metadata, "https://mozilla.org/")).toBe(true);
  });
  it("requests explicit host patterns for @connect domains", () => {
    expect(hostPatternsForMetadata(metadata)).toContain("*://example.org/*");
    expect(hostPatternsForMetadata(metadata)).toContain("*://*.mozilla.org/*");
  });
  it("denies undeclared hosts and unsafe schemes", () => {
    expect(isConnectAllowed(metadata, "https://evil.example/")).toBe(false);
    expect(isConnectAllowed(metadata, "file:///etc/passwd")).toBe(false);
  });
});