import { describe, expect, it } from "vitest";
import { parseMetadata } from "../src/shared/metadata";
import { createRegistration, worldIdFor } from "../src/background/user-script-engine";
import type { UserScript } from "../src/shared/types";

function makeScript(source: string): UserScript {
  return { id: "test-script-1", source, metadata: parseMetadata(source), enabled: true, createdAt: 1, updatedAt: 1 };
}
describe("Firefox userscript registration", () => {
  it("registers scripts in isolated USER_SCRIPT worlds and maps run-at", async () => {
    const item = makeScript("// ==UserScript==\n// @name Test\n// @match https://example.com/*\n// @run-at document-start\n// @grant none\n// ==/UserScript==\ndocument.documentElement.dataset.shim = 'ready';");
    const registration = await createRegistration(item, {});
    expect(registration.world).toBe("USER_SCRIPT");
    expect(registration.runAt).toBe("document_start");
    expect(registration.includeGlobs).toEqual(["https://example.com/*"]);
    expect(registration.js[0]?.code).toContain("document.documentElement.dataset.shim");
    expect(() => new Function(registration.js[0]?.code ?? "")).not.toThrow();
  });
  it("uses an isolated world per script and exposes only requested GM APIs", async () => {
    const item = makeScript("// ==UserScript==\n// @name Storage\n// @match https://example.com/*\n// @grant GM_getValue\n// @grant GM_setValue\n// ==/UserScript==\nconsole.log(GM_getValue('key'));");
    const registration = await createRegistration(item, {});
    expect(registration.worldId).toBe(worldIdFor(item.id));
    expect(registration.js).toHaveLength(1);
    expect(registration.js[0]?.code).toContain("GM_getValue");
    expect(registration.js[0]?.code).toContain("GM_setValue");
    const code = registration.js[0]?.code ?? "";\n    expect(code.indexOf("if (!(m.match")).toBeLessThan(code.indexOf("const __shimValues"));
    expect(() => new Function(registration.js[0]?.code ?? "")).not.toThrow();

  });
  it("exposes the network request API only when explicitly granted", async () => {
    const item = makeScript("// ==UserScript==\n// @name Network\n// @match https://example.com/*\n// @grant GM_xmlhttpRequest\n// @connect api.example.org\n// ==/UserScript==\nGM_xmlhttpRequest({ url: 'https://api.example.org' });");
    const registration = await createRegistration(item, {});
    expect(registration.js[0]?.code).toContain("GM_xmlhttpRequest");
    expect(registration.js[0]?.code).toContain("abortRequest");
    expect(() => new Function(registration.js[0]?.code ?? "")).not.toThrow();
  });
  it("does not expose GM value APIs for grant none", async () => {
    const item = makeScript("// ==UserScript==\n// @name No grants\n// @match https://example.com/*\n// @grant none\n// ==/UserScript==\nconsole.log('safe');");
    const registration = await createRegistration(item, {});
    expect(registration.js).toHaveLength(1);
    expect(registration.js[0]?.code).not.toContain("GM_getValue");
  });
});