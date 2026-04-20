chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.type === 'GET_PAGE_CONTENT') {
    const content = (document.body?.innerText ?? '').slice(0, 1000);
    sendResponse({ content });
  }
  return true;
});

// ─── Focus Mode overlay ───────────────────────────────────────────────────────

interface FocusStateMinimal {
  active: boolean;
  startedAt: number;
  durationMinutes: number;
  pomodoroEnabled: boolean;
  allowedUrls: string[];
}

async function checkFocusOverlay(): Promise<void> {
  const result = await chrome.storage.local.get(['focusState', 'settings']);
  const focus = result['focusState'] as FocusStateMinimal | null;
  const settings = result['settings'] as { distractionSites?: string[] } | null;

  if (!focus?.active) return;
  if (focus.allowedUrls.includes(location.href)) return;

  const hostname = location.hostname.replace(/^www\./, '');
  const isDistraction = (settings?.distractionSites ?? []).some((s: string) =>
    hostname === s || hostname.endsWith(`.${s}`)
  );
  if (!isDistraction) return;

  injectOverlay(focus);
}

function injectOverlay(focus: FocusStateMinimal): void {
  if (document.getElementById('tz-focus-overlay')) return;

  const elapsed = Math.floor((Date.now() - focus.startedAt) / 60_000);
  const remaining = Math.max(0, focus.durationMinutes - elapsed);

  const overlay = document.createElement('div');
  overlay.id = 'tz-focus-overlay';
  overlay.style.cssText = [
    'position:fixed', 'inset:0', 'z-index:2147483647',
    'background:rgba(10,12,16,0.96)',
    'display:flex', 'flex-direction:column',
    'align-items:center', 'justify-content:center', 'gap:16px',
    'font-family:monospace', 'color:#e8eaf0',
  ].join(';');

  const icon = document.createElement('div');
  icon.textContent = '🎯';
  icon.style.cssText = 'font-size:48px';

  const title = document.createElement('div');
  title.textContent = 'Estás en modo Focus';
  title.style.cssText = 'font-size:20px;font-weight:700;color:#4DFFD2;letter-spacing:0.05em';

  const sub = document.createElement('div');
  sub.style.cssText = 'font-size:13px;color:#8b97b0';
  if (focus.pomodoroEnabled && focus.durationMinutes > 0) {
    sub.textContent = `Te quedan ${remaining} minutos`;
  } else {
    sub.textContent = 'Modo focus activo';
  }

  const btn = document.createElement('button');
  btn.textContent = 'Salir del focus';
  btn.style.cssText = [
    'margin-top:8px', 'padding:8px 20px',
    'background:transparent',
    'border:1px solid #FF4A4A55', 'border-radius:4px',
    'color:#FF4A4A', 'font-family:monospace',
    'font-size:11px', 'letter-spacing:0.08em',
    'cursor:pointer',
  ].join(';');

  btn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'END_FOCUS' });
    overlay.remove();
  });

  overlay.appendChild(icon);
  overlay.appendChild(title);
  overlay.appendChild(sub);
  overlay.appendChild(btn);
  document.body.appendChild(overlay);
}

checkFocusOverlay();
