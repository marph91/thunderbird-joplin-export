# AGENTS.md

Guidance for coding agents working in this repository.

## Project overview

Thunderbird add-on (pure WebExtension, Manifest V3) that exports emails from Thunderbird to [Joplin](https://joplin.app) via the Joplin webclipper HTTP API. Features: export via toolbar button, hotkey (`Ctrl+Alt+J`) or context menu; export of a text selection, one or many selected/displayed emails; note title/body templating with email metadata; tags and attachments.

- Language: TypeScript (strict), bundled to plain JS — **no `tsc` build step**, transpilation happens through `browserify` + `tsify` plugin.
- License: MPL-2.0 (source headers of plain JS files carry the MPL notice).
- Docs: `README.md` (user-facing, contains changelog), `doc/release.md` (release checklist).

## Module map

| Path | Role |
| --- | --- |
| `src/background.ts` | Main entry point (`dist/background.js` per manifest). Registers all three export triggers (browser action, hotkey, context menu), collects messages per tab type, builds the Joplin note (title/body/header templates, tags, attachments) and POSTs to the Joplin API. Shows success/failure notifications. Functions are exported **only** so tests can import them. |
| `src/common.ts` | Shared helpers bundled into *both* `background.js` and `options.js`: `generateUrl()` (Joplin API URL incl. scheme/host/port/token from storage) and `getSetting()` (storage.local wrapper). Keep it dependency-free — `luxon` is imported only by `background.ts`. |
| `src/options.ts` | Options page logic. `default_map` is the single source of truth for setting keys/defaults; connection check (`ping` must answer `JoplinClipperServer`, then `folders` with the token), notebook tree refresh, save/init handlers. |
| `src/options.html` | Options UI. **Element IDs are the storage keys** (`joplinXxx`) — this implicit wiring between HTML, `options.ts` and `getSetting()` calls is a core convention. |
| `src/selectionHandler.js` | Plain JS content script (not bundled, copied to `dist/`) registered via `browser.scripting.messageDisplay.registerScripts`. Answers `getSelection` runtime messages from the background script. |
| `manifest.json` | MV3 manifest. All paths point into `dist/`. Min Thunderbird 128 (first release with MV3 support). |
| `build_xpi.sh` | Full build: npm install → browserify both bundles → copy html/js to `dist/` → zip to `joplin-export.xpi`. |
| `__tests__/` | Jest (ts-jest preset) tests: `test_background.ts`, `test_options.ts`. |
| `__mocks__/browser.ts` | Shared mock of the `browser` and `messenger` WebExtension APIs used by both test files. |
| `doc/release.md` | Release checklist incl. manual test matrix. |

### Architecture notes

- **Dual API namespaces:** Thunderbird exposes both `browser` (standard WebExtension) and `messenger` (Thunderbird-specific: `commands`, `tabs.query`, `messages.continueList`, `scripting.executeScript`). Both are ambient globals, declared `declare const browser/messenger: any;` — never import them, and keep the split consistent with existing calls.
- **Tab-type dispatch:** `getMessages()` distinguishes `mail` tabs (export the *selection* of messages, pagination handled via `messenger.messages.continueList`) from `messageDisplay` tabs (export displayed messages).
- **Selection handling:** background asks the content script via `tabs.sendMessage`; on failure it injects `dist/selectionHandler.js` once (`executeScript`) and retries.
- **Body format:** preferred `text/html`/`text/plain` from settings with automatic fallback to the other format; selected text is always sent as plain text.
- **Templating:** custom `renderString()` replaces `{{key}}` from the mail-header context. Deliberately no template engine (add-on CSP forbids it). Subject/author trimming and date formatting (`luxon`) feed the same context.
- **Settings flow:** `options.html` element ID == `browser.storage.local` key == argument of `getSetting()`. Adding a setting requires: input in `options.html`, entry in `default_map` (`src/options.ts`), and matching ID list in `__tests__/test_options.ts` (`setting_ids`).

## Build / test / lint commands

```sh
npm install                 # install dependencies

npm test                    # compile options bundle + copy html, then run jest
npm run compile-options     # browserify src/common.ts src/options.ts -> dist/options.js
npm run copy-html           # cp src/*.html dist
npm run lint                # eslint (ignores __mocks__, __tests__, dist)
npx tsc --noEmit            # typecheck (no dedicated script exists)

./build_xpi.sh              # full add-on build -> joplin-export.xpi
```

CI: `.github/workflows/test.yml` runs `npm test -- --coverage --verbose` (+ codecov), `.github/workflows/build.yml` runs `./build_xpi.sh` and attaches the xpi to `v*` tag releases.

## Testing conventions

- **`npm test` is not just jest**: options tests load `dist/options.html` via JSDOM (`runScripts: "dangerously"`) and therefore need the compiled bundle. Always run `npm test`, not bare `jest`, after changing `src/`.
- `test_background.ts` runs a local **express mock of the Joplin API** on port 41142; the storage mock points there (`joplinPort: 41142`, token `validToken`). Assertions check captured HTTP requests (count, method, path, body) and console output via the `expectConsole` helper.
- The browser/messenger mocks in `__mocks__/browser.ts` are mutated per test via `mockResolvedValueOnce` and reset in `beforeEach`; storage defaults are re-seeded there too.
- Unused-parameter patterns in test routes (e.g. `_tabId`) are intentional for the mock signatures.

## Onboarding notes for future agents

1. **Verify with lint + tests**: run `npm run lint` and `npm test` before finishing any change; there is no typecheck script, so run `npx tsc --noEmit` when touching types.
2. **`dist/` is generated and gitignored** — never edit files there; bundle outputs are `dist/background.js`, `dist/options.js`, plus copied `options.html`/`selectionHandler.js`.
3. **Bundling is file-list based**: `build_xpi.sh`/`compile-options` pass explicit entry files (`src/common.ts src/background.ts` and `src/common.ts src/options.ts`). A new source file must be added to the matching browserify command (or imported from an entry file) to end up in a bundle.
4. **Joplin API contract**: notes are created via `POST /notes` (`body` = markdown, `body_html` = html), header template applied by a second `PUT /notes/:id`, tags resolved via `/search?type=tag` then `/tags` + `/tags/:id/notes`, attachments uploaded as multipart to `/resources`. Token is appended as query parameter by `generateUrl`.
5. **User-visible errors go through notifications + `[Joplin Export]` console prefixes**; keep the existing debug/log/warn/error style since tests assert on these exact strings.
6. **Release flow** (see `doc/release.md`): bump `version` in `manifest.json`, build via `build_xpi.sh`, update the changelog section in `README.md`, tag `vX.Y.Z`; manual test matrix covers menu button / context menu / hotkey and mail tab with & without body, separate tab, separate window.
7. **Compatibility**: support is anchored to `strict_min_version: "128.0"` in `manifest.json`; check the Thunderbird WebExtension API docs (https://webextension-api.thunderbird.net/en/latest/) when touching API calls. Thunderbird Conversations add-on is known-incompatible (issue #41) — don't try to "fix" that here.
