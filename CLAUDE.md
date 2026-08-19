# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
npm run build        # tsc + vite build → dist/ (load in Chrome)
npm run typecheck    # type-check without emitting
npm run dev          # vite dev server (popup UI only, no Chrome APIs)
```

After any build, reload the extension manually: `chrome://extensions/` → TabZero → ↻.

## Architecture

TabZero is a Chrome Extension (Manifest V3) built with React 18 + Vite + TypeScript (strict).

### Three entry points (defined in `vite.config.ts`)
| Entry | Output | Role |
|---|---|---|
| `popup.html` | `dist/assets/…` | React UI, 400×580px |
| `src/background/index.ts` | `dist/background.js` | Service worker |
| `src/content/index.ts` | `dist/content.js` | Injected into all pages |

`manifest.json` is NOT in `public/` — a custom Vite plugin copies it to `dist/` on build.

### Data flow
- **Background service worker** runs a `tz-sync` alarm every 1 min: reads Chrome tabs API → classifies each tab → assigns workspaces → populates tags → detects duplicates → writes to `chrome.storage.local`.
- **Popup** reads everything from `chrome.storage.local` via `useTabs` hook. It never calls Chrome tabs API directly — it always goes through storage or sends a `BgMessage` to the background worker.
- **Content script** only handles two things: responding to `GET_PAGE_CONTENT` messages, and rendering the Focus Mode overlay.

### Key files
- `src/types/index.ts` — all shared types. `StorageData` is the single source of truth for what lives in storage.
- `src/lib/storage.ts` — all `chrome.storage.local` reads/writes. `DEFAULT_SETTINGS` and `getStorage()` here.
- `src/lib/ai.ts` — routes `generateTabSummary()` and `semanticSearch()` to Anthropic / OpenRouter / Gemini based on `settings.aiProvider`.
- `src/hooks/useTabs.ts` — main React hook. Loads all storage, exposes every operation. Listens to `chrome.storage.onChanged` for reactive updates.
- `src/popup/App.tsx` — entire UI in one file. No CSS classes except utilities; all styling is inline with CSS variables.

### Adding a new storage key
1. Add to `StorageData` interface in `src/types/index.ts`
2. Add default value in `getStorage()` in `src/lib/storage.ts` (also add to `ALL_KEYS` array)
3. Add state + `onChanged` listener in `src/hooks/useTabs.ts`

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

### Manifest permissions
`tabs`, `storage`, `alarms`, `scripting`, `windows`, `notifications`, `contextMenus`. Commands: `archive-current-tab` (Ctrl+Shift+X). Context menus are created in `setupContextMenus()` called on `onInstalled`.
