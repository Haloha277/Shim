import { describe, expect, it } from "vitest";
import { shouldRewriteRedirectToGet, shouldStripAuthorizationOnRedirect } from "../src/shared/http-redirect";

describe("HTTP redirect method handling", () => {
  it("rewrites POST to GET for 301 and 302 redirects", () => {
    expect(shouldRewriteRedirectToGet(301, "POST")).toBe(true);
    expect(shouldRewriteRedirectToGet(302, "POST")).toBe(true);
  });

  it("rewrites non-HEAD methods to GET for 303 redirects", () => {
    expect(shouldRewriteRedirectToGet(303, "POST")).toBe(true);
    expect(shouldRewriteRedirectToGet(303, "PUT")).toBe(true);
    expect(shouldRewriteRedirectToGet(303, "GET")).toBe(true);
    expect(shouldRewriteRedirectToGet(303, "HEAD")).toBe(false);
  });

  it("preserves methods for 307 and 308 redirects", () => {
    for (const status of [307, 308]) {
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"]) {
        expect(shouldRewriteRedirectToGet(status, method)).toBe(false);
      }
    }
  });

  it("does not rewrite non-POST methods for 301 and 302", () => {
    for (const status of [301, 302]) {
      expect(shouldRewriteRedirectToGet(status, "GET")).toBe(false);
      expect(shouldRewriteRedirectToGet(status, "PUT")).toBe(false);
      expect(shouldRewriteRedirectToGet(status, "HEAD")).toBe(false);
    }
  });
});


describe("cross-origin redirect credential handling", () => {
  it("strips authorization when the redirect changes origin", () => {
    expect(shouldStripAuthorizationOnRedirect("https://a.example/path", "https://b.example/path")).toBe(true);
    expect(shouldStripAuthorizationOnRedirect("https://a.example/path", "http://a.example/path")).toBe(true);
    expect(shouldStripAuthorizationOnRedirect("https://a.example:8443/path", "https://a.example/path")).toBe(true);
  });

  it("preserves authorization only when the origin is unchanged", () => {
    expect(shouldStripAuthorizationOnRedirect("https://a.example/one", "https://a.example/two")).toBe(false);
  });

  it("fails closed for malformed redirect URLs", () => {
    expect(shouldStripAuthorizationOnRedirect("not a URL", "https://a.example")).toBe(true);
  });
});
