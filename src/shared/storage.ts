import type { UserScript } from "./types";

const KEY = "shim:scripts:v1";
const GM_PREFIX = "shim:gm:v1:";

export async function listScripts(): Promise<UserScript[]> {
  const result = await browser.storage.local.get(KEY);
  const value: unknown = result[KEY];
  return Array.isArray(value) ? value as UserScript[] : [];
}

export async function saveScript(script: UserScript): Promise<void> {
  const scripts = await listScripts();
  await browser.storage.local.set({ [KEY]: [...scripts.filter((item) => item.id !== script.id), script] });
}

export async function deleteScript(id: string): Promise<void> {
  const scripts = await listScripts();
  await browser.storage.local.set({ [KEY]: scripts.filter((item) => item.id !== id) });
  await browser.storage.local.remove(GM_PREFIX + id);
}

export async function getScriptValues(id: string): Promise<Record<string, unknown>> {
  const result = await browser.storage.local.get(GM_PREFIX + id);
  const value: unknown = result[GM_PREFIX + id];
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export async function setScriptValue(id: string, key: string, value: unknown): Promise<void> {
  const values = await getScriptValues(id);
  values[key] = value;
  await browser.storage.local.set({ [GM_PREFIX + id]: values });
}

export async function deleteScriptValue(id: string, key: string): Promise<void> {
  const values = await getScriptValues(id);
  delete values[key];
  await browser.storage.local.set({ [GM_PREFIX + id]: values });
}