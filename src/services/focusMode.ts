import type { FocusState } from '../types';
import { readKey, saveFocusState } from '../lib/storage';
import { clearOverlayEverywhere } from '../lib/focusOverlay';

export function focusMinutesRemaining(focusState: FocusState): number {
  const elapsed = Math.floor((Date.now() - focusState.startedAt) / 60_000);
  return Math.max(0, focusState.durationMinutes - elapsed);
}

export function focusElapsedMinutes(focusState: FocusState): number {
  return Math.floor((Date.now() - focusState.startedAt) / 60_000);
}

export function formatFocusTimer(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h > 0) return `${h}h ${m.toString().padStart(2, '0')}m`;
  return `${m}m`;
}

// ─── Session teardown ─────────────────────────────────────────────────────────
// Owner of the timer check is the `tz-focus-tick` alarm only. Teardown is
// idempotent on three levels: an in-flight promise serializes concurrent callers
// inside one worker, the persisted `phase` survives a worker restart, and a
// stale `endingSince` lets the next caller reclaim a teardown that never
// finished — otherwise a worker killed mid-restore leaves Focus stuck in
// 'ending' with no way out.

/** A teardown quiet for this long is assumed dead and can be reclaimed. */
export const ENDING_STALE_MS = 60_000;

/** Tabs restored per storage write. Higher = fewer writes, more repeats on a crash. */
const RESTORE_BATCH = 5;

let ending: Promise<void> | null = null;

export async function checkFocusTimer(): Promise<void> {
  const focusState = await readKey('focusState');
  if (!focusState?.pomodoroEnabled || phaseOf(focusState) !== 'active') return;
  if (focusElapsedMinutes(focusState) >= focusState.durationMinutes) await endFocusSession();
}

export function endFocusSession(): Promise<void> {
  return (ending ??= teardown().finally(() => { ending = null; }));
}

/** An abandoned 'ending' reads as 'active' so teardown can claim and finish it. */
function phaseOf(f: FocusState): 'active' | 'ending' | 'ended' {
  const phase = f.phase ?? 'active';
  if (phase === 'ending' && Date.now() - (f.endingSince ?? 0) > ENDING_STALE_MS) return 'active';
  return phase;
}

async function teardown(): Promise<void> {
  const focusState = await readKey('focusState');
  if (!focusState || phaseOf(focusState) !== 'active') return;

  const resumed = (focusState.phase ?? 'active') === 'ending';
  const claimed: FocusState = { ...focusState, active: false, phase: 'ending', endingSince: Date.now() };
  await saveFocusState(claimed);

  if (resumed) {
    console.warn(
      `[TabZero] focus: teardown abandonado reclamado, ${claimed.savedTabUrls.length} tabs pendientes`
    );
  }

  // Overlays come down before the tabs come back: an allowed tab that is still
  // showing the overlay must not stay stuck behind it once focus is over.
  await clearOverlayEverywhere();

  // Consume as we go: each URL leaves savedTabUrls once it has been restored, so
  // a reclaim resumes where this left off instead of losing or repeating the lot.
  // TODO: a crash inside a batch can repeat up to RESTORE_BATCH-1 tabs —
  // drop RESTORE_BATCH to 1 for exactly-once at the cost of a write per tab.
  let remaining = claimed.savedTabUrls;
  while (remaining.length > 0) {
    const batch = remaining.slice(0, RESTORE_BATCH);
    for (const url of batch) {
      await chrome.tabs.create({ url }).catch(() => undefined);
    }
    remaining = remaining.slice(batch.length);
    await saveFocusState({ ...claimed, endingSince: Date.now(), savedTabUrls: remaining });
  }

  await saveFocusState(null);
  chrome.alarms.clear('tz-focus-tick');

  chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icons/icon48.png',
    title: 'TabZero — Focus terminado',
    message: `Duración: ${claimed.durationMinutes} min. ¡Buen trabajo!`,
  });
}
