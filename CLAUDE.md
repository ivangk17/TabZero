# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run build        # tsc + vite build → dist/ (load in Chrome)
npm run test         # vitest run
npm run deadcode     # knip: exports sin usar, dependencias sin usar
npm run typecheck    # type-check without emitting
npm run dev          # vite dev server (popup UI only, no Chrome APIs)
```

After any build, reload the extension manually: `chrome://extensions/` → TabZero → ↻.

**A phase is validated with `npm run build`, never with `npm run typecheck`.**
`typecheck` only runs `tsc`, which is the first half of the build — it passes
happily while the Vite/Rollup half is broken. That is exactly how a dangling
entry pointing at a deleted file went unnoticed for several commits. `build`
runs both halves, so it is the only command that proves `dist/` still exists.

Two more things `build` does not cover, because nothing local does:

- **The manifest is not type-checked.** It can reference a file the build no
  longer emits and everything stays green — Chrome is the first thing that
  complains, by refusing to load the extension.
- **Nothing in `src/background/` has test coverage.** The state machines
  (`timerTracker`, `focusMode`) are tested in isolation; the wiring to
  `chrome.*` is only ever exercised by loading `dist/` by hand.

## Architecture

TabZero is a Chrome Extension (Manifest V3) built with React 18 + Vite + TypeScript (strict).

### Two entry points (defined in `vite.config.ts`)
| Entry | Output | Role |
|---|---|---|
| `sidepanel.html` | `dist/assets/…` | React UI, fluid width |
| `src/background/index.ts` | `dist/background.js` | Service worker |

**There is no popup.** Clicking the action opens the side panel, which only
works while the manifest declares no `action.default_popup` — with one declared,
the popup wins and `setPanelBehavior({openPanelOnActionClick:true})` is silently
ignored. Quick actions live in the icon's context menu and in `commands`.

The panel is long-lived (hours), unlike the popup (seconds). Anything derived
from `Date.now()` in render needs `useNow()`; anything read once with
`chrome.*.getAll()` needs `useRefreshOnFocus()`; every timer and listener needs
cleanup. The panel is also **per window**, so two windows are two UI contexts —
which is why only the background writes storage.

**There is no content script.** It was removed: the Focus overlay is injected on
demand by the background worker via `chrome.scripting.executeScript`, and page
text for summaries is read the same way. Adding a persistent content script back
means `content_scripts` with `matches: ["<all_urls>"]` in the manifest, which is
the install-time warning the permission work went out of its way to remove — see
`DECISIONS.md`.

`manifest.json` is NOT in `public/` — a custom Vite plugin copies it to `dist/` on build.

### Data flow
- **Background service worker** runs a `tz-sync` alarm every 1 min: reads Chrome tabs API → classifies each tab → assigns workspaces → populates tags → detects duplicates → writes to `chrome.storage.local`.
- **Popup** reads everything from `chrome.storage.local` via `useTabs` hook. It never calls Chrome tabs API directly — it always goes through storage or sends a `BgMessage` to the background worker.
- **Focus overlay** is injected by the background on `tabs.onUpdated` / `tabs.onActivated`, with `allFrames: true` so media inside embeds gets paused too. `enforceOnTab()` is symmetric: it paints when `isSiteBlocked` says so and unpaints when it does not — an SPA route change destroys no DOM, so the overlay only comes down if it is taken down.

### Key files
- `DECISIONS.md` — **read this before changing time tracking, Focus, or permissions.** Why the code is shaped this way and what the discarded alternative broke. Also lists the known gaps that are deliberate, not forgotten.
- `src/types/index.ts` — all shared types. `StorageData` is the single source of truth for what lives in storage.
- `src/lib/storage.ts` — all `chrome.storage.local` reads/writes. `DEFAULT_SETTINGS` and `getStorage()` here.
- `src/lib/ai.ts` — routes `generateTabSummary()` and `semanticSearch()` to Anthropic / OpenRouter / Gemini based on `settings.aiProvider`.
- `src/hooks/useTabs.ts` — main React hook. Loads all storage, exposes every operation. Listens to `chrome.storage.onChanged` for reactive updates.
- `src/popup/App.tsx` — entire UI in one file. No CSS classes except utilities; all styling is inline with CSS variables.

### Dead code
`npm run deadcode` runs knip. Its config is tuned so that **an export whose only
consumer is its own test gets reported** — with knip's defaults, test files count
as consumers and that whole class stays invisible. That is how `matchWorkspace`
survived after its last production caller was removed.

Two settings do it: the vitest plugin is off (so `*.test.ts` are not auto-entries)
and `ignoreExportsUsedInFile` is on (so a helper used inside its own file is not
reported just because it is also exported for a test). Exports that exist only to
support a test are tagged `@public` with a comment saying so — currently
`MUTATOR_KEYS` and `NON_MUTATORS`.

### Storage layer
`src/lib/storageCore.ts` holds the primitives; `src/lib/storage.ts` holds the
typed mutators. Four rules the shape enforces, each with a test behind it:

- **Nobody reads everything.** `readKeys([...])` / `readKey(k)`. `readAll()` is
  for the popup's initial hydration and the export only.
- **One read-modify-write per operation.** `update(keys, mutate)` is the only way
  to mutate. Loops go *inside* `mutate`, never around `update`.
- **No silent write failures.** Everything goes through `write()`, which checks
  `chrome.runtime.lastError` and throws `StorageError`. Nothing outside
  `storageCore.ts` may call `chrome.storage.local.set`.
- **One writer context per key**, declared in `src/lib/storageKeys.ts`. The popup
  cannot write background-owned keys — send a `BgMessage` instead. Enforced at
  runtime (`PartitionError` in dev) and by `storage.partition.test.ts`.

### Adding a new storage key
1. Add to `StorageData` interface in `src/types/index.ts`
2. Add a hydrator in `registerHydrators()` and the key to `ALL_KEYS` in `src/lib/storage.ts`
3. Declare its writer in `KEY_OWNER` (`src/lib/storageKeys.ts`) — an undeclared key is forbidden to everyone
4. Add any new mutator to `MUTATOR_KEYS` or `NON_MUTATORS` in `src/lib/storage.ts`
5. Add state + `onChanged` listener in `src/hooks/useTabs.ts`

Steps 3 and 4 are not optional bookkeeping — the partition test fails without them.

**Adding a field to an existing key is different** — existing installs already
hold the old shape. Write a migration in `src/lib/migrations.ts` and bump
`SCHEMA_VERSION`; do NOT default it at the point of read. A default in one read
site works exactly once: the next new field slips through as `undefined` into a
comparison that then never matches, and nothing throws. A test asserts
`SCHEMA_VERSION` equals the highest migration, so forgetting the bump fails the
suite instead of silently skipping the migration.

Days are `dayOf()` in `src/lib/utils.ts` — **local time, never `toISOString()`**,
which is UTC and shifts the day boundary by the user's offset. Going the other
way, parse with `parseDay()`, never `new Date('2026-08-19')`: the short ISO form
parses as UTC midnight and lands on the previous day for anyone west of it.

### Adding a new background operation
1. Add a new variant to the `BgMessage` union in `src/types/index.ts`
2. Handle it in the `chrome.runtime.onMessage` listener in `src/background/index.ts`
3. Call `chrome.runtime.sendMessage(...)` from the popup

### AI providers
Four providers: `anthropic`, `openrouter`, `gemini`, `deepseek`. Each has its own API key field in `Settings` (`anthropicApiKey`, `openrouterApiKey`, `googleApiKey`, `deepseekApiKey`). Key resolution is centralized in `ai.ts`: `getApiKeyFor(provider, settings)` and `getActiveApiKey(settings)` — use these everywhere (popup, hooks, background) instead of re-deriving the key. When adding a provider: extend `AiProvider`, add the key field to `Settings` + `DEFAULT_SETTINGS`, handle it in `getApiKeyFor()` and `callAI()` in `ai.ts`, add it to `PROVIDER_DEFAULTS` + the `<select>` + `keyField` in `App.tsx`, and add its API host to `host_permissions` in `manifest.json`. OpenRouter and DeepSeek share the OpenAI-compatible `callOpenAICompat()` helper.

### Storage keys
`tabs`, `archivedTabs`, `settings`, `lastSync`, `duplicates`, `sessions`, `urlTags`, `tagDefinitions`, `workspaces`, `focusState`, `timeTracking`, `tabNotes`, `closedTabs`.

### Tab lifecycle
Tabs are classified by time since last access (thresholds configurable in Settings):
- **active** — accessed within last 30 min (default)
- **dormant** — 30 min → 48 h (default)
- **forgotten** — older than 48 h (default); `autoArchiveForgotten` setting closes+archives these automatically

The default filter shown on open is `'active'`. `syncAllTabs()` in the background **replaces** `storage.tabs` with a fresh object built from `chrome.tabs.query({})` — this ensures stale/closed tabs never persist across sessions.

### FilterStatus values
`'all' | 'active' | 'dormant' | 'forgotten' | 'archived' | 'workspaces' | 'sessions' | 'stats' | 'closed'`

When `filter === 'archived'` or `filter === 'closed'`, `statusFiltered` must return `[]` (no live tabs) — the special views handle their own data rendering.

### Design system
Dark terminal aesthetic. No UI library. CSS variables in `src/styles/globals.css`. Accent: `#4DFFD2`. Fonts: Syne (UI) + Fragment Mono (data/URLs). All component styles are inline — use the existing `chip()`, `mono`, and `statusColor()` helpers already defined in `App.tsx`.

### Data limits
- `closedTabs` history: capped at 30 entries (`CLOSED_TABS_LIMIT` in `storage.ts`)
- `sessions`: capped at 20 (`SESSION_LIMIT` in `sessionManager.ts`)
- Tab summary page content: first 800 chars of `document.body.innerText`

### Omnibox
`tz` + space searches open and archived tabs from the address bar
(`src/background/omnibox.ts`). It **only reads** — picking an archived result
opens it *without* unarchiving, because the omnibox is a three-keystroke,
eyes-closed path and unarchiving has no undo from there.

`omnibox` is a top-level manifest key, **not a permission** — it adds nothing to
the install warning list.

Suggestion targets are encoded in each suggestion's `content` (`tab:123`,
`arch:<url>`) instead of cached in memory: the service worker can die between
`onInputChanged` and `onInputEntered`.

### Manifest permissions
`tabs`, `storage`, `alarms`, `scripting`, `windows`, `notifications`, `contextMenus`.

`host_permissions` holds only the four AI API hosts. `<all_urls>` is in
`optional_host_permissions` and is requested at use time from `lib/permissions.ts`
— Focus asks only for its distraction origins, summaries ask for the broad scope.
`chrome.permissions.request()` needs a user gesture, so it can only be called
from the popup, never from the background. Commands: `archive-current-tab` (Ctrl+Shift+X). Context menus are created in `setupContextMenus()` called on `onInstalled`.
