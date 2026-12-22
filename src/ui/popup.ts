type SiteScript = { id: string; name: string; description: string; enabled: boolean; origins: string[] };
type MenuCommand = { scriptId: string; commandId: string; caption: string; title?: string; accessKey?: string };
type SiteState = { scripts: SiteScript[]; menuCommands: MenuCommand[] };
type PermissionsApi = { contains(details: { permissions?: string[]; origins?: string[] }): Promise<boolean>; request(details: { permissions?: string[]; origins?: string[] }): Promise<boolean> };
const permissions = browser.permissions as unknown as PermissionsApi;
const $ = <T extends HTMLElement>(selector: string): T => { const node = document.querySelector<T>(selector); if (!node) throw new Error("Missing popup element: " + selector); return node; };
const scriptsRoot = $("#site-scripts"), commandsRoot = $("#menu-commands"), status = $("#popup-status"), siteLabel = $("#site-label"), scriptCount = $("#script-count"), commandCount = $("#command-count");
let activeTabId: number | undefined, activeHref = "";
function showStatus(message: string, error = false): void { status.textContent = message; status.className = error ? "popup-status error" : "popup-status"; status.hidden = false; }
function makeMessage(message: string): HTMLElement { const p = document.createElement("p"); p.className = "popup-muted"; p.textContent = message; return p; }
async function loadSiteState(): Promise<void> {
  const tab = (await browser.tabs.query({ active: true, currentWindow: true }))[0]; activeTabId = tab?.id; activeHref = tab?.url || "";
  if (!Number.isInteger(activeTabId) || !/^https?:/i.test(activeHref)) {
    siteLabel.textContent = "Unavailable on this page"; scriptsRoot.replaceChildren(makeMessage("Shim only runs on HTTP and HTTPS sites."));
    commandsRoot.replaceChildren(makeMessage("No menu commands available.")); scriptCount.textContent = "0"; commandCount.textContent = "0"; return;
  }
  siteLabel.textContent = new URL(activeHref).hostname;
  const state = await browser.runtime.sendMessage({ type: "SHIM_GET_SITE_STATE", href: activeHref, tabId: activeTabId }) as SiteState;
  renderScripts(state.scripts || []); renderCommands(state.menuCommands || []);
}
function renderScripts(scripts: SiteScript[]): void {
  scriptCount.textContent = String(scripts.length);
  if (!scripts.length) { scriptsRoot.replaceChildren(makeMessage("No installed scripts match this site.")); return; }
  const fragment = document.createDocumentFragment();
  for (const script of scripts) {
    const row = document.createElement("article"); row.className = "popup-script";
    const details = document.createElement("div"); details.className = "popup-script-details";
    const name = document.createElement("strong"); name.textContent = script.name;
    const description = document.createElement("span"); description.textContent = script.description || (script.enabled ? "Enabled on this site" : "Disabled"); details.append(name, description);
    const toggle = document.createElement("button"); toggle.type = "button"; toggle.className = script.enabled ? "popup-toggle enabled" : "popup-toggle";
    toggle.textContent = script.enabled ? "On" : "Off"; toggle.setAttribute("aria-pressed", String(script.enabled));
    toggle.addEventListener("click", () => void toggleScript(script, toggle)); row.append(details, toggle); fragment.append(row);
  }
  scriptsRoot.replaceChildren(fragment);
}
function renderCommands(commands: MenuCommand[]): void {
  commandCount.textContent = String(commands.length);
  if (!commands.length) { commandsRoot.replaceChildren(makeMessage("No menu commands registered for this page.")); return; }
  const fragment = document.createDocumentFragment();
  for (const command of commands) {
    const button = document.createElement("button"); button.type = "button"; button.className = "popup-command"; button.textContent = command.caption;
    if (command.title) button.title = command.title; if (command.accessKey) button.setAttribute("aria-keyshortcuts", command.accessKey);
    button.addEventListener("click", async () => {
      if (!Number.isInteger(activeTabId)) return; button.disabled = true;
      try { await browser.runtime.sendMessage({ type: "SHIM_RUN_MENU_COMMAND", tabId: activeTabId, scriptId: command.scriptId, commandId: command.commandId }); showStatus("Command executed."); }
      catch (error) { showStatus(error instanceof Error ? error.message : "Could not execute command.", true); button.disabled = false; }
    });
    fragment.append(button);
  }
  commandsRoot.replaceChildren(fragment);
}
async function toggleScript(script: SiteScript, button: HTMLButtonElement): Promise<void> {
  const enabled = !script.enabled; button.disabled = true;
  try {
    if (enabled) {
      const granted = await permissions.contains({ permissions: ["userScripts"], origins: script.origins });
      if (!granted && !(await permissions.request({ permissions: ["userScripts"], origins: script.origins }))) throw new Error("Execution or site permission was not granted.");
    }
    await browser.runtime.sendMessage({ type: "SHIM_SET_SITE_SCRIPT_ENABLED", scriptId: script.id, href: activeHref, tabId: activeTabId, enabled });
    await loadSiteState(); showStatus(script.name + (enabled ? " enabled." : " disabled."));
  } catch (error) { showStatus(error instanceof Error ? error.message : "Could not update this script.", true); button.disabled = false; }
}
$("#manage").addEventListener("click", () => { void browser.runtime.openOptionsPage(); });
void loadSiteState().catch((error: unknown) => showStatus(error instanceof Error ? error.message : "Popup initialization failed.", true));
