# Shim

Shim is a Firefox-first userscript manager. The project aims for broad compatibility with established userscript managers while maintaining an independent implementation, UI, and security model.

## Current status — 0.9.1

The extension now has a Firefox userscript execution foundation with per-script site access prompts. It uses Firefox's dedicated Manifest V3 `userScripts` API, not string evaluation in a regular extension content script. Scripts are registered in isolated `USER_SCRIPT` worlds with a distinct world per script. The URL and exclusion guard runs before GM API bootstrap and user code. Execution is gated by Firefox's optional `userScripts` permission, requested from a user action.

Implemented:
- Userscript metadata parsing and URL matching.
- Local script storage and per-script GM value storage.
- Dashboard CRUD, import from URL/file, search, enable/disable, export, encrypted backup/restore, and manual update checks with source previews.
- Firefox `userScripts` registration and synchronization.
- Optional per-site host permissions requested when a user enables a script; the extension no longer asks for all-site access at installation.
- HTTPS-only `@require` and `@resource` loading with per-file and aggregate size limits, redirect blocking, and optional SHA-256/384/512 integrity checks.
- Isolated per-script execution worlds and a grant-checked message bridge.
- Initial GM APIs: `GM_info`, `GM_addStyle`, `GM_getValue`, `GM_setValue`, `GM_deleteValue`, `GM_listValues`, `GM_openInTab`, `GM_notification`, `GM_xmlhttpRequest`, `GM_getResourceText`, and `GM_getResourceURL`.
- Typecheck, lint, unit tests, Firefox build, web-ext lint, and package CI.

Not yet at Tampermonkey parity:
- Complete compatibility semantics across legacy and modern GM APIs, including exact synchronous legacy behavior; value-change listeners are implemented but still need broader real-world testing.
- Full `GM_xmlhttpRequest` compatibility (upload progress, response streaming, complete callback semantics) and real Firefox integration tests.
- Cloud sync.
- Advanced editor with syntax highlighting, tabs, and metadata editor.
- Per-site menu, logs, and diagnostics; physical-device Firefox Android validation and Android-specific UI polish.

`GM_xmlhttpRequest` currently supports text, JSON, ArrayBuffer, and Blob response types with a 5 MB response limit. It supports timeout and manual-abort callbacks, `onloadstart` / `onloadend`, intermediate ready states 1–3, and download progress events when the response stream provides chunks. A registration handshake prevents requests from racing network-event listener setup. Ready state 4 is delivered with the final response. The modern Promise rejects on network errors, timeout, and abort. Upload progress and response streaming to userscript code remain unsupported. The listed GM APIs are an initial compatibility layer and still require real-world Firefox integration tests before they can be considered fully compatible.

The GitHub Actions artifact `shim-firefox-build` contains both `Shim-0.9.1.zip` and `Shim-0.9.1.xpi`. They contain the same built extension payload; the `.xpi` is an unsigned developer package (an XPI-formatted ZIP), not a Mozilla-signed AMO release. Standard Firefox release installation requires Mozilla signing. The ZIP is suitable for inspection and unpacked/manual testing.

## Brand assets

Shim uses a minimal geometric fox-head emblem as its application mark. The mark is a flat, two-color design (white foreground on dark slate) without lettering. Dedicated PNG assets are provided for 16×16, 32×32, and 64×64 pixel contexts:
- `assets/shim_icon_16.png`
- `assets/shim_icon_32.png`
- `assets/shim_icon_64.png`

The Firefox manifest declares all three sizes for both the extension icon and toolbar action. The popup and dashboard use the 64×64 source asset, which is rendered at UI size. Vite copies all three PNGs into the built extension.

## AMO submission notes

A copy/paste draft for the Mozilla Add-ons Developer Hub form is maintained in `AMO_SUBMISSION_COPY_PASTE.txt`. It intentionally flags decisions that still need owner confirmation, including the license and privacy-policy URL. The current repository has no committed `package-lock.json`; exact dependency pinning and bit-for-bit reproducible source builds must be addressed before claiming full reproducibility to reviewers.

## Architecture

- `src/background`: extension background coordinator and userscript registration/GM bridge.
- `src/background/user-script-engine.ts`: Firefox userScripts registration, matching guard, and per-script API bootstrap.
- `src/shared`: metadata model/parser, URL matcher, permission policy, and storage.
- `src/ui`: popup and dashboard.
- `tests`: metadata, matching, and registration tests.
- `.github/workflows/ci.yml`: automated verification and Firefox package artifact.

- `GM_download` / `GM.download` support for HTTP(S) URLs, with per-script `@connect` enforcement, safe filenames, abort support, completion/error callbacks, and an optional Firefox Downloads permission.

## Security model

1. Arbitrary userscript code is registered through Firefox's dedicated `userScripts` API.
2. Scripts run in Firefox's isolated `USER_SCRIPT` world, not the page's `MAIN` world.
3. Each script receives a separate `worldId`.
4. The `userScripts` and host-origin permissions are optional and requested from the user action that enables a script. The manifest does not grant `<all_urls>` at installation.
5. GM bridge messages are associated with the sender's registered script world and checked against that script's `@grant` declarations.
6. Unimplemented privileged capabilities are not exposed.
7. URL matching is rechecked inside the isolated script before the userscript source runs.

## Firefox compatibility

The Manifest V3 `userScripts` API is available in Firefox 136 and later. Shim therefore sets Firefox 136 as its minimum supported version and declares `userScripts` as an optional permission.

## Development

Requires Node.js 22+.

```sh
npm install
npm run typecheck
npm run lint
npm test
npm run build
npx web-ext lint --source-dir dist
npm run package:firefox
```

## Roadmap

- [x] Extension scaffold and CI
- [x] Metadata parser and URL matching foundation
- [x] Local script storage and dashboard CRUD
- [x] Basic import/export and URL installer
- [x] Firefox MV3 isolated userscript execution
- [x] Optional host permission prompts for script activation
- [x] Initial grant-gated GM bridge
- [ ] Full GM API compatibility and permission-specific capabilities
- [x] HTTPS `@require` / `@resource` loading, grant-gated resource APIs, and optional integrity verification
- [x] Manual update checks from `@downloadURL` / `@updateURL`, version comparison, HTTPS-only fetching, and source-change preview
- [ ] Automatic scheduled update checks and full unified diff review
- [x] Encrypted backup and restore (AES-256-GCM with PBKDF2-SHA256; restored scripts disabled by default)
- [ ] Advanced editor, syntax highlighting, and tabs
- [ ] Per-site menu, logs, and diagnostics
- [x] Automated Firefox Android lifecycle E2E on an API 35 emulator
- [ ] Physical-device Firefox Android validation and Android-specific UI polish
