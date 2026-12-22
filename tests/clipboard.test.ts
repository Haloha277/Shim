import { describe, expect, it, vi } from "vitest";
import { writeClipboard } from "../src/background/clipboard";

describe("GM_setClipboard bridge", () => {
  it("writes plain text only after clipboardWrite permission is granted", async () => {
    const contains = vi.fn().mockResolvedValue(true);
    const writeText = vi.fn().mockResolvedValue(undefined);
    await writeClipboard("Shim clipboard test", "text", { contains }, { writeText });
    expect(contains).toHaveBeenCalledWith({ permissions: ["clipboardWrite"] });
    expect(writeText).toHaveBeenCalledWith("Shim clipboard test");
  });

  it("rejects clipboard writes when permission is missing", async () => {
    const writeText = vi.fn();
    await expect(writeClipboard("blocked", "text", { contains: vi.fn().mockResolvedValue(false) }, { writeText }))
      .rejects.toThrow(/Clipboard access is not enabled/);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("rejects payloads larger than 1 MB", async () => {
    const contains = vi.fn().mockResolvedValue(true);
    await expect(writeClipboard("x".repeat(1_000_001), "text", { contains }, { writeText: vi.fn() }))
      .rejects.toThrow(/up to 1 MB/);
    expect(contains).not.toHaveBeenCalled();
  });

  it("rejects unsupported clipboard MIME types", async () => {
    await expect(writeClipboard("data", { mimetype: "image/png" }, { contains: vi.fn().mockResolvedValue(true) }, { writeText: vi.fn() }))
      .rejects.toThrow(/text\/plain and text\/html/);
  });

  it("reports unavailable clipboard implementations", async () => {
    await expect(writeClipboard("data", "text", { contains: vi.fn().mockResolvedValue(true) }, undefined))
      .rejects.toThrow(/clipboard API is unavailable/);
  });
});
