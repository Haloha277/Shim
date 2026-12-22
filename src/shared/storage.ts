import type{UserScript}from"./types";const KEY="shim:scripts:v1";
export async function listScripts():Promise<UserScript[]>{const r=await browser.storage.local.get(KEY);const v:unknown=r[KEY];return Array.isArray(v)?v as UserScript[]:[]}
export async function saveScript(s:UserScript):Promise<void>{const a=await listScripts();await browser.storage.local.set({[KEY]:[...a.filter(x=>x.id!==s.id),s]})}
export async function deleteScript(id:string):Promise<void>{const a=await listScripts();await browser.storage.local.set({[KEY]:a.filter(x=>x.id!==id)})}