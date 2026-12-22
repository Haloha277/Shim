import { describe, expect, it } from "vitest";
import { decryptBackup, encryptBackup } from "../src/shared/backup";
import { parseMetadata } from "../src/shared/metadata";
import type { UserScript } from "../src/shared/types";

const sample: UserScript = {
  id: "script-123",
  source: "// ==UserScript==\n// @name Backup test\n// @match https://example.com/*\n// @grant none\n// ==/UserScript==\nconsole.log('backup');",
  metadata: parseMetadata("// ==UserScript==\n// @name Backup test\n// @match https://example.com/*\n// @grant none\n// ==/UserScript==\nconsole.log('backup');"),
  enabled: true,
  createdAt: 100,
  updatedAt: 200
};

describe("encrypted backup", () => {
  it("round-trips scripts and GM values and restores scripts disabled", async () => {
    const encoded = await encryptBackup([sample], { "script-123": { theme: "dark", count: 3 } }, "a-long-test-password");
    const restored = await decryptBackup(encoded, "a-long-test-password");
    expect(restored.scripts).toHaveLength(1);
    expect(restored.scripts[0]?.source).toBe(sample.source);
    expect(restored.scripts[0]?.enabled).toBe(false);
    expect(restored.values["script-123"]).toEqual({ theme: "dark", count: 3 });
  });

  it("rejects an incorrect password and tampered ciphertext", async () => {
    const encoded = await encryptBackup([sample], {}, "another-long-password");
    await expect(decryptBackup(encoded, "incorrect-long-password")).rejects.toThrow(/Could not decrypt/);
    const tampered = JSON.parse(encoded) as { ciphertext: string };
    tampered.ciphertext = tampered.ciphertext.slice(0, -4) + "AAAA";
    await expect(decryptBackup(JSON.stringify(tampered), "another-long-password")).rejects.toThrow();
  });

  it("rejects weak passwords and unsupported envelopes", async () => {
    await expect(encryptBackup([sample], {}, "short")).rejects.toThrow(/12 and 256/);
    await expect(decryptBackup(JSON.stringify({ format: "other", version: 1 }), "a-long-test-password")).rejects.toThrow(/Unsupported/);
  });
});
