import type { Settings } from '../types';

/**
 * Optional host permissions, requested at use-time instead of at install.
 *
 * Two scopes on purpose. Focus only needs the distraction list, which prompts
 * with "read your data on youtube.com" — soft enough that the user gets what
 * they are agreeing to. Summaries genuinely need any URL, so they carry the
 * broad prompt and only for the users who turn them on.
 */

/** Match patterns for a distraction site and its subdomains (`*.d` covers `d` too). */
export function distractionOrigins(settings: Settings): string[] {
  return settings.distractionSites
    .map((site) => site.trim().toLowerCase().replace(/^www\./, ''))
    .filter((domain) => domain !== '')
    .map((domain) => `*://*.${domain}/*`);
}

export const SUMMARY_ORIGINS = ['<all_urls>'];

export function hasSummaryPermission(): Promise<boolean> {
  return chrome.permissions.contains({ origins: SUMMARY_ORIGINS }).catch(() => false);
}

export function hasFocusPermission(settings: Settings): Promise<boolean> {
  const origins = distractionOrigins(settings);
  if (origins.length === 0) return Promise.resolve(true); // nothing to block
  return chrome.permissions.contains({ origins }).catch(() => false);
}

/**
 * Ask for the distraction origins. MUST be called from a click handler: Chrome
 * only shows the prompt during a user gesture, and the popup is the only place
 * we have one — the background worker can never ask.
 *
 * Chrome may close the popup while its own dialog is up, which drops whatever
 * came after this call. That is why the caller requests BEFORE acting: a lost
 * click costs a reopen, and the second click finds the permission already
 * granted and goes straight through.
 */
export function requestFocusPermission(settings: Settings): Promise<boolean> {
  const origins = distractionOrigins(settings);
  if (origins.length === 0) return Promise.resolve(true);
  return chrome.permissions.request({ origins }).catch(() => false);
}

/** Ask for <all_urls>. Same gesture rule as above. */
export function requestSummaryPermission(): Promise<boolean> {
  return chrome.permissions.request({ origins: SUMMARY_ORIGINS }).catch(() => false);
}
