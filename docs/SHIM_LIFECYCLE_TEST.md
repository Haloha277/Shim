# Shim lifecycle manual verification

Use this userscript with a current development build of Shim. The script deliberately has no `@noframes` directive so it can report execution in matching cross-origin frames when the corresponding host permissions have been granted.

## Install

1. Build/install the latest Shim package from the successful GitHub Actions run.
2. Open Shim's dashboard and create a new userscript.
3. Paste the contents of `shim-lifecycle-test.user.js`, save it, and enable it.
4. Grant the requested site access. The broad match pattern is intentional for this test only.
5. From the repository root, serve the included fixture with `python -m http.server 8000 --directory tests/fixtures`, then open `http://127.0.0.1:8000/lifecycle-spa.html` in Firefox.\n6. Open Firefox DevTools Console and enable messages from all frames/contexts if that option is available.

## Scenarios

1. **Initial document-start:** open a fresh page and inspect the first `[Shim Lifecycle Test] EXECUTION` record. It should report `readyState` as `loading` or another early state, and `bodyPresentAtExecution` may be false. The exact readyState is timing-dependent; this is a manual observation, not a deterministic assertion.
2. **pushState:** click the fixture button or run `history.pushState({}, "", "?shim-route=one")`. Shim should execute the userscript again for the new URL.
3. **replaceState:** click the fixture button or run `history.replaceState({}, "", "?shim-route=two")`. A new execution should be logged.
4. **Back/Forward:** create two route entries with `pushState`, then use browser Back and Forward. Each active URL transition should produce a new execution.
5. **hashchange:** run `location.hash = "shim-check"`. A new execution should be logged for the fragment URL.
6. **Cross-origin iframe:** open a page that embeds a cross-origin iframe whose URL matches the userscript. With access granted to both origins, the console should show a separate record with `frame: "iframe"`. This should not be expected for a script marked `@noframes`.
7. **Heavy SPA / rapid route changes:** repeat route changes quickly. A stale queued event must not execute against a different current URL; records should correspond to the current route at execution time.
8. **Document-body variant:** duplicate this test script, change `@run-at document-start` to `@run-at document-body`, and verify it reports `bodyPresentAtExecution: true`. The internal MutationObserver must disconnect as soon as the body is found.

## Expected evidence

- Console entries begin with `[Shim Lifecycle Test] EXECUTION`.
- The fixed panel shows the latest URL, frame type, and recent executions.
- A top-frame-only test variant can be made by adding `// @noframes`; it should not report iframe execution.
- This manual procedure is required for real Firefox behavior. Passing CI unit tests alone does not prove runtime correctness. Firefox Android must be tested separately from Desktop.
