import { describe, expect, it } from 'vitest';
import type { FocusState, Settings } from '../types';
import { isSiteBlocked } from './utils';

const focus = (allowedUrls: string[] = []): FocusState => ({
  active: true,
  phase: 'active',
  allowedUrls,
  savedTabUrls: [],
  startedAt: Date.now(),
  durationMinutes: 25,
  pomodoroEnabled: false,
});

const settings = (distractionSites: string[]) =>
  ({ distractionSites } as Settings);

describe('isSiteBlocked', () => {
  const s = settings(['youtube.com', 'reddit.com']);

  it('blocks the exact domain and its subdomains', () => {
    for (const url of [
      'https://youtube.com/watch?v=1',
      'https://www.youtube.com/',
      'https://m.youtube.com/feed',
      'https://music.youtube.com/',
    ]) {
      expect(isSiteBlocked(url, focus(), s), url).toBe(true);
    }
  });

  // The bypass: both of these read as "youtube.com" to a substring or a raw
  // suffix check, and anyone can register them.
  it('does not block lookalike domains', () => {
    for (const url of [
      'https://youtube.com.evil.net/',
      'https://evil-youtube.com/',
      'https://notyoutube.com/',
      'https://youtube.company.io/',
    ]) {
      expect(isSiteBlocked(url, focus(), s), url).toBe(false);
    }
  });

  it('respects allowedUrls, an inactive session, and junk input', () => {
    const url = 'https://youtube.com/watch?v=1';
    expect(isSiteBlocked(url, focus([url]), s)).toBe(false);
    expect(isSiteBlocked(url, { ...focus(), active: false }, s)).toBe(false);
    expect(isSiteBlocked('not-a-url', focus(), s)).toBe(false);
    expect(isSiteBlocked(url, focus(), settings([]))).toBe(false);
    expect(isSiteBlocked(url, focus(), settings(['  YouTube.com  ']))).toBe(true);
    expect(isSiteBlocked(url, focus(), settings(['']))).toBe(false);
  });
});
