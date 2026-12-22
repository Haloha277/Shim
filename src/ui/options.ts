import { parseMetadata } from "../shared/metadata";
import { hostPatternsForMetadata } from "../shared/permissions";
import { decryptBackup, encryptBackup } from "../shared/backup";
import { inspectUpdate } from "../shared/update";
import { deleteScript, getAllScriptValues, listScripts, replaceAllScripts, saveScript } from "../shared/storage";
import type { UserScript } from "../shared/types";

type ShimPermissions = {
  contains(details: { permissions?: string[]; origins?: string[] }): Promise<boolean>;
  request(details: { permissions?: string[]; origins?: string[] }): Promise<boolean>;
  onAdded: { addListener(listener: (details: { permissions: string[] }) => void): void };
  onRemoved: { addListener(listener: (details: { permissions: string[] }) => void): void };
};
const permissionsApi = browser.permissions as unknown as ShimPermissions;
const $ = <T extends HTMLElement>(selector: string): T => {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error("Missing UI element: " + selector);
  return element;
};

const listRoot = $<HTMLElement>("#script-list");
const editorDialog = $<HTMLDialogElement>("#editor-dialog");
const urlDialog = $<HTMLDialogElement>("#url-dialog");
const sourceInput = $<HTMLTextAreaElement>("#script-source");
const notice = $<HTMLElement>("#notice");
const searchInput = $<HTMLInputElement>("#search");
const permissionButton = $<HTMLButtonElement>("#execution-permission");
const downloadPermissionButton = $<HTMLButtonElement>("#download-permission");
const clipboardPermissionButton = $<HTMLButtonElement>("#clipboard-permission");
let editingId: string | null = null;
let currentScripts: UserScript[] = [];

function notify(message: string, kind: "success" | "error" = "success"): void {
  notice.textContent = message;
  notice.className = "notice " + kind;
  notice.hidden = false;
}
async function refreshExecutionPermission(): Promise<void> {
  const granted = await permissionsApi.contains({ permissions: ["userScripts"] });
  permissionButton.disabled = granted;
  permissionButton.textContent = granted ? "✓ Execution access enabled" : "Enable script execution";
}
function validateSource(source: string): ReturnType<typeof parseMetadata> {
  if (!source.trim()) throw new Error("Script source cannot be empty.");
  if (source.length > 2_000_000) throw new Error("Script is larger than the 2 MB safety limit.");
  const metadata = parseMetadata(source);
  if (!metadata.match.length && !metadata.include.length) throw new Error("Add at least one @match or @include rule before saving.");
  return metadata;
}
async function refresh(): Promise<void> {
  currentScripts = await listScripts();
  const enabled = currentScripts.filter((script) => script.enabled).length;
  $("#total-count").textContent = String(currentScripts.length);
  $("#enabled-count").textContent = String(enabled);
  $("#disabled-count").textContent = String(currentScripts.length - enabled);
  renderList();
}
function renderList(): void {
  const query = searchInput.value.trim().toLocaleLowerCase();
  const filtered = currentScripts.filter((script) =>
    [script.metadata.name, script.metadata.description || "", script.metadata.author || ""].join(" ").toLocaleLowerCase().includes(query)
  );
  if (!filtered.length) {
    const empty = document.createElement("section");
    empty.className = "empty";
    const icon = document.createElement("div"); icon.className = "empty-icon"; icon.textContent = query ? "⌕" : "⌘";
    const title = document.createElement("h2"); title.textContent = query ? "No matching scripts" : "Your library is empty";
    const detail = document.createElement("p");
    detail.textContent = query ? "Try another search term." : "Create a script, install one from a URL, or import a local .user.js file.";
    empty.append(icon, title, detail); listRoot.replaceChildren(empty); return;
  }
  const fragment = document.createDocumentFragment();
  for (const script of filtered) {
    const card = document.createElement("article"); card.className = "script-card";
    const main = document.createElement("div"); main.className = "script-main";
    const titleRow = document.createElement("div"); titleRow.className = "script-title-row";
    const title = document.createElement("h2"); title.textContent = script.metadata.name;
    const status = document.createElement("span"); status.className = script.enabled ? "pill enabled" : "pill disabled"; status.textContent = script.enabled ? "Enabled" : "Disabled";
    titleRow.append(title, status);
    const description = document.createElement("p"); description.className = "script-description"; description.textContent = script.metadata.description || "No description provided.";
    const details = document.createElement("div"); details.className = "script-meta";
    details.textContent = [
      script.metadata.version ? "v" + script.metadata.version : "No version",
      (script.metadata.match.length + script.metadata.include.length) + " URL rules",
      script.metadata.grants.length + " grants",
      script.metadata.author || "Unknown author"
    ].join(" · ");
    main.append(titleRow, description, details);
    const actions = document.createElement("div"); actions.className = "script-actions";
    const toggle = document.createElement("button"); toggle.type = "button"; toggle.className = "button secondary compact";
    toggle.textContent = script.enabled ? "Disable" : "Enable"; toggle.addEventListener("click", () => void toggleScript(script));
    const edit = document.createElement("button"); edit.type = "button"; edit.className = "button secondary compact";
    edit.textContent = "Edit"; edit.addEventListener("click", () => openEditor(script));
    const exportButton = document.createElement("button"); exportButton.type = "button"; exportButton.className = "button secondary compact";
    exportButton.textContent = "Export"; exportButton.addEventListener("click", () => downloadText(safeFilename(script.metadata.name) + ".user.js", script.source));
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "button danger compact";
    remove.textContent = "Delete"; remove.addEventListener("click", () => void removeScript(script));
    actions.append(toggle, edit, exportButton, remove); card.append(main, actions); fragment.append(card);
  }
  listRoot.replaceChildren(fragment);
}
function safeFilename(name: string): string {
  return name.replace(/[^a-z0-9-_]+/gi, "-").replace(/^-|-$/g, "").slice(0, 64) || "userscript";
}
function downloadText(filename: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: "text/javascript;charset=utf-8" }));
  const anchor = document.createElement("a"); anchor.href = url; anchor.download = filename; document.body.append(anchor); anchor.click(); anchor.remove(); window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function openEditor(script?: UserScript): void {
  editingId = script?.id ?? null;
  $("#editor-title").textContent = script ? "Edit: " + script.metadata.name : "New userscript";
  sourceInput.value = script?.source ?? [
    "// ==UserScript==", "// @name         New script", "// @namespace    local.shim", "// @version      1.0.0",
    "// @description  Describe what this script does", "// @match        https://example.com/*", "// @grant        none", "// ==/UserScript==",
    "", "(() => {", '  "use strict";', "  // Your code here", "})();", ""
  ].join("\n");
  $("#editor-validation").textContent = "Scripts are stored locally. Grant execution access to run them.";
  editorDialog.showModal();
}
async function persistSource(source: string, existing?: UserScript): Promise<void> {
  const metadata = validateSource(source); const now = Date.now();
  await saveScript({
    id: existing?.id ?? crypto.randomUUID(), source, metadata,
    enabled: existing?.enabled ?? false, createdAt: existing?.createdAt ?? now, updatedAt: now
  });
  await refresh();
}
async function toggleScript(script: UserScript): Promise<void> {
  const enabled = !script.enabled;
  if (enabled) {
    const origins = hostPatternsForMetadata(script.metadata);
    const alreadyGranted = await permissionsApi.contains({ permissions: ["userScripts"], origins });
    if (!alreadyGranted) {
      const granted = await permissionsApi.request({ permissions: ["userScripts"], origins });
      if (!granted) {
        notify("Execution or site access was not granted. The script remains disabled.", "error");
        return;
      }
      await refreshExecutionPermission();
    }
  }
  await saveScript({ ...script, enabled, updatedAt: Date.now() });
  await refresh();
  notify(script.metadata.name + " is now " + (enabled ? "enabled" : "disabled") + ".");
}
async function removeScript(script: UserScript): Promise<void> {
  if (!window.confirm("Delete “" + script.metadata.name + "”? This cannot be undone.")) return;
  await deleteScript(script.id); await refresh(); notify("Deleted " + script.metadata.name + ".");
}
async function importSource(source: string): Promise<void> {
  const metadata = validateSource(source);
  const duplicate = currentScripts.find((script) =>
    script.metadata.name === metadata.name && (script.metadata.namespace || "") === (metadata.namespace || "")
  );
  if (duplicate && !window.confirm("“" + metadata.name + "” is already installed. Replace it?")) return;
  await persistSource(source, duplicate);
  notify(duplicate ? "Updated " + metadata.name + "." : "Installed " + metadata.name + ".");
}


async function refreshClipboardPermission(): Promise<void> {
  const granted = await permissionsApi.contains({ permissions: ["clipboardWrite"] });
  clipboardPermissionButton.disabled = granted;
  clipboardPermissionButton.textContent = granted ? "✓ Clipboard access enabled" : "Enable clipboard access";
}
async function refreshDownloadPermission(): Promise<void> {
  const granted = await permissionsApi.contains({ permissions: ["downloads"] });
  downloadPermissionButton.disabled = granted;
  downloadPermissionButton.textContent = granted ? "✓ Downloads enabled" : "Enable downloads";
}
downloadPermissionButton.addEventListener("click", async () => {
  try {
    downloadPermissionButton.disabled = true;
    const granted = await permissionsApi.request({ permissions: ["downloads"] });
    await refreshDownloadPermission();
    notify(granted ? "Download permission enabled. GM_download is now available to scripts that declare @grant GM_download." : "Download permission was not granted.", granted ? "success" : "error");
  } catch (error) {
    notify(error instanceof Error ? error.message : "Could not request download permission.", "error");
    await refreshDownloadPermission();
  }
});

clipboardPermissionButton.addEventListener("click", async () => {
  try {
    clipboardPermissionButton.disabled = true;
    const granted = await permissionsApi.request({ permissions: ["clipboardWrite"] });
    await refreshClipboardPermission();
    notify(granted ? "Clipboard access enabled. GM_setClipboard is now available to scripts that declare @grant GM_setClipboard." : "Clipboard permission was not granted.", granted ? "success" : "error");
  } catch (error) {
    notify(error instanceof Error ? error.message : "Could not request clipboard permission.", "error");
    await refreshClipboardPermission();
  }
});

permissionButton.addEventListener("click", async () => {
  try {
    permissionButton.disabled = true;
    const granted = await permissionsApi.request({ permissions: ["userScripts"] });
    await refreshExecutionPermission();
    notify(granted ? "Execution permission enabled. Turn on scripts to run them." : "Permission was not granted.", granted ? "success" : "error");
  } catch (error) {
    notify(error instanceof Error ? error.message : "Could not request execution permission.", "error");
    await refreshExecutionPermission();
  }
});
$("#new-script").addEventListener("click", () => openEditor());
$("#install-url").addEventListener("click", () => urlDialog.showModal());
$("#import-file").addEventListener("click", () => $("#file-picker").click());
$("#file-picker").addEventListener("change", async (event) => {
  const input = event.currentTarget as HTMLInputElement; const file = input.files?.[0]; if (!file) return;
  try { await importSource(await file.text()); }
  catch (error) { notify(error instanceof Error ? error.message : "Could not import this file.", "error"); }
  input.value = "";
});
$("#editor-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const existing = editingId ? currentScripts.find((script) => script.id === editingId) : undefined;
    await persistSource(sourceInput.value, existing);
    notify(existing ? "Script changes saved." : "Script added to your library."); editorDialog.close();
  } catch (error) { $("#editor-validation").textContent = error instanceof Error ? error.message : "Could not save script."; }
});
$("#cancel-editor").addEventListener("click", () => editorDialog.close());
$("#close-editor").addEventListener("click", () => editorDialog.close());
$("#cancel-url").addEventListener("click", () => urlDialog.close());
$("#close-url").addEventListener("click", () => urlDialog.close());
$("#url-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const button = $<HTMLButtonElement>("#fetch-url"); const input = $<HTMLInputElement>("#script-url");
  try {
    const url = new URL(input.value);
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only HTTP and HTTPS URLs are supported.");
    button.disabled = true; button.textContent = "Fetching…";
    const response = await fetch(url.href, { credentials: "omit", redirect: "follow" });
    if (!response.ok) throw new Error("Download failed: HTTP " + response.status + ".");
    if (Number(response.headers.get("content-length") || 0) > 2_000_000) throw new Error("The remote script exceeds the 2 MB safety limit.");
    await importSource(await response.text()); urlDialog.close(); input.value = "";
  } catch (error) { notify(error instanceof Error ? error.message : "Could not fetch this URL.", "error"); }
  finally { button.disabled = false; button.textContent = "Fetch script"; }
});
$("#export-all").addEventListener("click", () => {
  const payload = JSON.stringify({ format: "shim-script-export", version: 1, exportedAt: new Date().toISOString(), scripts: currentScripts }, null, 2);
  downloadText("shim-scripts-backup.json", payload); notify("Exported " + currentScripts.length + " script(s).");
});

$("#encrypted-backup").addEventListener("click", async () => {
  const password = window.prompt("Set a backup password (at least 12 characters). Do not reuse an important account password.");
  if (password === null) return;
  const confirmation = window.prompt("Enter the backup password again to confirm.");
  if (confirmation === null) return;
  if (password !== confirmation) { notify("The passwords do not match.", "error"); return; }
  try {
    const values = await getAllScriptValues(currentScripts);
    const encrypted = await encryptBackup(currentScripts, values, password);
    downloadText("shim-encrypted-backup.json", encrypted);
    notify("Encrypted backup created. Keep the password safe; Shim cannot recover it.");
  } catch (error) {
    notify(error instanceof Error ? error.message : "Could not create encrypted backup.", "error");
  }
});
$("#restore-backup").addEventListener("click", () => $("#backup-picker").click());
$("#backup-picker").addEventListener("change", async (event) => {
  const input = event.currentTarget as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    if (file.size > 52 * 1024 * 1024) throw new Error("Backup file is too large.");
    const password = window.prompt("Enter the password for this encrypted Shim backup.");
    if (password === null) return;
    const restored = await decryptBackup(await file.text(), password);
    if (!window.confirm("Restore " + restored.scripts.length + " script(s) and their stored values? Current scripts and values will be replaced. Restored scripts will all remain disabled until you enable them.")) return;
    await replaceAllScripts(restored.scripts, restored.values);
    await refresh();
    notify("Backup restored. Scripts are disabled until you review and enable them.");
  } catch (error) {
    notify(error instanceof Error ? error.message : "Could not restore this backup.", "error");
  } finally {
    input.value = "";
  }
});
async function readLimitedText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > maxBytes) throw new Error("The remote script exceeds the 2 MB safety limit.");
  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error("The remote script exceeds the 2 MB safety limit.");
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let output = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("The remote script exceeds the 2 MB safety limit.");
    }
    output += decoder.decode(value, { stream: true });
  }
  return output + decoder.decode();
}

function previewDiff(oldSource: string, newSource: string): string {
  const oldLines = oldSource.split(/\r?\n/);
  const newLines = newSource.split(/\r?\n/);
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) start++;
  let oldEnd = oldLines.length - 1;
  let newEnd = newLines.length - 1;
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) { oldEnd--; newEnd--; }
  const removed = oldLines.slice(start, oldEnd + 1).slice(0, 8).map((line) => "- " + line);
  const added = newLines.slice(start, newEnd + 1).slice(0, 8).map((line) => "+ " + line);
  const result = [...removed, ...added].join("\n");
  return (result || "No visible source changes.") .slice(0, 1600);
}

async function checkForUpdates(): Promise<void> {
  const button = $<HTMLButtonElement>("#check-updates");
  button.disabled = true;
  button.textContent = "Checking…";
  let checked = 0;
  let updated = 0;
  let available = 0;
  const failures: string[] = [];
  try {
    for (const script of currentScripts) {
      const updateAddress = script.metadata.downloadURL || script.metadata.updateURL;
      if (!updateAddress) continue;
      checked++;
      try {
        const url = new URL(updateAddress);
        if (url.protocol !== "https:" || url.username || url.password) {
          throw new Error("Update URLs must use HTTPS and cannot contain embedded credentials.");
        }
        const originPermission = url.origin + "/*";
        if (!(await permissionsApi.contains({ origins: [originPermission] }))) {
          const granted = await permissionsApi.request({ origins: [originPermission] });
          if (!granted) throw new Error("Site permission was not granted.");
        }
        const response = await fetch(url.href, {
          credentials: "omit", redirect: "error", cache: "no-store",
          referrerPolicy: "no-referrer"
        });
        if (!response.ok) throw new Error("HTTP " + response.status);
        const source = await readLimitedText(response, 2_000_000);
        const candidate = inspectUpdate(script, source);
        if (!candidate.isNewer) continue;
        available++;
        const requestedOrigins = hostPatternsForMetadata(candidate.metadata);
        if (script.enabled && !(await permissionsApi.contains({ origins: requestedOrigins }))) {
          const granted = await permissionsApi.request({ origins: requestedOrigins });
          if (!granted) throw new Error("New site permissions were not granted; update skipped.");
        }
        const approved = window.confirm(
          "Update " + script.metadata.name + " from v" + script.metadata.version + " to v" + candidate.metadata.version + "?\n\n" +
          "Source preview (first changed lines):\n" + previewDiff(script.source, source)
        );
        if (!approved) continue;
        await saveScript({
          ...script, source, metadata: candidate.metadata, updatedAt: Date.now()
        });
        updated++;
      } catch (error) {
        failures.push(script.metadata.name + ": " + (error instanceof Error ? error.message : "Update check failed."));
      }
    }
    await refresh();
    const summary = "Checked " + checked + " script(s); " + available + " update(s) found; " + updated + " installed." +
      (failures.length ? " " + failures.length + " check(s) failed: " + failures.slice(0, 3).join(" | ") : "");
    notify(summary, failures.length ? "error" : "success");
  } finally {
    button.disabled = false;
    button.textContent = "Check updates";
  }
}
$("#check-updates").addEventListener("click", () => void checkForUpdates());

searchInput.addEventListener("input", renderList);
permissionsApi.onAdded.addListener((details) => { if (details.permissions.includes("userScripts")) void refreshExecutionPermission();
  if (details.permissions.includes("downloads")) void refreshDownloadPermission();
  if (details.permissions.includes("clipboardWrite")) void refreshClipboardPermission(); });
permissionsApi.onRemoved.addListener((details) => {
  if (details.permissions.includes("userScripts")) {
    void refreshExecutionPermission(); notify("Execution permission was revoked. Enabled scripts are paused.", "error");
  }
  if (details.permissions.includes("downloads")) { void refreshDownloadPermission(); notify("Download permission was revoked. GM_download is unavailable.", "error"); }
  if (details.permissions.includes("clipboardWrite")) { void refreshClipboardPermission(); notify("Clipboard permission was revoked. GM_setClipboard is unavailable.", "error"); }
});
void Promise.all([refresh(), refreshExecutionPermission(), refreshDownloadPermission(), refreshClipboardPermission()]).catch((error: unknown) => {
  notify(error instanceof Error ? error.message : "Could not initialize Shim.", "error");
});