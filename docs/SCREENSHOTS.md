# Capture list

Four screenshots for the README. Same browser profile for all four so the tab
list looks consistent.

**Setup that applies to every capture.** Seed the profile with ~35–45 tabs whose
titles read like real work, not `Untitled` or `New Tab`: a few GitHub repos and
PRs, two or three Stack Overflow questions, MDN pages, a Google Doc, plus a
handful of distractions (YouTube, Reddit, X). Mixed ages matter — leave the
browser running for a while, or open some tabs and revisit others, so the list
shows `active`, `dormant` and `forgotten` at the same time. A list where
everything says `just now` shows nothing about what the extension does.

Use the dark OS theme, and crop to the panel plus a sliver of the page behind it
so the reader can tell it is a side panel and not a popup.

---

## 1 · Side panel, wide layout — `docs/panel-wide.png`

**The point:** the two-column layout and the rail, which is why the whole side
panel migration happened.

Drag the panel to roughly 700–760px so the rail is comfortably visible. Make sure
all three rail sections have real content:

- **Focus %** — needs a mix of productive and distraction tabs open so the number
  is not 100%. Something in the 60–80% range reads better than either extreme,
  and shows the `(tabs, no tiempo)` label doing its job right above the time
  breakdown.
- **Duplicates** — open the same URL twice in two windows (a GitHub PR works
  well) so the section appears with at least one group.
- **Today** — needs real tracked time, so browse normally for 20–30 minutes
  before capturing. Four or five domains with different durations. If it is empty
  the section shows its explanatory text instead, which is not what this shot is
  for.

Filter on `OPEN`, no search query, no modal open. Have a couple of tabs carrying
tags so the coloured chips show in the rows.

---

## 2 · Focus overlay — `docs/focus-overlay.png`

**The point:** blocking is a full-page overlay over the real site, and the timer
is running.

1. Add `youtube.com` to your distraction sites.
2. Open a YouTube video and let it play for a few seconds, so the page behind is
   obviously a video and not a blank frame.
3. Start Focus **with the pomodoro checkbox on**, 25 minutes, selecting a couple
   of work tabs to keep.
4. Navigate to the YouTube tab. Capture once the countdown shows something other
   than `25m` — around `23m` or `24m` proves the timer is live.

Capture the full browser window, not just the overlay: the value of the shot is
that the YouTube chrome is visible around and behind it. Grant the site
permission first, so the prompt is not in frame.

---

## 3 · Stats view — `docs/stats.png`

**The point:** the daily bars are split by classification and the weekday labels
are correct.

Needs several days of data, so this is the one to capture last. Three or four
days minimum, with visibly different heights and all three colours present in at
least one bar — a day that is only neutral tells the reader nothing.

Filter on `STATS`. Frame so that both the `HOY` total with its top-5 domain bars
and the seven-day chart with its total are in shot. Panel at normal width
(~420px) is fine here; this view does not need the rail.

---

## 4 · Omnibox — `docs/omnibox.png`

**The point:** open and archived results in the same dropdown, and the archived
label saying it stays archived.

1. Archive three or four tabs whose titles share a word with tabs you still have
   open — `react` or `docs` works well.
2. Type `tz`, space, then that word.
3. Capture with the dropdown open, before pressing Enter.

The shot needs **both** kinds of row visible: at least two `abierta` and at least
two `archivada · se abre sin desarchivar`. If everything matching is open, archive
one more and retype. Include the default line at the top with the counts — it is
what explains that you are seeing a slice of a larger result set.

Crop to the address bar and dropdown; the page below is not part of the story.
