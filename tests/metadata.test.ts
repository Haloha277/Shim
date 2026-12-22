import{describe,expect,it}from"vitest";import{parseMetadata}from"../src/shared/metadata";describe("parseMetadata",()=>{it("parses repeated fields",()=>{const m=parseMetadata(`// ==UserScript==
// @name Example
// @match https://example.com/*
// @grant GM_getValue
// @grant GM_setValue
// @run-at document-start
// ==/UserScript==
`);expect(m.name).toBe("Example");expect(m.match).toEqual(["https://example.com/*"]);expect(m.grants).toEqual(["GM_getValue","GM_setValue"]);expect(m.runAt).toBe("document-start")});it("rejects missing metadata",()=>expect(()=>parseMetadata("console.log('x')")).toThrow(/metadata block/))});