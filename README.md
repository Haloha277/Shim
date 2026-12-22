# Shim

Shim is a Firefox-first userscript manager. Its goal is feature and behavior parity with established userscript managers while maintaining an independent implementation, UI, and security model.

## Status

**0.1.0 foundation — not yet a functional userscript runner.** This commit establishes the extension shell, metadata parsing, URL matching, local script storage, capability-policy primitives, and CI. Script execution intentionally remains disabled until the isolated execution sandbox and privileged API bridge are implemented and tested.

## Architecture

- `src/background`: extension background coordinator and message routing.
- `src/content`: content-side document lifecycle entry point.
- `src/shared`: metadata model/parser, URL matcher, permission policy, and storage.
- `src/ui`: popup and dashboard.
- `tests`: unit tests for metadata and matching behavior.
- `.github/workflows/ci.yml`: automated verification and Firefox package artifact.

## Security invariants

1. Never execute a userscript before metadata validation and URL eligibility checks.
2. Unknown or undeclared capabilities are denied by default.
3. `@connect`, privileged GM APIs, and page-world access must be mediated by explicit policy.
4. Do not expose extension secrets or privileged APIs directly to page context.
5. Script execution stays gated until sandbox isolation, lifecycle ordering, and bridge tests exist.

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

## Compatibility direction

Firefox desktop first, then Firefox for Android after validating API and UI differences. Manifest V3 is the current target; Firefox-specific background and packaging behavior must be verified in CI and on actual Firefox builds.

## Roadmap

- [x] Extension scaffold and CI
- [x] Userscript metadata parser foundation
- [x] URL match/exclude foundation
- [x] Local storage foundation
- [ ] Installer and metadata validation UX
- [ ] Editor and syntax tooling
- [ ] Sandboxed execution lifecycle
- [ ] GM API compatibility bridge and permission prompts
- [ ] Updates, resources, imports/exports, and backup
- [ ] Logs, diagnostics, and mobile-specific UI
