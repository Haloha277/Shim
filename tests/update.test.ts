import { describe, expect, it } from "vitest";
import { compareVersions, inspectUpdate } from "../src/shared/update";
import { parseMetadata } from "../src/shared/metadata";
import type { UserScript } from "../src/shared/types";

function script(source: string): UserScript {
  return { id: "existing-1", source, metadata: parseMetadata(source), enabled: true, createdAt: 1, updatedAt: 1 };
}

describe("userscript update checks", () => {
  it("compares numeric segments and prereleases correctly", () => {
    expect(compareVersions("1.10.0", "1.9.9")).toBeGreaterThan(0);
    expect(compareVersions("2.0.0", "2.0.0-beta.2")).toBeGreaterThan(0);
    expect(compareVersions("1.2.3-beta.10", "1.2.3-beta.2")).toBeGreaterThan(0);
    expect(compareVersions("1.2.3", "1.2.3")).toBe(0);
  });

  it("accepts only a newer script with the same identity", () => {
    const old = script("// ==UserScript==\n// @name Sample\n// @namespace local.test\n// @version 1.0.0\n// @match https://example.com/*\n// ==/UserScript==\nconsole.log('old');");
    const next = inspectUpdate(old, "// ==UserScript==\n// @name Sample\n// @namespace local.test\n// @version 1.1.0\n// @match https://example.com/*\n// ==/UserScript==\nconsole.log('new');");
    expect(next.isNewer).toBe(true);
    expect(next.metadata.version).toBe("1.1.0");
    expect(() => inspectUpdate(old, "// ==UserScript==\n// @name Other\n// @namespace local.test\n// @version 2.0.0\n// @match https://example.com/*\n// ==/UserScript==\n")).toThrow(/identity/);
  });
});
