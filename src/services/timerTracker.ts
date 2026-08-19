import type { ActiveSession, Settings, TimeEntry } from '../types';
import { getDomain, todayString, formatDuration } from '../lib/utils';
import { classifyDomain } from '../lib/classifier';

export { formatDuration };

/**
 * How stale the liveness watermark may get before we stop believing the browser
 * ran continuously. The heartbeat is 1 min; the extra slack absorbs alarm
 * throttling (battery saver, background windows), whose lag would otherwise
 * shave time off every single session close.
 *
 * Asymmetric on purpose: generous overcounts ≤3 min per sleep (a few a day),
 * tight undercounts the throttle lag on every close (dozens a day).
 */
export const GRACE_MS = 3 * 60_000;

/** Sanity ceiling against corrupt data — not a normal-use mechanism. */
const MAX_SESSION_MS = 8 * 60 * 60 * 1000;

/**
 * True when the browser was NOT provably alive across the whole span — sleep,
 * browser closed, or the worker gone long enough to miss several heartbeats.
 */
export function isGapped(now: number, lastSeenAt: number): boolean {
  return now - lastSeenAt > GRACE_MS;
}

/** Seconds creditable to a session running from `startedAt` to `endsAt`. */
export function creditableSeconds(startedAt: number, endsAt: number): number {
  const delta = Math.min(Math.max(0, endsAt - startedAt), MAX_SESSION_MS);
  return Math.floor(delta / 1000);
}

/**
 * El día al que pertenece un instante, con la MISMA convención que
 * `todayString()`: el corte es la medianoche UTC, no la local. Para un usuario
 * en UTC-3 el día cambia a las 21:00 de su reloj.
 *
 * Se mantiene a propósito. Cambiarlo a hora local reetiquetaría en silencio
 * cada entrada ya guardada y desalinearía `getTodayStats`. Si el día local es
 * lo que se quiere, es un cambio aparte y con migración.
 */
export function dayOf(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/**
 * Parte un tramo acreditable en trozos por día, cada uno con su fecha.
 *
 * Una sesión que cruza la medianoche pertenece a dos días. Acreditarla entera
 * al día de cierre le roba tiempo a uno y se lo regala al otro, y el gráfico
 * diario nace torcido.
 *
 * El cap y el clamp los sigue aplicando `creditableSeconds`: si el tramo pasa
 * el techo, se recorta por el principio y se acredita la cola.
 */
export function creditableSlices(
  startedAt: number,
  endsAt: number,
): Array<{ date: string; seconds: number }> {
  const total = creditableSeconds(startedAt, endsAt);
  if (total < 1) return [];

  const slices: Array<{ date: string; seconds: number }> = [];
  let cursor = endsAt - total * 1000; // arranque efectivo, ya recortado por el cap

  while (cursor < endsAt) {
    const d = new Date(cursor);
    const nextMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
    const sliceEnd = Math.min(nextMidnight, endsAt);
    const seconds = Math.floor((sliceEnd - cursor) / 1000);
    if (seconds > 0) slices.push({ date: dayOf(cursor), seconds });
    cursor = sliceEnd;
  }
  return slices;
}

/** A session without its clock: what a tab *would* be, if we started timing it. */
export type SessionSeed = Omit<ActiveSession, 'startedAt'>;

/**
 * Everything the tracker needs from the outside world. The real one wires
 * chrome.storage + Date.now; the test wires a plain object + a fake clock.
 * Nothing below this line knows chrome.* exists.
 */
export interface TrackerDeps {
  now: () => number;
  readState: () => Promise<{ activeSession: ActiveSession | null; lastSeenAt: number }>;
  writeSession: (session: ActiveSession | null) => Promise<void>;
  writeLastSeen: (at: number) => Promise<void>;
  /** Credits a finished session. Receives it by parameter — never reads it back. */
  credit: (session: ActiveSession, endsAt: number) => Promise<void>;
}

function isSameSession(a: ActiveSession | null, b: SessionSeed | null): boolean {
  if (!a || !b) return !a && !b;
  return a.tabId === b.tabId && a.url === b.url;
}

/**
 * The whole time-attribution state machine. Every browser event funnels into
 * `reconcile(next)`, where `next` is what we *should* be timing right now.
 */
export function createTracker(deps: TrackerDeps) {
  /**
   * Serializes every session mutation. Without it, sibling events (onRemoved +
   * onActivated fire back to back) interleave their read-modify-write on the
   * session and double-credit. Each link catches its own rejection — one throw
   * must not kill every reconcile that follows.
   */
  let queue: Promise<void> = Promise.resolve();

  /** The queued reconcile that has not started yet, if any. */
  let pending: { next: SessionSeed | null; promise: Promise<void> } | null = null;

  // INVARIANTE: el write de la sesión nueva va SIEMPRE antes del credit.
  // Si el worker muere entre las dos, se pierde un tramo. Con el orden
  // inverso se acredita dos veces. Para estadísticas, subcontar es
  // preferible a inflar: un número bajo se nota y se corrige, uno
  // inflado se cree.
  // Aplica a las tres ramas. Cualquier rama nueva también.
  async function run(next: SessionSeed | null): Promise<void> {
    const now = deps.now();
    const { activeSession: prev, lastSeenAt } = await deps.readState();

    if (isGapped(now, lastSeenAt)) {
      // The browser was not continuously alive: sleep, closed, or the worker was
      // gone for a while. The pit is not creditable — cut at the last proven
      // instant. Even if `next` is the SAME session, startedAt restarts here.
      await deps.writeSession(next ? { ...next, startedAt: now } : null);
      if (prev) await deps.credit(prev, lastSeenAt + GRACE_MS);
    } else if (isSameSession(prev, next)) {
      // Continuous liveness proven and the session is intact: credit nothing,
      // and above all do not touch startedAt — that was bug B.
    } else {
      await deps.writeSession(next ? { ...next, startedAt: now } : null);
      if (prev) await deps.credit(prev, now);
    }

    await deps.writeLastSeen(now);
  }

  return {
    /** Resolves when this reconcile's turn in the queue is done. Never rejects. */
    reconcile(next: SessionSeed | null): Promise<void> {
      // Two reconciles racing to start are redundant: whichever runs sees the
      // same final state. Fold the newer one into the pending slot — last write
      // wins, because the later caller read the browser later. Only the
      // execution is coalesced; every session the survivor finds still gets its
      // credit.
      //
      // Sin ventana temporal: pending se limpia cuando el eslabón arranca,
      // así que todo lo que se colapsa nunca abrió sesión. run lee el reloj
      // al ejecutar, no al encolar, así que el tramo entre llamadas le
      // corresponde a la sesión ya abierta y la cobra igual. Una ventana
      // acá no cambiaría ningún crédito.
      // Deja de valer si run pasa a usar el timestamp del evento en vez
      // del de ejecución.
      if (pending) {
        pending.next = next;
        return pending.promise;
      }

      const slot: { next: SessionSeed | null; promise: Promise<void> } = {
        next,
        promise: undefined as unknown as Promise<void>,
      };
      pending = slot;

      slot.promise = queue = queue
        .then(() => {
          if (pending === slot) pending = null; // started: no longer coalescible
          return run(slot.next);
        })
        .catch((err) => console.error('[TabZero] reconcile failed', err));
      return slot.promise;
    },
  };
}

export function accumulateTime(
  entries: TimeEntry[],
  domain: string,
  seconds: number,
  date: string
): TimeEntry[] {
  const existing = entries.find((e) => e.domain === domain && e.date === date);
  if (existing) {
    return entries.map((e) =>
      e.domain === domain && e.date === date
        ? { ...e, seconds: e.seconds + seconds }
        : e
    );
  }
  return [...entries, { domain, seconds, date }];
}

export function purgeOldEntries(entries: TimeEntry[], keepDays = 30): TimeEntry[] {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - keepDays);
  const cutoffStr = cutoff.toISOString().slice(0, 10);
  return entries.filter((e) => e.date >= cutoffStr);
}

export function getTodayStats(entries: TimeEntry[]): Map<string, number> {
  const today = todayString();
  const map = new Map<string, number>();
  for (const e of entries) {
    if (e.date === today) {
      map.set(e.domain, (map.get(e.domain) ?? 0) + e.seconds);
    }
  }
  return map;
}

export function getTopSites(entries: TimeEntry[], limit = 5): Array<{ domain: string; seconds: number }> {
  const stats = getTodayStats(entries);
  return [...stats.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([domain, seconds]) => ({ domain, seconds }));
}

export function getWeeklyStats(entries: TimeEntry[]): Array<{ date: string; productive: number; distraction: number; neutral: number }> {
  const days: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push(d.toISOString().slice(0, 10));
  }
  return days.map((date) => {
    const dayEntries = entries.filter((e) => e.date === date);
    return {
      date,
      productive: 0,
      distraction: 0,
      neutral: dayEntries.reduce((s, e) => s + e.seconds, 0),
    };
  });
}

export function getWeeklyStatsWithClassification(
  entries: TimeEntry[],
  settings: Settings
): Array<{ date: string; productive: number; distraction: number; neutral: number }> {
  const days: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push(d.toISOString().slice(0, 10));
  }
  return days.map((date) => {
    const dayEntries = entries.filter((e) => e.date === date);
    let productive = 0, distraction = 0, neutral = 0;
    for (const e of dayEntries) {
      // e.domain ya es un host, así que entra por classifyDomain y no por
      // classifySite: pasarlo por getDomain otra vez daría '' y todo neutral.
      const type = classifyDomain(e.domain, settings);
      if (type === 'productive') productive += e.seconds;
      else if (type === 'distraction') distraction += e.seconds;
      else neutral += e.seconds;
    }
    return { date, productive, distraction, neutral };
  });
}

export function getDomainSecondsToday(domain: string, entries: TimeEntry[]): number {
  const today = todayString();
  return entries
    .filter((e) => e.domain === domain && e.date === today)
    .reduce((s, e) => s + e.seconds, 0);
}

export function getDomainFromUrl(url: string): string {
  return getDomain(url);
}
