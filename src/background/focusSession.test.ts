import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FocusState } from '../types';

// In-memory storage with a real await between read and write — that gap is
// exactly where two concurrent teardowns used to interleave.
let focusState: FocusState | null = null;
vi.mock('../lib/storage', () => ({
  readKey: async () => { await Promise.resolve(); return focusState; },
  saveFocusState: async (f: FocusState | null) => { await Promise.resolve(); focusState = f; },
}));

const { endFocusSession, ENDING_STALE_MS } = await import('../background/focusSession');

const created: string[] = [];
/** Index at which chrome.tabs.create throws — stands in for the worker being killed. */
let failAt = -1;
vi.stubGlobal('chrome', {
  tabs: {
    create: ({ url }: { url: string }) => {
      if (created.length === failAt) throw new Error('worker gone');
      created.push(url);
      return Promise.resolve({});
    },
    query: () => Promise.resolve([]),
  },
  scripting: { executeScript: () => Promise.resolve([]) },
  alarms: { clear: () => undefined },
  notifications: { create: () => undefined },
});

const session = (savedTabUrls: string[]): FocusState => ({
  active: true,
  phase: 'active',
  allowedUrls: [],
  savedTabUrls,
  startedAt: 0,
  durationMinutes: 25,
  pomodoroEnabled: true,
});

const urls = (n: number) => Array.from({ length: n }, (_, i) => `https://tab${i}.test`);

beforeEach(() => { focusState = session(urls(2)); created.length = 0; failAt = -1; });
afterEach(() => { vi.useRealTimers(); });

describe('endFocusSession', () => {
  it('restores each saved tab exactly once when called twice in parallel', async () => {
    await Promise.all([endFocusSession(), endFocusSession()]);
    expect(created).toEqual(['https://tab0.test', 'https://tab1.test']);
    expect(focusState).toBeNull();
  });

  it('is a no-op once the session is already torn down', async () => {
    await endFocusSession();
    await endFocusSession();
    expect(created).toHaveLength(2);
  });

  it('does not touch a teardown another worker is actively running', async () => {
    focusState = { ...session(urls(2)), phase: 'ending', endingSince: Date.now() };
    await endFocusSession();
    expect(created).toEqual([]);
    expect(focusState.phase).toBe('ending');
  });
});

describe('teardown interrupted mid-restore', () => {
  it('leaves the unrestored tabs in storage and never repeats a committed one', async () => {
    focusState = session(urls(12));
    failAt = 7; // dies during the second batch of 5

    await expect(endFocusSession()).rejects.toThrow('worker gone');

    expect(created).toEqual(urls(12).slice(0, 7));
    // Only the first full batch was committed, so tabs 5..11 are still owed.
    expect(focusState?.savedTabUrls).toEqual(urls(12).slice(5));
    expect(focusState?.phase).toBe('ending');
  });

  it('resumes the restore once the abandoned teardown goes stale', async () => {
    focusState = session(urls(12));
    failAt = 7;
    await expect(endFocusSession()).rejects.toThrow('worker gone');

    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + ENDING_STALE_MS + 1);
    failAt = -1;
    created.length = 0;

    await endFocusSession();

    expect(created).toEqual(urls(12).slice(5)); // finishes the job instead of losing it
    expect(focusState).toBeNull();
  });

  it('repeats at most one batch — the tabs it created but never committed', async () => {
    focusState = session(urls(12));
    failAt = 7;
    await expect(endFocusSession()).rejects.toThrow('worker gone');

    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + ENDING_STALE_MS + 1);
    failAt = -1;
    await endFocusSession();

    const count = (u: string) => created.filter((c) => c === u).length;
    expect(count('https://tab4.test')).toBe(1); // committed before the crash
    expect(count('https://tab5.test')).toBe(2); // created, not yet committed
    expect(count('https://tab7.test')).toBe(1); // never created before the crash
  });

  it('releases a session abandoned with nothing left to restore', async () => {
    focusState = { ...session([]), phase: 'ending', endingSince: Date.now() - ENDING_STALE_MS - 1 };
    await endFocusSession();
    expect(created).toEqual([]);
    expect(focusState).toBeNull();
  });
});
