export interface ClipboardPermissionApi {
  contains(details: { permissions: string[] }): Promise<boolean>;
}

export type ClipboardWriter = Pick<Clipboard, "writeText"> & Partial<Pick<Clipboard, "write">>;

function clipboardMimeType(info: unknown): string {
  if (typeof info === "string") return info === "html" ? "text/html" : "text/plain";
  if (info && typeof info === "object") {
    const value = info as { mimetype?: unknown; type?: unknown };
    if (typeof value.mimetype === "string") return value.mimetype;
    if (value.type === "html") return "text/html";
  }
  return "text/plain";
}

export async function writeClipboard(
  data: string,
  info: unknown,
  permissions: ClipboardPermissionApi,
  clipboard: ClipboardWriter | undefined,
  ClipboardItemConstructor: typeof ClipboardItem | undefined = globalThis.ClipboardItem
): Promise<void> {
  if (typeof data !== "string" || data.length > 1_000_000) {
    throw new Error("GM_setClipboard requires text up to 1 MB.");
  }
  if (!(await permissions.contains({ permissions: ["clipboardWrite"] }))) {
    throw new Error("Clipboard access is not enabled. Open Shim settings and enable clipboard access.");
  }
  if (!clipboard) throw new Error("The Firefox clipboard API is unavailable in this context.");

  const mimeType = clipboardMimeType(info);
  if (mimeType === "text/plain") {
    await clipboard.writeText(data);
    return;
  }
  if (mimeType === "text/html") {
    if (!ClipboardItemConstructor || typeof clipboard.write !== "function") {
      throw new Error("Rich HTML clipboard writing is unavailable in this Firefox version.");
    }
    const plain = data.replace(/<[^>]*>/g, "");
    await clipboard.write([new ClipboardItemConstructor({
      "text/html": new Blob([data], { type: "text/html" }),
      "text/plain": new Blob([plain], { type: "text/plain" })
    })]);
    return;
  }
  throw new Error("GM_setClipboard supports text/plain and text/html only.");
}
