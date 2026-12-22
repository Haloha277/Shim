import{describe,expect,it}from"vitest";import{parseMetadata}from"../src/shared/metadata";import{scriptMatches}from"../src/shared/matcher";const m=parseMetadata(`// ==UserScript==
// @name Matcher
// @match https://*.example.com/*
// @exclude https://private.example.com/*
// ==/UserScript==
`);describe("scriptMatches",()=>{it("matches subdomains",()=>expect(scriptMatches(m,"https://docs.example.com/page")).toBe(true));it("rejects exclusions",()=>expect(scriptMatches(m,"https://private.example.com/secret")).toBe(false));it("rejects unrelated hosts",()=>expect(scriptMatches(m,"https://example.org/")).toBe(false))});