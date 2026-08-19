import { describe, expect, it, vi } from 'vitest';
import { createTracker, creditableSeconds,
  creditableSlices,
  totalSecondsToday, GRACE_MS, isGapped } from './timerTracker';
import type { ActiveSession } from '../types';

const MIN = 60_000;

describe('isGapped', () => {
  it('trusts a watermark within grace (heartbeat, or a throttled alarm)', () => {
    expect(isGapped(10 * MIN, 10 * MIN - 30_000)).toBe(false);  // tick 30s ago
    expect(isGapped(10 * MIN, 10 * MIN - 2.5 * MIN)).toBe(false); // throttled alarm
  });

  it('flags a stale watermark as a liveness gap', () => {
    expect(isGapped(10 * MIN, 10 * MIN - 4 * MIN)).toBe(true);
    expect(isGapped(8 * 60 * MIN, 5 * MIN)).toBe(true); // overnight sleep
  });

  it('treats a fresh install (no watermark) as gapped', () => {
    expect(isGapped(Date.now(), 0)).toBe(true);
  });
});

describe('creditableSeconds', () => {
  it('credits a long live session in full — a film is not truncated', () => {
    expect(creditableSeconds(0, 120 * MIN)).toBe(120 * 60);
  });

  it('credits only up to the last proven instant across a sleep', () => {
    const startedAt = 0;
    const lastSeenAt = 5 * MIN;              // alarm stopped firing here
    expect(creditableSeconds(startedAt, lastSeenAt + GRACE_MS)).toBe(8 * 60); // 5min + grace
  });

  it('never returns negative time when the clock jumps backwards', () => {
    expect(creditableSeconds(10 * MIN, 5 * MIN)).toBe(0);
  });

  it('caps corrupt data at the 8h ceiling', () => {
    expect(creditableSeconds(0, 40 * 60 * MIN)).toBe(8 * 60 * 60);
  });

  it('drops sub-second sessions', () => {
    expect(creditableSeconds(0, 400)).toBe(0);
  });
});

// ─── The state machine ───────────────────────────────────────────────────────
//
// Zero chrome.* mocks: createTracker takes its I/O by parameter, so the whole
// machine runs against a plain object and a fake clock. If a test here needed
// to mock Chrome, the function would be doing I/O that isn't its job.

const GITHUB = { tabId: 1, url: 'https://github.com/tz', domain: 'github.com' };
const YOUTUBE = { tabId: 1, url: 'https://youtube.com/watch', domain: 'youtube.com' };
const T0 = 1_700_000_000_000;

function harness() {
  let clock = T0;
  const state: { activeSession: ActiveSession | null; lastSeenAt: number } = {
    activeSession: null,
    lastSeenAt: 0,
  };
  const credited: Array<{ domain: string; seconds: number }> = [];
  const calls = { readState: 0, writeLastSeen: 0 };
  let stall: Promise<void> | null = null;
  // Mirrors the real credit wiring in background/index.ts: seconds are derived
  // from the session it is handed, never from ambient state.
  let credit = async (session: ActiveSession, endsAt: number) => {
    const seconds = creditableSeconds(session.startedAt, endsAt);
    if (seconds >= 1) credited.push({ domain: session.domain, seconds });
  };

  const tracker = createTracker({
    now: () => clock,
    readState: async () => {
      calls.readState++;
      const snapshot = { ...state };   // a copy: the tracker owns no state
      if (stall) { const s = stall; stall = null; await s; }
      return snapshot;                 // read before the pause, delivered after — like a slow storage.get
    },
    writeSession: async (s) => { state.activeSession = s; },
    writeLastSeen: async (at) => { calls.writeLastSeen++; state.lastSeenAt = at; },
    credit: (s, e) => credit(s, e),
  });

  return {
    tracker,
    state,
    credited,
    calls,
    now: () => clock,
    tick: (ms: number) => { clock += ms; },
    breakCredit: (fn: typeof credit) => { credit = fn; },
    /** Freezes the next readState mid-flight. Returns the release. */
    stallNextRead: () => {
      let release = () => {};
      stall = new Promise<void>((r) => { release = r; });
      return release;
    },
    total: () => credited.reduce((sum, c) => sum + c.seconds, 0),
  };
}

describe('creditableSlices', () => {
  // Medianoche LOCAL del 2026-08-19. Fase 3: el día pasó de UTC a hora local,
  // así que el corte es el del reloj del usuario y no el de Greenwich. El test
  // no fija un huso: construye la medianoche local de quien lo corra.
  const midnight = new Date(2026, 7, 19).getTime();

  it('deja una sesión de un solo día en un solo trozo', () => {
    const start = midnight + 10 * 3600_000; // 10:00 UTC
    expect(creditableSlices(start, start + 1800_000)).toEqual([
      { date: '2026-08-19', seconds: 1800 },
    ]);
  });

  it('parte la que cruza la medianoche y acredita cada lado a su día', () => {
    const start = midnight - 600_000;          // 23:50 del 18
    const end = midnight + 600_000;            // 00:10 del 19
    expect(creditableSlices(start, end)).toEqual([
      { date: '2026-08-18', seconds: 600 },
      { date: '2026-08-19', seconds: 600 },
    ]);
  });

  it('no pierde ni inventa tiempo al partir', () => {
    const start = midnight - 3600_000;
    const end = midnight + 7200_000;
    const total = creditableSlices(start, end).reduce((a, s) => a + s.seconds, 0);
    expect(total).toBe(creditableSeconds(start, end));
  });

  it('un tramo que arranca justo en la medianoche no genera un trozo vacío', () => {
    const slices = creditableSlices(midnight, midnight + 60_000);
    expect(slices).toEqual([{ date: '2026-08-19', seconds: 60 }]);
  });

  it('el cap de 8h recorta por el principio: se acredita la cola, no la cabeza', () => {
    const end = midnight + 3600_000;           // 01:00 del 19
    const start = end - 20 * 3600_000;         // 20h antes, muy por encima del cap
    const slices = creditableSlices(start, end);
    // 8h hacia atrás desde las 01:00 → 7h el día 18, 1h el 19.
    expect(slices).toEqual([
      { date: '2026-08-18', seconds: 7 * 3600 },
      { date: '2026-08-19', seconds: 3600 },
    ]);
  });

  it('descarta un tramo invertido o sub-segundo', () => {
    expect(creditableSlices(midnight + 1000, midnight)).toEqual([]);
    expect(creditableSlices(midnight, midnight + 500)).toEqual([]);
  });
});

describe('createTracker', () => {
  it('1 — a stable session survives 45 heartbeats without restarting its clock', async () => {
    const h = harness();
    await h.tracker.reconcile(GITHUB);
    const startedAt = h.state.activeSession!.startedAt;

    for (let i = 0; i < 45; i++) {
      h.tick(MIN);
      await h.tracker.reconcile(GITHUB);
      // Bug A: a heartbeat that rewrites startedAt drops the minute it just
      // measured, every minute, forever.
      expect(h.state.activeSession!.startedAt).toBe(startedAt);
      expect(h.credited).toHaveLength(0); // nothing is credited mid-session
    }

    await h.tracker.reconcile(null);
    expect(h.credited).toEqual([{ domain: 'github.com', seconds: 45 * 60 }]);
  });

  it('2 — an 8h sleep credits up to the last proven instant, not the wall clock', async () => {
    const h = harness();
    await h.tracker.reconcile(GITHUB);
    h.tick(MIN);
    await h.tracker.reconcile(GITHUB);       // last heartbeat before the lid closes

    h.tick(8 * 60 * MIN);
    await h.tracker.reconcile(YOUTUBE);

    // 1 min lived + 3 min of grace. The 8h pit is not creditable.
    expect(h.credited).toEqual([{ domain: 'github.com', seconds: 60 + GRACE_MS / 1000 }]);
    expect(h.state.activeSession).toEqual({ ...YOUTUBE, startedAt: h.now() });
  });

  it('3 — a throttled heartbeat loses the gap but keeps accruing to the same domain', async () => {
    const h = harness();
    await h.tracker.reconcile(GITHUB);

    h.tick(4 * MIN);                  // alarm throttled past the grace window
    await h.tracker.reconcile(GITHUB);
    h.tick(MIN);
    await h.tracker.reconcile(null);

    // The property worth pinning: the gap branch splits the session and drops
    // the unproven minute, then self-heals — it does not lose the whole session
    // and does not misfile the remainder somewhere else.
    expect(h.credited).toHaveLength(2);
    expect(h.credited.every((c) => c.domain === 'github.com')).toBe(true);
    expect(h.total()).toBe(4 * 60);   // 5 min of wall clock, 1 min unproven
  });

  it('4 — navigating the same tab credits the domain that was actually on screen', async () => {
    const h = harness();
    await h.tracker.reconcile(GITHUB);
    h.tick(2 * MIN);
    await h.tracker.reconcile(YOUTUBE);   // same tabId, new URL

    expect(h.credited).toEqual([{ domain: 'github.com', seconds: 120 }]);
    expect(h.credited.some((c) => c.domain === 'youtube.com')).toBe(false);
  });

  it('5 — two events firing together credit the session once', async () => {
    const h = harness();
    await h.tracker.reconcile(GITHUB);
    h.tick(MIN);

    // onRemoved and onActivated, back to back: inside the window they collapse
    // into one pass, and the later caller's view of the browser wins.
    await Promise.all([h.tracker.reconcile(null), h.tracker.reconcile(YOUTUBE)]);

    expect(h.credited).toEqual([{ domain: 'github.com', seconds: 60 }]);
    expect(h.state.activeSession).toEqual({ ...YOUTUBE, startedAt: h.now() });
  });

  it('5b — an event arriving mid-flight waits its turn instead of double-crediting', async () => {
    const h = harness();
    await h.tracker.reconcile(GITHUB);
    h.tick(MIN);

    // Coalescing cannot cover this one: the first reconcile already started, so
    // the second gets a link of its own. Only the queue stops both from reading
    // prev=github and crediting the same minute twice.
    const release = h.stallNextRead();
    const first = h.tracker.reconcile(null);
    await new Promise((r) => setTimeout(r, 0));   // it is inside run() now
    const second = h.tracker.reconcile(YOUTUBE);
    release();
    await Promise.all([first, second]);

    expect(h.credited).toEqual([{ domain: 'github.com', seconds: 60 }]);
    expect(h.state.activeSession).toEqual({ ...YOUTUBE, startedAt: h.now() });
  });

  it('6 — a failing credit does not poison the queue', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const h = harness();
    await h.tracker.reconcile(GITHUB);
    h.tick(MIN);

    h.breakCredit(async () => { throw new Error('storage.set exploded'); });
    await expect(h.tracker.reconcile(null)).resolves.toBeUndefined();
    expect(h.credited).toHaveLength(0);
    expect(errors).toHaveBeenCalled();

    h.breakCredit(async (s, endsAt) => {
      h.credited.push({ domain: s.domain, seconds: creditableSeconds(s.startedAt, endsAt) });
    });
    await h.tracker.reconcile(GITHUB);
    h.tick(MIN);
    await h.tracker.reconcile(null);

    expect(h.credited).toEqual([{ domain: 'github.com', seconds: 60 }]);
    errors.mockRestore();
  });

  it('8 — 100 events racing collapse into a single pass', async () => {
    const h = harness();
    await h.tracker.reconcile(GITHUB);
    h.calls.readState = 0;
    h.calls.writeLastSeen = 0;
    h.tick(MIN);

    // A burst of onActivated/onUpdated/onFocusChanged inside one tick. They all
    // describe the same final browser state, so 99 of them are pure I/O.
    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        h.tracker.reconcile(i === 99 ? YOUTUBE : GITHUB)
      )
    );

    expect(h.calls.readState).toBe(1);
    expect(h.calls.writeLastSeen).toBe(1);
    // Coalesced execution, NOT coalesced credit: the session that was open
    // still gets its minute.
    expect(h.credited).toEqual([{ domain: 'github.com', seconds: 60 }]);
    expect(h.state.activeSession).toEqual({ ...YOUTUBE, startedAt: h.now() });
  });

  it('7 — a fresh install credits nothing and just starts the clock', async () => {
    const h = harness();
    await h.tracker.reconcile(GITHUB);   // lastSeenAt is still 0

    expect(h.credited).toHaveLength(0);
    expect(h.state.activeSession).toEqual({ ...GITHUB, startedAt: T0 });
    expect(h.state.lastSeenAt).toBe(T0);
  });
});

describe('totalSecondsToday', () => {
  const hoy = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const today = `${hoy.getFullYear()}-${pad(hoy.getMonth() + 1)}-${pad(hoy.getDate())}`;

  it('suma TODOS los dominios de hoy, no sólo los del top 5', () => {
    // El bug que arregla: el encabezado de StatsView sumaba el top 5 y el badge
    // sumaba todo, así que con seis dominios mostraban números distintos.
    const entries = Array.from({ length: 8 }, (_, i) => ({
      domain: `d${i}.test`, seconds: 100, date: today,
    }));
    expect(totalSecondsToday(entries)).toBe(800);
  });

  it('ignora los días que no son hoy', () => {
    expect(totalSecondsToday([
      { domain: 'a.test', seconds: 60, date: today },
      { domain: 'b.test', seconds: 999, date: '2020-01-01' },
    ])).toBe(60);
  });

  it('agrupa las entradas repetidas del mismo dominio', () => {
    expect(totalSecondsToday([
      { domain: 'a.test', seconds: 30, date: today },
      { domain: 'a.test', seconds: 45, date: today },
    ])).toBe(75);
  });

  it('sin datos da 0', () => {
    expect(totalSecondsToday([])).toBe(0);
  });
});
