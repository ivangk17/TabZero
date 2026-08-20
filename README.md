# TabZero

A Chrome extension (Manifest V3) that keeps a large number of open tabs usable:
it classifies them by how long ago you touched them, archives what you have
forgotten, tracks where your time actually goes, and blocks distractions while
you focus.

Built for people who run 40+ tabs and treat the tab bar as working memory.

> **The interface is in Spanish; this README is in English.** References such as
> *Settings → DATOS*, and the labels in the screenshots, are quoted as they
> appear on screen rather than translated.

---

## Screenshots

<!-- Capture instructions, including what each shot needs to contain to be
     worth including, are in docs/SCREENSHOTS.md -->

| Side panel, wide layout | Focus overlay |
|---|---|
| ![Side panel with the rail](docs/panel-wide.png) | ![Focus overlay over a video](docs/focus-overlay.png) |

| Stats | Omnibox |
|---|---|
| ![Daily and weekly time](docs/stats.png) | ![Address bar search](docs/omnibox.png) |

---

## Features

Everything listed here is wired end to end — UI, handler, logic, persistence.

**Tab lifecycle.** Tabs are classified as `active`, `dormant` or `forgotten`
based on time since last access, with thresholds you set. Forgotten tabs can be
archived automatically. The archive is capped (500 by default) and prunes the
oldest first, warning you before it starts losing anything.

**Duplicate detection.** Exact and near-duplicate groups, with per-group control
over which tab to keep.

**Focus mode.** Closes everything outside the set you pick, then blocks the
distraction sites you configured: a full-page overlay plus `pause()` on every
`<video>` and `<audio>`, injected into every frame so embeds stop too. A `play`
listener re-pauses when a single-page app resumes on route change. Optional
pomodoro timer; when the session ends, the tabs you had come back.

**Time tracking.** Per-domain time, attributed to the tab that was actually on
screen, surviving the service worker being killed. Daily and weekly views split
by productive / distraction / neutral.

**Sessions.** Save the current set of tabs by name, restore or delete later.

**Workspaces.** Group tabs by domain rules and filter the list to one workspace.

**Tags and notes.** Per-URL tags with a colour palette you edit, plus a free-text
note per tab.

**Omnibox search.** Type `tz` + space in the address bar to search open *and*
archived tabs without opening the panel. Picking an archived result opens it
**without unarchiving** — the omnibox is a three-keystroke path and unarchiving
has no undo from there.

**AI summaries** (optional). Per-tab summaries via Anthropic, OpenRouter, Gemini
or DeepSeek. Bring your own key. If the page text cannot be read, no summary is
generated and the tab says why, rather than silently summarising the title.

---

## Install

```bash
npm install
npm run build
```

Then in Chrome: `chrome://extensions/` → enable **Developer mode** → **Load
unpacked** → select the **`dist/`** folder (not the repo root).

Clicking the toolbar icon opens the side panel. Right-clicking it gives you
*Archive this tab*, *End focus mode* and *Sync now*; the first two also have
keyboard shortcuts, listed in the panel under Settings → DATOS.

---

## Architecture

Manifest V3 with two entry points: a service worker and a React side panel.
**The service worker is the only writer of `chrome.storage.local`** — the panel
reads storage directly and sends a message for every mutation, because the side
panel is per-window and two open windows would otherwise be two UI contexts
running read-modify-write on the same keys with no lock between them. There is
no content script: the Focus overlay and page-text extraction are injected on
demand with `chrome.scripting.executeScript`, which is faster than a
`document_idle` content script and does not require `<all_urls>` at install
time. A one-minute alarm reconciles the stored tab state with the browser and
only writes when something actually changed.

---

## Design decisions

Full write-ups, including the alternatives that were rejected and why, are in
[DECISIONS.md](DECISIONS.md). Four examples:

**A liveness watermark instead of a 30-minute session cap.** The obvious fix for
"a night of sleep credited 8h to the last tab" is to cap each session. A cap
fails at both ends: it truncates real long sessions (a 2h film reads as 30 min)
and still inflates the case it was meant to prevent, because it credits the full
cap over a stretch where the browser was not running. A `lastSeenAt` watermark
answers a different question — not *how long could this have run* but *until when
can we prove the browser was alive* — so a film gets its full 2h and a sleep is
cut at the last proven instant.

**Per-site host permissions instead of `<all_urls>`.** `<all_urls>` moved from
required to optional. Focus requests only the distraction origins you configured,
which prompts as "read your data on youtube.com"; summaries carry the broad
prompt and only for users who turn them on. The cost is that
`chrome.permissions.request()` needs a user gesture, so it can only be called
from the panel, never from the worker — and it is called *before* Focus closes
any tabs, since asking afterwards would leave you with no tabs and no blocking if
you decline.

**Writer partition enforced by the test suite, not by convention.** Each storage
key declares its writer. `write()` throws in development when the wrong context
writes, which catches any path but only if that path runs; a source-scanning test
catches the violation when it is written. The test also fails if a new mutator is
added without declaring which keys it writes, so the declaration cannot fall
behind. It was verified by running it red before the fix — and it found two
violations that were not on the list, including one an import alias had been
hiding.

**A resumable Focus teardown.** Restoring saved tabs consumes the list as it
goes, so a worker killed halfway resumes where it stopped instead of losing the
rest or reopening all of them. The lock that prevents a double teardown is
reclaimable via a timestamp: without that, a worker killed mid-teardown would
leave the session stuck forever, tabs never restored and no way to start a new
one — a lock that protects against the wrong thing and deadlocks on the right
one.

---

## Permissions

| Permission | Why |
|---|---|
| `tabs` | Read the tab list, titles and URLs — the data the whole extension operates on |
| `storage` | Persist tabs, archive, settings, sessions, tags, time tracking |
| `alarms` | The one-minute sync and the pomodoro tick; MV3 workers cannot hold timers |
| `scripting` | Inject the Focus overlay and read page text for summaries, on demand |
| `windows` | Focus the right window when jumping to a tab in another one |
| `notifications` | Focus session ended, archive filling up, too many tabs open |
| `contextMenus` | The quick actions on the icon's right-click menu |
| `sidePanel` | The main UI. Adds no install warning — it is a UI permission |
| `omnibox` *(manifest key, not a permission)* | The `tz` address-bar keyword |

**Host permissions.** The four AI API hosts are required, because the worker
fetches them without a user gesture. `<all_urls>` is **optional** and requested
in context: Focus asks only for your distraction sites, summaries ask for the
broad scope. Decline either and the rest of the extension keeps working.

---

## Development

```bash
npm run build       # tsc + vite build → dist/
npm run test        # vitest, 146 tests
npm run deadcode    # knip: unused exports and dependencies
npm run typecheck   # tsc only — not enough on its own, see below
```

A change is validated with `npm run build`, never with `npm run typecheck`:
`typecheck` runs only the first half of the build and passes happily while the
Vite half is broken. Two things no local command covers — the manifest is not
type-checked, and nothing in `src/background/` has test coverage — so loading
`dist/` by hand is part of the loop.

`npm run deadcode` is configured so that **an export whose only consumer is its
own test gets reported**. With knip's defaults, test files count as consumers and
that whole class stays invisible; that is how a function survived for a while
after its last production caller was removed.

More detail for contributors — including the storage layer's rules and what to do
when adding a storage key — is in [CLAUDE.md](CLAUDE.md).

---

## Stack

React 18 · TypeScript (strict) · Vite · Vitest · knip. No UI library; styling is
inline with CSS variables, dark terminal aesthetic.
