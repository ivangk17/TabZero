import { useState, useRef, useEffect, useCallback, useMemo, memo, type CSSProperties } from 'react';
import { useTabs } from '../hooks/useTabs';
import { useNow } from '../hooks/useNow';
import { useRefreshOnFocus } from '../hooks/useRefreshOnFocus';
import { useWideLayout } from '../hooks/useWideLayout';
import { useContextSearch } from '../hooks/useContextSearch';
import { getActiveApiKey, getApiKeyFor } from '../lib/ai';
import { formatLastAccessed, statusColor } from '../lib/classifier';
import { getDomain, formatDuration, matchesAnyDomain, parseDay, todayString } from '../lib/utils';
import { getStorageUsage, type StorageUsage } from '../lib/storage';
import { classifySite, siteTypeColor, calcFocusScore } from '../services/distractionScore';
import { classifyDomain } from '../lib/classifier';
import { findTagDef, TAG_COLORS, createTagDef } from '../services/tagManager';
import { exportSessionAsJson, formatSessionDate } from '../services/sessionManager';
import { createWorkspace, WORKSPACE_COLORS } from '../services/workspaceManager';
import { focusMinutesRemaining, formatFocusTimer } from '../services/focusMode';
import { requestFocusPermission, requestSummaryPermission } from '../lib/permissions';
import {
  getTodayStats,
  getTopSites,
  totalSecondsToday,
  getWeeklyStatsWithClassification,
  getDomainSecondsToday,
} from '../services/timerTracker';
import type {
  ArchivedTab,
  ClosedTab,
  DuplicateGroup,
  FilterStatus,
  FocusState,
  Settings,
  SummaryFailure,
  TimeEntry,
  TabRecord,
  TagDef,
  Workspace,
} from '../types';

// ─── Shared styles ────────────────────────────────────────────────────────────

const mono: CSSProperties = { fontFamily: 'var(--font-mono)' };
const chip = (color: string, active = false): CSSProperties => ({
  fontSize: 8,
  padding: '2px 6px',
  background: active ? `${color}22` : 'transparent',
  border: `1px solid ${active ? color : `${color}55`}`,
  borderRadius: 3,
  color,
  ...mono,
  letterSpacing: '0.05em',
  cursor: 'pointer',
});

// ─── Dot ─────────────────────────────────────────────────────────────────────

function Dot({ status }: { status: string }) {
  const color = statusColor(status as never);
  const isActive = status === 'active';
  return (
    <span style={{
      display: 'inline-block', width: 6, height: 6, borderRadius: '50%',
      backgroundColor: color, flexShrink: 0,
      boxShadow: isActive ? `0 0 6px ${color}` : undefined,
      animation: isActive ? 'activePulse 2s infinite' : undefined,
    }} />
  );
}

// Un resumen sin el texto de la página sería title + URL disfrazado de resumen.
// Cuando no se pudo leer, se dice por qué en vez de inventar uno.
const SUMMARY_ERROR_TEXT: Record<SummaryFailure, string> = {
  'no-permission':    'Sin permiso para leer esta página. Tocá ∑ y aceptá el acceso.',
  'not-injectable':   'Chrome no permite leer esta página, así que no se puede resumir.',
  'injection-failed': 'No se pudo leer el contenido de la página.',
};

// ─── Uso de storage ───────────────────────────────────────────────────────────

const KB = 1024;
function humanBytes(bytes: number): string {
  if (bytes < KB) return `${bytes} B`;
  if (bytes < KB * KB) return `${(bytes / KB).toFixed(1)} KB`;
  return `${(bytes / KB / KB).toFixed(2)} MB`;
}

/** A partir de acá conviene avisar: todavía hay margen para hacer algo. */
const QUOTA_WARN_RATIO = 0.8;

function StorageUsageRow() {
  const [usage, setUsage] = useState<StorageUsage | null>(null);

  const refreshTick = useRefreshOnFocus();

  useEffect(() => {
    // `cancelled` evita el setState sobre un componente ya desmontado cuando el
    // panel se cierra con la lectura en vuelo.
    let cancelled = false;
    getStorageUsage().then((u) => { if (!cancelled) setUsage(u); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [refreshTick]);
  if (!usage) return null;

  const pct = Math.min(100, Math.round(usage.ratio * 100));
  const warn = usage.ratio >= QUOTA_WARN_RATIO;
  const color = warn ? 'var(--forgotten)' : 'var(--accent)';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 10 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>Espacio usado</span>
        <span style={{ fontSize: 9, ...mono, color }}>
          {humanBytes(usage.bytes)} / {humanBytes(usage.quota)} · {pct}%
        </span>
      </div>

      <div style={{ height: 4, background: 'var(--bg-surface)', borderRadius: 2, overflow: 'hidden' }}>
        <div style={{ width: `${Math.max(pct, 1)}%`, height: '100%', background: color, transition: 'width 0.2s' }} />
      </div>

      {warn && (
        <span style={{ fontSize: 9, ...mono, color: 'var(--forgotten)', lineHeight: 1.45 }}>
          Cerca del límite. Cuando se llena, Chrome rechaza las escrituras y se
          pierden datos nuevos. Bajá el tope del archivo o limpiá el historial.
        </span>
      )}

      {/* Desglose: sin esto, "está lleno" no dice qué conviene borrar. */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 2 }}>
        {usage.byKey.filter((k) => k.bytes > 0).slice(0, 4).map((k) => (
          <div key={k.key} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9, ...mono, color: 'var(--text-muted)' }}>
            <span>{k.key}</span>
            <span>{humanBytes(k.bytes)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Riel lateral ─────────────────────────────────────────────────────────────

/** Una sección del riel: título chico y contenido. */
function RailSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <h2 style={{
        fontSize: 9, ...mono, fontWeight: 400, color: 'var(--text-muted)', letterSpacing: '0.1em',
      }}>{title}</h2>
      {children}
    </section>
  );
}

/**
 * El riel derecho, a partir de 640px.
 *
 * Se monta por ANCHO y no por contenido. Un riel que aparece cuando se detecta
 * un duplicado correría la lista justo cuando el usuario iba a clickear: el
 * disparador sería un evento del navegador, no una acción suya. Por eso Foco y
 * Hoy están siempre, y Duplicadas aparece y desaparece adentro — movimiento
 * local, sin reflow de la lista.
 */
function SideRail({ focusScore, duplicates, allTabs, onCloseDups, timeTracking, settings }: {
  focusScore: number;
  duplicates: DuplicateGroup[];
  allTabs: TabRecord[];
  onCloseDups: (keepId: number, closeIds: number[]) => void;
  timeTracking: TimeEntry[];
  settings: Settings | null;
}) {
  const top = getTopSites(timeTracking, 5);
  const totalToday = totalSecondsToday(timeTracking);
  const dupCount = duplicates.reduce((sum, g) => sum + g.tabIds.length - 1, 0);

  return (
    <aside style={{
      width: 280, flexShrink: 1, minWidth: 200, overflowY: 'auto',
      borderLeft: '1px solid var(--border)', background: 'var(--bg-surface)',
      padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 16,
    }}>
      <RailSection title="FOCO">
        <div style={{ height: 4, background: 'var(--bg-elevated)', borderRadius: 2, overflow: 'hidden' }}>
          <div style={{
            height: '100%', width: `${focusScore}%`,
            background: focusScore > 70 ? '#4AFF7A' : focusScore > 40 ? '#FF9500' : '#FF4A4A',
            transition: 'width 0.5s, background 0.5s',
          }} />
        </div>
        {/* El (tabs) importa MÁS acá que en el footer: justo abajo está el
            desglose por tiempo, y sin el rótulo los dos números se leen como si
            midieran lo mismo. Ver DECISIONS.md. */}
        <span style={{ fontSize: 9, ...mono, color: 'var(--text-secondary)' }}>
          {focusScore}% de tus pestañas abiertas <span style={{ color: 'var(--text-muted)' }}>(tabs, no tiempo)</span>
        </span>
      </RailSection>

      {dupCount > 0 && (
        <RailSection title={`DUPLICADAS · ${dupCount}`}>
          <DuplicateList groups={duplicates} allTabs={allTabs} onCloseDups={onCloseDups} />
        </RailSection>
      )}

      <RailSection title="HOY">
        {totalToday === 0 ? (
          // Estado vacío con el mecanismo, no un guion. Si a las 9 de la mañana
          // la sección se ocultara, el usuario nunca aprendería que existe.
          <span style={{ fontSize: 9, color: 'var(--text-muted)', lineHeight: 1.5 }}>
            Sin tiempo registrado todavía. El conteo arranca cuando cambiás de pestaña.
          </span>
        ) : (
          <>
            <span style={{ fontSize: 11, ...mono, color: 'var(--accent)' }}>
              {formatDuration(totalToday)}
            </span>
            {top.map(({ domain, seconds }) => {
              const type = settings ? classifyDomain(domain, settings) : 'neutral';
              const color = type === 'productive' ? '#4AFF7A' : type === 'distraction' ? '#FF4A4A' : 'var(--dormant)';
              return (
                <div key={domain} style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                  <span style={{ width: 5, height: 5, borderRadius: '50%', background: color, flexShrink: 0 }} />
                  <span className="truncate" style={{ fontSize: 10, color: 'var(--text-secondary)', flex: 1, minWidth: 0 }}>
                    {domain}
                  </span>
                  <span style={{ fontSize: 9, ...mono, color: 'var(--text-muted)' }}>
                    {formatDuration(seconds)}
                  </span>
                </div>
              );
            })}
          </>
        )}
      </RailSection>
    </aside>
  );
}

// ─── Contador de Focus ────────────────────────────────────────────────────────

/**
 * El contador de Focus, con su propio tick de 1 segundo.
 *
 * Vive en un componente propio por una sola razón: el `setState` del tick tiene
 * que estar acá adentro. Cuando el intervalo colgaba de `App`, cada segundo
 * re-renderizaba el árbol entero —header, filtros y la lista completa de
 * pestañas— para cambiar dos dígitos. En un popup que vivía segundos daba lo
 * mismo; en un panel abierto una hora son 3600 renders de toda la UI.
 *
 * No recibe los minutos calculados: recibe el `focusState` y los calcula. Si le
 * pasáramos el número ya hecho, quien lo calcula volvería a ser `App` y el
 * re-render volvería a subir.
 */
function FocusCountdown({ focusState, suffix = '' }: {
  focusState: FocusState;
  suffix?: string;
}) {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!focusState.pomodoroEnabled) return;
    const id = setInterval(() => setTick((n) => n + 1), 1_000);
    return () => clearInterval(id);
  }, [focusState.pomodoroEnabled]);

  if (!focusState.pomodoroEnabled) return <>🎯</>;
  return <>{formatFocusTimer(focusMinutesRemaining(focusState))}{suffix}</>;
}

// ─── Atajos de teclado ────────────────────────────────────────────────────────

/**
 * Las acciones rápidas viven en atajos y en el menú del ícono; el panel es el
 * único lugar donde el usuario está mirando, así que acá se enteran de que
 * existen.
 *
 * Se leen con chrome.commands.getAll() y no se hardcodean por dos razones: el
 * usuario puede reasignarlas, y si Chrome no pudo asignar una tecla sugerida
 * —porque choca con algo que ya usa— la lista lo muestra vacío en vez de
 * mentir con la combinación que pedimos en el manifest.
 */
function ShortcutsRow() {
  const [commands, setCommands] = useState<chrome.commands.Command[]>([]);

  const refreshTick = useRefreshOnFocus();

  useEffect(() => {
    let cancelled = false;
    chrome.commands.getAll()
      .then((c) => { if (!cancelled) setCommands(c); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [refreshTick]);

  if (commands.length === 0) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ fontSize: 9, ...mono, color: 'var(--text-muted)', letterSpacing: '0.08em' }}>
        ATAJOS DE TECLADO
      </div>

      {commands.map((c) => (
        <div key={c.name} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
          <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>{c.description || c.name}</span>
          <span style={{
            fontSize: 9, ...mono, whiteSpace: 'nowrap',
            color: c.shortcut ? 'var(--accent)' : 'var(--text-muted)',
          }}>
            {c.shortcut || 'sin asignar'}
          </span>
        </div>
      ))}

      <span style={{ fontSize: 9, color: 'var(--text-muted)', lineHeight: 1.45 }}>
        Las mismas acciones están en el menú del ícono de TabZero, con click derecho.
      </span>

      {/* chrome:// no se puede abrir desde un <a>: hay que pedirlo por la API. */}
      <button
        onClick={() => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })}
        style={{ ...chip('var(--text-secondary)'), alignSelf: 'flex-start', padding: '4px 8px' }}>
        Configurar atajos
      </button>
    </div>
  );
}

// ─── Badge (filter bar) ───────────────────────────────────────────────────────

function Badge({ label, color, active, count, onClick }: {
  label: string; color: string; active: boolean; count: number | string; onClick: () => void;
}) {
  return (
    <button onClick={onClick} style={{
      padding: '5px 8px', fontSize: 9, ...mono,
      letterSpacing: '0.08em', fontWeight: active ? 700 : 400,
      color: active ? color : 'var(--text-muted)',
      background: 'transparent', border: 'none',
      borderBottom: `2px solid ${active ? color : 'transparent'}`,
      marginBottom: -1, cursor: 'pointer',
      transition: 'color 0.15s, border-color 0.15s', whiteSpace: 'nowrap',
      display: 'flex', alignItems: 'center', gap: 4,
    }}>
      {label}
      <span style={{
        fontSize: 8, padding: '1px 3px', borderRadius: 3,
        background: active ? `${color}1A` : 'transparent',
        color: active ? color : 'var(--text-muted)',
      }}>{count}</span>
    </button>
  );
}

// ─── ActionChip ───────────────────────────────────────────────────────────────

function ActionChip({ label, color, onClick }: { label: string; color: string; onClick: () => void }) {
  return (
    <button
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      style={chip(color)}
      onMouseEnter={(e) => {
        (e.currentTarget as HTMLButtonElement).style.background = `${color}18`;
        (e.currentTarget as HTMLButtonElement).style.borderColor = color;
      }}
      onMouseLeave={(e) => {
        (e.currentTarget as HTMLButtonElement).style.background = 'transparent';
        (e.currentTarget as HTMLButtonElement).style.borderColor = `${color}55`;
      }}
    >{label}</button>
  );
}

// ─── Tag badge ────────────────────────────────────────────────────────────────

function TagBadge({ tag, onRemove }: { tag: TagDef; onRemove?: () => void }) {
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 3,
      fontSize: 8, padding: '1px 5px', borderRadius: 10,
      background: `${tag.color}18`, border: `1px solid ${tag.color}44`,
      color: tag.color, ...mono,
    }}>
      {tag.name}
      {onRemove && (
        <span
          onClick={(e) => { e.stopPropagation(); onRemove(); }}
          style={{ cursor: 'pointer', opacity: 0.7, lineHeight: 1 }}
        >×</span>
      )}
    </span>
  );
}

// ─── Tag dropdown ─────────────────────────────────────────────────────────────

function TagDropdown({ url, urlTags, tagDefinitions, onToggle, onClose }: {
  url: string;
  urlTags: Record<string, string[]>;
  tagDefinitions: TagDef[];
  onToggle: (tagId: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const currentTags = urlTags[url] ?? [];

  useEffect(() => {
    function handler(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [onClose]);

  return (
    <div ref={ref} style={{
      position: 'absolute', right: 0, top: '100%', zIndex: 100,
      background: 'var(--bg-elevated)', border: '1px solid var(--border)',
      borderRadius: 'var(--radius)', padding: 8, minWidth: 140,
      display: 'flex', flexDirection: 'column', gap: 4,
      boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
    }}>
      {tagDefinitions.map((t) => {
        const active = currentTags.includes(t.id);
        return (
          <button key={t.id} onClick={() => onToggle(t.id)} style={{
            display: 'flex', alignItems: 'center', gap: 6,
            padding: '3px 6px', background: active ? `${t.color}18` : 'transparent',
            border: 'none', borderRadius: 3, cursor: 'pointer',
            color: active ? t.color : 'var(--text-secondary)', fontSize: 10, ...mono,
            textAlign: 'left',
          }}>
            <span style={{
              width: 8, height: 8, borderRadius: '50%',
              background: t.color, flexShrink: 0,
            }} />
            {t.name}
            {active && <span style={{ marginLeft: 'auto', fontSize: 9 }}>✓</span>}
          </button>
        );
      })}
    </div>
  );
}

// ─── Tab card ─────────────────────────────────────────────────────────────────

const TabCard = memo(function TabCard({ tab, now, onFocus, onArchive, onSummarize, hasSummaryEnabled,
  urlTags, tagDefinitions, onToggleTag, settings, secondsToday,
  note, onSaveNote, selected, onSelect, selectionMode }: {
  // `now` es la única prop que existe para invalidar el memo: sin ella la
  // tarjeta nunca se vuelve a renderizar y su "5m ago" queda congelado.
  tab: TabRecord; now: number; onFocus: () => void; onArchive: () => void;
  onSummarize: () => void; hasSummaryEnabled: boolean;
  urlTags: Record<string, string[]>; tagDefinitions: TagDef[];
  onToggleTag: (tagId: string) => void; settings: Settings | null;
  secondsToday: number;
  note: string; onSaveNote: (note: string) => void;
  selected: boolean; onSelect: () => void; selectionMode: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const [showTags, setShowTags] = useState(false);
  const [showNote, setShowNote] = useState(false);
  const [noteInput, setNoteInput] = useState(note);
  const tabTags = urlTags[tab.url] ?? tab.tags;
  const siteType = useMemo(() => settings ? classifySite(tab.url, settings) : 'neutral', [tab.url, settings]);
  const siteColor = siteTypeColor(siteType);

  return (
    <div
      style={{
        display: 'flex', alignItems: 'flex-start', gap: 10,
        padding: '9px 14px', borderBottom: '1px solid var(--border)',
        background: selected ? 'var(--accent-dim)' : hovered ? 'var(--bg-hover)' : 'transparent',
        cursor: 'pointer', transition: 'background 0.12s',
        animation: 'fadeSlide 0.18s ease both', position: 'relative',
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => { setHovered(false); }}
    >
      {selectionMode && (
        <div style={{ paddingTop: 5, flexShrink: 0 }}>
          <input type="checkbox" checked={selected} onChange={onSelect}
            onClick={(e) => e.stopPropagation()}
            style={{ width: 11, height: 11, accentColor: 'var(--accent)' }} />
        </div>
      )}
      {/* Favicon + site type indicator */}
      <div style={{ paddingTop: 3, flexShrink: 0, position: 'relative' }}>
        {tab.favIconUrl ? (
          <img src={tab.favIconUrl} width={12} height={12}
            style={{ borderRadius: 2, display: 'block', opacity: 0.85 }}
            onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
          />
        ) : (
          <Dot status={tab.status} />
        )}
        {siteColor !== 'transparent' && (
          <span style={{
            position: 'absolute', bottom: -1, right: -2,
            width: 4, height: 4, borderRadius: '50%',
            background: siteColor,
          }} />
        )}
      </div>

      <div style={{ flex: 1, minWidth: 0 }}>
        <div onClick={onFocus} title={tab.title} style={{
          fontSize: 12, fontWeight: 600, color: 'var(--text-primary)',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          marginBottom: 2, cursor: 'pointer',
        }}>{tab.title || 'Untitled'}</div>

        <div className="truncate" style={{
          fontSize: 9, ...mono, color: 'var(--text-muted)',
          marginBottom: tab.summary || tab.summaryError || tabTags.length > 0 ? 3 : 0,
        }}>{tab.url}</div>

        {tab.summary && (
          <div className="clamp-2" style={{
            fontSize: 10, color: 'var(--text-secondary)',
            lineHeight: 1.45, fontStyle: 'italic', marginBottom: tabTags.length > 0 ? 3 : 0,
          }}>{tab.summary}</div>
        )}

        {!tab.summary && tab.summaryError && (
          <div style={{
            fontSize: 9, ...mono, color: 'var(--forgotten)',
            lineHeight: 1.45, marginBottom: tabTags.length > 0 ? 3 : 0,
          }}>{SUMMARY_ERROR_TEXT[tab.summaryError]}</div>
        )}

        {/* Tag badges */}
        {tabTags.length > 0 && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3, marginBottom: 2 }}>
            {tabTags.map((id) => {
              const def = findTagDef(id, tagDefinitions);
              return def ? (
                <TagBadge key={id} tag={def}
                  onRemove={() => onToggleTag(id)}
                />
              ) : null;
            })}
          </div>
        )}

        {/* Note */}
        {showNote && (
          <textarea
            autoFocus
            value={noteInput}
            onChange={(e) => setNoteInput(e.target.value)}
            onBlur={() => { onSaveNote(noteInput); setShowNote(false); }}
            onKeyDown={(e) => { if (e.key === 'Escape') { setNoteInput(note); setShowNote(false); } }}
            placeholder="Agregar nota…"
            style={{
              width: '100%', fontSize: 9, padding: '4px 6px', marginTop: 4, marginBottom: 2,
              background: 'var(--bg-elevated)', border: '1px solid var(--border)',
              borderRadius: 3, color: 'var(--text-primary)', resize: 'none', height: 48,
              fontFamily: 'var(--font-mono)',
            }}
          />
        )}
        {!showNote && note && (
          <div style={{
            fontSize: 9, color: 'var(--text-secondary)', marginTop: 3, fontStyle: 'italic',
            padding: '2px 5px', background: 'var(--bg-elevated)', borderRadius: 3,
            borderLeft: '2px solid var(--accent)',
          }}>{note}</div>
        )}

        {/* Time today */}
        {secondsToday > 60 && (
          <div style={{ fontSize: 8, color: 'var(--text-muted)', ...mono }}>
            {formatDuration(secondsToday)} hoy
          </div>
        )}
      </div>

      {/* Right column */}
      <div style={{
        display: 'flex', flexDirection: 'column', alignItems: 'flex-end',
        gap: 4, flexShrink: 0, paddingTop: 2, position: 'relative',
      }}>
        <span style={{
          fontSize: 8, ...mono, color: statusColor(tab.status), letterSpacing: '0.05em',
        }}>{formatLastAccessed(tab.lastAccessed, now)}</span>

        {hovered && (
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <ActionChip label="#" color="var(--accent)"
              onClick={() => setShowTags((s) => !s)} />
            <ActionChip label="✎" color={note ? 'var(--accent)' : 'var(--text-muted)'}
              onClick={() => { setNoteInput(note); setShowNote((s) => !s); }} />
            {hasSummaryEnabled && !tab.summary && (
              <ActionChip label="∑" color="var(--archived)" onClick={onSummarize} />
            )}
            <ActionChip label="arch" color="var(--forgotten)" onClick={onArchive} />
          </div>
        )}

        {showTags && (
          <TagDropdown
            url={tab.url} urlTags={urlTags}
            tagDefinitions={tagDefinitions}
            onToggle={onToggleTag}
            onClose={() => setShowTags(false)}
          />
        )}
      </div>
    </div>
  );
});

// ─── Archived card ────────────────────────────────────────────────────────────

function ArchivedCard({ tab, onDelete, onRestore, onEditTitle }: {
  tab: ArchivedTab; onDelete: () => void; onRestore: () => void;
  onEditTitle: (title: string) => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [editing, setEditing] = useState(false);
  const [titleInput, setTitleInput] = useState(tab.title);

  function commitEdit() {
    if (titleInput.trim() && titleInput.trim() !== tab.title) onEditTitle(titleInput.trim());
    setEditing(false);
  }

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        display: 'flex', alignItems: 'flex-start', gap: 10,
        padding: '9px 14px', borderBottom: '1px solid var(--border)',
        background: hovered ? 'var(--bg-hover)' : 'transparent',
        opacity: 0.72, transition: 'background 0.12s, opacity 0.12s',
        animation: 'fadeSlide 0.18s ease both',
      }}
    >
      <div style={{ paddingTop: 3 }}><Dot status="archived" /></div>
      <div style={{ flex: 1, minWidth: 0 }}>
        {editing ? (
          <input autoFocus value={titleInput}
            onChange={(e) => setTitleInput(e.target.value)}
            onBlur={commitEdit}
            onKeyDown={(e) => { if (e.key === 'Enter') commitEdit(); if (e.key === 'Escape') { setTitleInput(tab.title); setEditing(false); } }}
            style={{ width: '100%', fontSize: 11, fontWeight: 600, padding: '2px 5px', marginBottom: 2 }} />
        ) : (
          <a href={tab.url} target="_blank" rel="noreferrer" title={tab.title} style={{
            fontSize: 12, fontWeight: 600, color: 'var(--text-primary)',
            textDecoration: 'none', display: 'block',
            overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginBottom: 2,
          }}>{tab.title}</a>
        )}
        <div style={{ fontSize: 9, ...mono, color: 'var(--text-muted)' }}>
          archivado {formatLastAccessed(tab.archivedAt)}
        </div>
        {tab.summary && (
          <div className="clamp-2" style={{
            fontSize: 10, color: 'var(--text-secondary)', marginTop: 3, fontStyle: 'italic',
          }}>{tab.summary}</div>
        )}
      </div>
      {hovered && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, flexShrink: 0, paddingTop: 2 }}>
          <ActionChip label="restaurar" color="var(--accent)" onClick={onRestore} />
          <ActionChip label="✎" color="var(--text-secondary)" onClick={() => { setEditing(true); setTitleInput(tab.title); }} />
          <ActionChip label="eliminar" color="var(--text-muted)" onClick={onDelete} />
        </div>
      )}
    </div>
  );
}

// ─── Duplicate panel ──────────────────────────────────────────────────────────

/**
 * El modal de duplicadas: encabezado, botón de cerrar, y la lista adentro.
 *
 * Es el camino de la vista compacta. En >= 640px el riel muestra la misma
 * lista sin este envoltorio.
 */
function DuplicatePanel({ groups, allTabs, onClose, onCloseDups }: {
  groups: DuplicateGroup[];
  allTabs: TabRecord[];
  onClose: () => void;
  onCloseDups: (keepId: number, closeIds: number[]) => void;
}) {
  return (
    <div style={{
      padding: '10px 14px', background: 'var(--bg-surface)',
      borderBottom: '1px solid var(--border)',
      animation: 'fadeSlide 0.15s ease both', maxHeight: 240, overflowY: 'auto',
    }}>
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8,
      }}>
        <span style={{ fontSize: 10, ...mono, color: 'var(--forgotten)', letterSpacing: '0.08em' }}>
          {groups.length} GRUPOS DUPLICADOS
        </span>
        <button onClick={onClose} style={{
          fontSize: 9, ...mono, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer',
        }}>✕</button>
      </div>

      <DuplicateList groups={groups} allTabs={allTabs} onCloseDups={onCloseDups} onDone={onClose} />
    </div>
  );
}

/**
 * Qué pestaña conservar de cada grupo, y los botones para cerrar el resto.
 *
 * Sin envoltorio a propósito: lo montan el modal de la vista compacta y la
 * sección del riel. Una sola copia porque "cuál conservar" es la única decisión
 * difícil de la feature, y dos copias terminan decidiendo distinto.
 */
function DuplicateList({ groups, allTabs, onCloseDups, onDone }: {
  groups: DuplicateGroup[];
  allTabs: TabRecord[];
  onCloseDups: (keepId: number, closeIds: number[]) => void;
  /** Lo llama el modal para cerrarse tras la acción masiva. El riel no lo pasa. */
  onDone?: () => void;
}) {
  const tabMap = new Map(allTabs.map((t) => [t.id, t]));
  const [selections, setSelections] = useState<Record<number, number>>(() => {
    const init: Record<number, number> = {};
    groups.forEach((g, i) => { init[i] = g.tabIds[0]!; });
    return init;
  });

  return (
    <>
      {groups.map((group, gi) => (
        <div key={gi} style={{
          marginBottom: 10, padding: 8,
          background: 'var(--bg-elevated)', borderRadius: 'var(--radius-sm)',
          border: `1px solid ${group.type === 'exact' ? 'var(--forgotten)' : 'var(--dormant)'}22`,
        }}>
          <div style={{ fontSize: 8, ...mono, color: group.type === 'exact' ? 'var(--forgotten)' : 'var(--dormant)', marginBottom: 5 }}>
            {group.type === 'exact' ? 'EXACTAS' : 'SIMILARES'}
          </div>
          {group.tabIds.map((id) => {
            const t = tabMap.get(id);
            if (!t) return null;
            return (
              <label key={id} style={{
                display: 'flex', alignItems: 'center', gap: 6,
                padding: '3px 0', cursor: 'pointer',
              }}>
                <input
                  type="radio"
                  name={`dup-${gi}`}
                  value={id}
                  checked={selections[gi] === id}
                  onChange={() => setSelections((s) => ({ ...s, [gi]: id }))}
                  style={{ accentColor: 'var(--accent)' }}
                />
                <span style={{ fontSize: 10, color: 'var(--text-primary)', flex: 1, minWidth: 0 }}
                  className="truncate">{t.title}</span>
                <span style={{ fontSize: 8, ...mono, color: 'var(--text-muted)' }}>
                  {formatLastAccessed(t.lastAccessed)}
                </span>
              </label>
            );
          })}
          <button
            onClick={() => {
              const keepId = selections[gi]!;
              const closeIds = group.tabIds.filter((id) => id !== keepId);
              onCloseDups(keepId, closeIds);
            }}
            style={{ ...chip('var(--forgotten)'), marginTop: 6 }}
          >Cerrar duplicadas</button>
        </div>
      ))}

      <button
        onClick={() => {
          groups.forEach((group, gi) => {
            const keepId = selections[gi]!;
            const closeIds = group.tabIds.filter((id) => id !== keepId);
            onCloseDups(keepId, closeIds);
          });
          onDone?.();
        }}
        style={{
          width: '100%', padding: '6px 10px', fontSize: 9, ...mono,
          background: '#FF4A4A22', border: '1px solid #FF4A4A88',
          borderRadius: 3, color: '#FF4A4A', cursor: 'pointer', letterSpacing: '0.05em',
        }}
      >⚠ Cerrar todas las duplicadas</button>
    </>
  );
}

// ─── Focus modal ──────────────────────────────────────────────────────────────

function FocusModal({ allTabs, workspaces, onStart, onClose }: {
  allTabs: TabRecord[];
  workspaces: Workspace[];
  onStart: (allowedTabIds: number[], duration: number, pomodoro: boolean) => Promise<boolean>;
  onClose: () => void;
}) {
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set(allTabs.map((t) => t.id)));
  const [duration, setDuration] = useState(25);
  const [pomodoro, setPomodoro] = useState(false);
  const [denied, setDenied] = useState(false);

  const toggleTab = (id: number) => {
    setSelectedIds((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectWorkspace = (wsId: string) => {
    const ws = workspaces.find((w) => w.id === wsId);
    if (!ws) return;
    const ids = new Set(
      allTabs
        .filter((t) => {
          const d = getDomain(t.url);
          return matchesAnyDomain(d, ws.domains);
        })
        .map((t) => t.id)
    );
    setSelectedIds(ids);
  };

  return (
    <div style={{
      padding: '10px 14px', background: 'var(--bg-surface)',
      borderBottom: '1px solid var(--border)',
      animation: 'fadeSlide 0.15s ease both',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
        <span style={{ fontSize: 10, ...mono, color: 'var(--accent)', letterSpacing: '0.08em' }}>
          🎯 MODO FOCUS
        </span>
        <button onClick={onClose} style={{ fontSize: 9, ...mono, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer' }}>✕</button>
      </div>

      {/* Workspace shortcut */}
      {workspaces.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <div style={{ fontSize: 8, ...mono, color: 'var(--text-muted)', marginBottom: 4, letterSpacing: '0.08em' }}>
            SELECCIONAR POR WORKSPACE
          </div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {workspaces.map((ws) => (
              <button key={ws.id} onClick={() => selectWorkspace(ws.id)}
                style={{ ...chip(ws.color), padding: '2px 8px' }}>
                {ws.name}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Tab list */}
      <div style={{
        maxHeight: 120, overflowY: 'auto', marginBottom: 8,
        border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)',
      }}>
        {allTabs.map((t) => (
          <label key={t.id} style={{
            display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px',
            cursor: 'pointer', borderBottom: '1px solid var(--border)',
          }}>
            <input type="checkbox" checked={selectedIds.has(t.id)}
              onChange={() => toggleTab(t.id)}
              style={{ accentColor: 'var(--accent)' }} />
            <span style={{ fontSize: 10, color: 'var(--text-primary)', flex: 1 }} className="truncate">
              {t.title}
            </span>
          </label>
        ))}
      </div>

      {/* Pomodoro */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
          <input type="checkbox" checked={pomodoro} onChange={(e) => setPomodoro(e.target.checked)}
            style={{ accentColor: 'var(--accent)' }} />
          <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>Pomodoro</span>
        </label>
        {pomodoro && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input type="number" value={duration} min={1} max={120}
              onChange={(e) => setDuration(Math.max(1, parseInt(e.target.value, 10) || 25))}
              style={{ width: 50, padding: '3px 6px', fontSize: 10 }} />
            <span style={{ fontSize: 9, color: 'var(--text-muted)' }}>min</span>
          </div>
        )}
      </div>

      {denied && (
        <div style={{ fontSize: 9, ...mono, color: 'var(--forgotten)', marginBottom: 6, lineHeight: 1.4 }}>
          Sin permiso sobre los sitios de distracción no se puede bloquear nada.
          Focus no arrancó y tus tabs siguen abiertas.
        </div>
      )}

      <button
        onClick={async () => {
          setDenied(false);
          if (!(await onStart([...selectedIds], pomodoro ? duration : 0, pomodoro))) setDenied(true);
        }}
        style={{
          width: '100%', padding: '6px 10px',
          background: 'var(--accent-dim)', border: '1px solid var(--accent)',
          borderRadius: 'var(--radius-sm)', color: 'var(--accent)',
          fontSize: 10, ...mono, letterSpacing: '0.08em', cursor: 'pointer',
        }}
      >
        Iniciar focus ({selectedIds.size} tabs)
      </button>
    </div>
  );
}

// ─── Workspaces view ─────────────────────────────────────────────────────────

function WorkspacesView({ workspaces, allTabs, onSelectWorkspace, onSave }: {
  workspaces: Workspace[];
  allTabs: TabRecord[];
  onSelectWorkspace: (id: string) => void;
  onSave: (ws: Workspace[]) => Promise<void>;
}) {
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState(WORKSPACE_COLORS[0]!);
  const [newDomains, setNewDomains] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDomainInput, setEditDomainInput] = useState('');

  function getCount(ws: Workspace) {
    return allTabs.filter((t) => {
      const d = getDomain(t.url);
      return matchesAnyDomain(d, ws.domains);
    }).length;
  }

  function handleCreate() {
    if (!newName.trim()) return;
    const domains = newDomains.split(/[\s,]+/).filter(Boolean);
    const ws = createWorkspace(newName, newColor, domains);
    onSave([...workspaces, ws]);
    setNewName(''); setNewDomains(''); setShowCreate(false);
  }

  function startEdit(ws: Workspace) {
    setEditingId(ws.id);
    setEditDomainInput('');
  }

  function addDomain(wsId: string, domain: string) {
    const d = domain.trim().toLowerCase().replace(/^www\./, '');
    if (!d) return;
    onSave(workspaces.map((w) =>
      w.id === wsId && !w.domains.includes(d)
        ? { ...w, domains: [...w.domains, d] }
        : w
    ));
    setEditDomainInput('');
  }

  function removeDomain(wsId: string, domain: string) {
    onSave(workspaces.map((w) =>
      w.id === wsId ? { ...w, domains: w.domains.filter((d) => d !== domain) } : w
    ));
  }

  // open tabs not yet in this workspace
  function unassignedDomains(ws: Workspace) {
    const unique = [...new Set(allTabs.map((t) => getDomain(t.url)).filter(Boolean))];
    return unique.filter((d) => !matchesAnyDomain(d, ws.domains));
  }

  return (
    <div style={{ padding: '10px 14px', flex: 1, overflowY: 'auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <span style={{ fontSize: 9, ...mono, color: 'var(--text-muted)', letterSpacing: '0.1em' }}>
          WORKSPACES
        </span>
        <button onClick={() => setShowCreate((s) => !s)} style={{ ...chip('var(--accent)'), padding: '2px 8px' }}>
          + Nuevo
        </button>
      </div>

      {showCreate && (
        <div style={{
          marginBottom: 10, padding: 10, background: 'var(--bg-elevated)',
          borderRadius: 'var(--radius-sm)', border: '1px solid var(--border)',
        }}>
          <input value={newName} onChange={(e) => setNewName(e.target.value)}
            placeholder="Nombre del workspace"
            style={{ width: '100%', padding: '5px 8px', fontSize: 10, marginBottom: 6 }} />
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 6 }}>
            {WORKSPACE_COLORS.map((c) => (
              <button key={c} onClick={() => setNewColor(c)} style={{
                width: 18, height: 18, borderRadius: '50%', background: c,
                border: `2px solid ${newColor === c ? 'var(--text-primary)' : 'transparent'}`,
                outline: newColor === c ? `1px solid ${c}` : 'none',
                cursor: 'pointer',
              }} />
            ))}
          </div>
          <input value={newDomains} onChange={(e) => setNewDomains(e.target.value)}
            placeholder="dominios separados por coma (github.com, notion.so)"
            style={{ width: '100%', padding: '5px 8px', fontSize: 10, marginBottom: 6 }} />
          <button onClick={handleCreate} style={{ ...chip('var(--accent)', true), padding: '4px 12px' }}>
            Crear
          </button>
        </div>
      )}

      {workspaces.map((ws) => {
        const count = getCount(ws);
        const isEditing = editingId === ws.id;
        const preview = allTabs.filter((t) => {
          const d = getDomain(t.url);
          return matchesAnyDomain(d, ws.domains);
        }).slice(0, 3);

        return (
          <div key={ws.id} style={{
            marginBottom: 8, padding: '10px 12px',
            background: 'var(--bg-elevated)', borderRadius: 'var(--radius)',
            border: `1px solid ${isEditing ? ws.color + '55' : ws.color + '22'}`,
            transition: 'border-color 0.15s',
          }}>
            {/* Header row */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: preview.length > 0 || isEditing ? 5 : 0 }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: ws.color, display: 'inline-block', flexShrink: 0 }} />
              <span onClick={() => { if (!isEditing) onSelectWorkspace(ws.id); }}
                style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', flex: 1, cursor: 'pointer' }}>
                {ws.name}
              </span>
              <span style={{ fontSize: 9, ...mono, color: ws.color }}>{count} tabs</span>
              <button onClick={(e) => { e.stopPropagation(); setEditingId(isEditing ? null : ws.id); if (!isEditing) startEdit(ws); }}
                style={{ fontSize: 9, color: isEditing ? ws.color : 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer' }}>
                ✎
              </button>
              <button onClick={(e) => {
                e.stopPropagation();
                if (confirm(`Eliminar workspace "${ws.name}"?`)) onSave(workspaces.filter((w) => w.id !== ws.id));
              }} style={{ fontSize: 9, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer' }}>✕</button>
            </div>

            {/* Preview tabs (when not editing) */}
            {!isEditing && preview.map((t) => (
              <div key={t.id} className="truncate" style={{ fontSize: 9, color: 'var(--text-muted)', marginLeft: 16 }}>
                {t.title}
              </div>
            ))}

            {/* Edit panel */}
            {isEditing && (
              <div style={{ marginTop: 8 }} onClick={(e) => e.stopPropagation()}>
                {/* Current domains */}
                <div style={{ fontSize: 8, ...mono, color: 'var(--text-muted)', marginBottom: 4, letterSpacing: '0.08em' }}>
                  DOMINIOS ACTUALES
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3, marginBottom: 8 }}>
                  {ws.domains.length === 0 && (
                    <span style={{ fontSize: 9, color: 'var(--text-muted)', fontStyle: 'italic' }}>ninguno</span>
                  )}
                  {ws.domains.map((d) => (
                    <span key={d} style={{
                      display: 'inline-flex', alignItems: 'center', gap: 3,
                      fontSize: 8, ...mono, padding: '1px 5px', borderRadius: 3,
                      background: `${ws.color}18`, border: `1px solid ${ws.color}44`, color: ws.color,
                    }}>
                      {d}
                      <button onClick={() => removeDomain(ws.id, d)}
                        style={{ fontSize: 8, color: ws.color, opacity: 0.7, lineHeight: 1 }}>✕</button>
                    </span>
                  ))}
                </div>

                {/* Add domain manually */}
                <div style={{ display: 'flex', gap: 4, marginBottom: 8 }}>
                  <input value={editDomainInput} onChange={(e) => setEditDomainInput(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && addDomain(ws.id, editDomainInput)}
                    placeholder="agregar dominio (ej: miempresa.com)"
                    style={{ flex: 1, padding: '4px 7px', fontSize: 9 }} />
                  <button onClick={() => addDomain(ws.id, editDomainInput)}
                    style={{ ...chip(ws.color, true), padding: '3px 8px', fontSize: 9 }}>+</button>
                </div>

                {/* Quick-add from open tabs */}
                {unassignedDomains(ws).length > 0 && (
                  <>
                    <div style={{ fontSize: 8, ...mono, color: 'var(--text-muted)', marginBottom: 4, letterSpacing: '0.08em' }}>
                      TABS ABIERTAS — click para agregar
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
                      {unassignedDomains(ws).map((d) => (
                        <button key={d} onClick={() => addDomain(ws.id, d)}
                          style={{ ...chip('var(--text-secondary)'), fontSize: 8, padding: '1px 5px' }}>
                          + {d}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ─── Sessions view ───────────────────────────────────────────────────────────

function SessionsView({ sessions, allTabs, onSave, onRestore, onDelete }: {
  sessions: ReturnType<typeof useTabs>['sessions'];
  allTabs: TabRecord[];
  onSave: (name: string) => Promise<string | null>;
  onRestore: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function handleSave() {
    if (!newName.trim()) return;
    setSaving(true);
    const err = await onSave(newName);
    if (err) { setError(err); } else { setNewName(''); setError(''); }
    setSaving(false);
  }

  return (
    <div style={{ padding: '10px 14px', flex: 1, overflowY: 'auto' }}>
      <div style={{ marginBottom: 10 }}>
        <div style={{ fontSize: 9, ...mono, color: 'var(--text-muted)', letterSpacing: '0.1em', marginBottom: 6 }}>
          GUARDAR SESIÓN ACTUAL ({allTabs.length} tabs)
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          <input value={newName} onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleSave()}
            placeholder="Nombre de la sesión…"
            style={{ flex: 1, padding: '6px 8px', fontSize: 10 }} />
          <button onClick={handleSave} disabled={saving} style={{
            ...chip('var(--accent)', true), padding: '5px 12px',
            opacity: saving ? 0.6 : 1,
          }}>
            {saving ? '…' : '💾'}
          </button>
        </div>
        {error && <div style={{ fontSize: 9, color: 'var(--forgotten)', marginTop: 4 }}>{error}</div>}
      </div>

      {sessions.length === 0 && (
        <div style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 11, paddingTop: 20 }}>
          No hay sesiones guardadas
        </div>
      )}

      {sessions.map((s) => (
        <div key={s.id} style={{
          marginBottom: 8, padding: '10px 12px',
          background: 'var(--bg-elevated)', borderRadius: 'var(--radius)',
          border: '1px solid var(--border)',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', flex: 1 }}>{s.name}</span>
            <span style={{ fontSize: 8, ...mono, color: 'var(--accent)' }}>{s.tabCount} tabs</span>
          </div>
          <div style={{ fontSize: 8, ...mono, color: 'var(--text-muted)', marginBottom: 6 }}>
            {formatSessionDate(s.createdAt)}
          </div>
          {s.tabs.slice(0, 2).map((t, i) => (
            <div key={i} className="truncate" style={{ fontSize: 9, color: 'var(--text-secondary)', marginBottom: 1 }}>
              {t.title}
            </div>
          ))}
          {s.tabCount > 2 && (
            <div style={{ fontSize: 8, color: 'var(--text-muted)', ...mono }}>+{s.tabCount - 2} más</div>
          )}
          <div style={{ display: 'flex', gap: 5, marginTop: 8 }}>
            <button onClick={() => {
              if (confirm(`Abrir ${s.tabCount} tabs?`)) onRestore(s.id);
            }} style={{ ...chip('var(--accent)'), padding: '3px 8px' }}>↗ restaurar</button>
            <button onClick={() => exportSessionAsJson(s)}
              style={{ ...chip('var(--text-muted)'), padding: '3px 8px' }}>↓ exportar</button>
            <button onClick={() => {
              const text = s.tabs.map((t) => t.url).join('\n');
              navigator.clipboard.writeText(text);
            }} style={{ ...chip('var(--accent)'), padding: '3px 8px' }}>📋 URLs</button>
            <button onClick={() => {
              if (confirm(`Eliminar sesión "${s.name}"?`)) onDelete(s.id);
            }} style={{ ...chip('var(--forgotten)'), padding: '3px 8px' }}>✕ eliminar</button>
          </div>
        </div>
      ))}
    </div>
  );
}

// ─── Stats view ───────────────────────────────────────────────────────────────

function StatsView({ timeTracking, settings }: {
  timeTracking: ReturnType<typeof useTabs>['timeTracking'];
  settings: Settings | null;
}) {
  const top = getTopSites(timeTracking, 5);
  const maxSec = top[0]?.seconds ?? 1;
  const weekly = settings ? getWeeklyStatsWithClassification(timeTracking, settings) : [];
  // Todos los dominios, no el top 5: es el mismo número que muestra el badge.
  const totalToday = totalSecondsToday(timeTracking);
  const dayTotals = weekly.map((d) => d.productive + d.distraction + d.neutral);
  const maxDayTotal = Math.max(...dayTotals, 1);
  const totalWeek = dayTotals.reduce((a, b) => a + b, 0);

  return (
    <div style={{ padding: '10px 14px', flex: 1, overflowY: 'auto' }}>
      <div style={{ fontSize: 9, ...mono, color: 'var(--text-muted)', letterSpacing: '0.1em', marginBottom: 10 }}>
        HOY — {formatDuration(totalToday)} total
      </div>

      {top.length === 0 && (
        <div style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 11, paddingTop: 10, marginBottom: 16 }}>
          Sin datos todavía
        </div>
      )}

      {top.map(({ domain, seconds }) => {
        const pct = Math.round((seconds / maxSec) * 100);
        // classifyDomain directo: `domain` ya es un host, reconstruir una URL
        // para volver a extraerlo era el rodeo que la Fase 2 vino a sacar.
        const siteType = settings ? classifyDomain(domain, settings) : 'neutral';
        const barColor = siteType === 'productive' ? '#4AFF7A' : siteType === 'distraction' ? '#FF4A4A' : 'var(--accent)';
        return (
          <div key={domain} style={{ marginBottom: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 3 }}>
              <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>{domain}</span>
              <span style={{ fontSize: 9, ...mono, color: 'var(--text-muted)' }}>{formatDuration(seconds)}</span>
            </div>
            <div style={{ height: 4, background: 'var(--bg-elevated)', borderRadius: 2 }}>
              <div style={{
                height: '100%', width: `${pct}%`, background: barColor,
                borderRadius: 2, transition: 'width 0.3s',
              }} />
            </div>
          </div>
        );
      })}

      {/* Weekly chart */}
      <div style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'baseline',
        margin: '14px 0 8px',
      }}>
        <span style={{ fontSize: 9, ...mono, color: 'var(--text-muted)', letterSpacing: '0.1em' }}>
          ÚLTIMOS 7 DÍAS
        </span>
        <span style={{ fontSize: 9, ...mono, color: 'var(--text-secondary)' }}>
          {formatDuration(totalWeek)}
        </span>
      </div>
      <div style={{ display: 'flex', gap: 4, alignItems: 'flex-end', height: 60 }}>
        {weekly.map((day) => {
          const total = day.productive + day.distraction + day.neutral;
          const pct = total / maxDayTotal;
          // parseDay y no new Date(day.date): el ISO corto se parsea como UTC y
          // en UTC-3 etiquetaba cada barra con el día anterior — incluida la de
          // hoy, que quedaba resaltada y con el nombre de ayer.
          const label = parseDay(day.date).toLocaleDateString('es', { weekday: 'short' }).slice(0, 2).toUpperCase();
          const isToday = day.date === todayString();
          return (
            <div key={day.date} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3 }}>
              <div style={{ width: '100%', height: 48, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }}>
                {total > 0 && (
                  <div style={{ width: '100%', height: `${pct * 100}%`, borderRadius: 2, overflow: 'hidden' }}>
                    <div style={{ height: `${day.productive / (total || 1) * 100}%`, background: '#4AFF7A' }} />
                    <div style={{ height: `${day.distraction / (total || 1) * 100}%`, background: '#FF4A4A' }} />
                    <div style={{ height: `${day.neutral / (total || 1) * 100}%`, background: 'var(--dormant)' }} />
                  </div>
                )}
              </div>
              <span style={{ fontSize: 7, ...mono, color: isToday ? 'var(--accent)' : 'var(--text-muted)' }}>
                {label}
              </span>
            </div>
          );
        })}
      </div>

      <div style={{ display: 'flex', gap: 12, marginTop: 10 }}>
        {[
          { color: '#4AFF7A', label: 'productivo' },
          { color: '#FF4A4A', label: 'distracción' },
          { color: 'var(--dormant)', label: 'neutro' },
        ].map(({ color, label }) => (
          <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 6, height: 6, borderRadius: 1, background: color, display: 'inline-block' }} />
            <span style={{ fontSize: 8, color: 'var(--text-muted)', ...mono }}>{label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Settings panel ───────────────────────────────────────────────────────────

const PROVIDER_DEFAULTS: Record<string, { model: string; placeholder: string; label: string }> = {
  anthropic:  { model: 'claude-haiku-4-5-20251001',  placeholder: 'sk-ant-api03-…',  label: 'Anthropic API Key' },
  openrouter: { model: 'anthropic/claude-3-5-haiku', placeholder: 'sk-or-v1-…',      label: 'OpenRouter API Key' },
  gemini:     { model: 'gemini-2.0-flash-lite',      placeholder: 'AIza…',            label: 'Google AI API Key' },
  deepseek:   { model: 'deepseek-chat',              placeholder: 'sk-…',             label: 'DeepSeek API Key' },
};

function SettingsPanel({ settings, tagDefinitions, onSave, onSaveTagDefs }: {
  settings: Settings;
  tagDefinitions: TagDef[];
  onSave: (patch: Partial<Settings>) => void;
  onSaveTagDefs: (defs: TagDef[]) => Promise<void>;
}) {
  const [provider, setProvider]     = useState(settings.aiProvider ?? 'anthropic');
  const [apiKey, setApiKey]         = useState('');
  const [model, setModel]           = useState(settings.summaryModel);
  const [saved, setSaved]           = useState(false);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (savedTimer.current) clearTimeout(savedTimer.current); }, []);
  const [activeMin, setActiveMin]   = useState(String(settings.activeThresholdMinutes));
  const [dormantH, setDormantH]     = useState(String(settings.dormantThresholdHours));
  const [settingsTab, setSettingsTab] = useState<'ai' | 'sites' | 'tags' | 'data'>('ai');
  // Sites
  const [productiveInput, setProductiveInput] = useState(settings.productiveSites.join(', '));
  const [distractionInput, setDistractionInput] = useState(settings.distractionSites.join(', '));
  // Tags
  const [newTagName, setNewTagName] = useState('');
  const [newTagColor, setNewTagColor] = useState(TAG_COLORS[0]!);

  const providerCfg = PROVIDER_DEFAULTS[provider]!;

  function activeKey() {
    return getApiKeyFor(provider as Settings['aiProvider'], settings);
  }

  function handleSaveKey() {
    if (!apiKey.trim()) return;
    const keyField = provider === 'openrouter' ? 'openrouterApiKey'
      : provider === 'gemini' ? 'googleApiKey'
      : provider === 'deepseek' ? 'deepseekApiKey'
      : 'anthropicApiKey';
    const patch: Partial<Settings> = {
      aiProvider: provider as Settings['aiProvider'],
      summaryModel: model.trim() || providerCfg.model,
      [keyField]: apiKey.trim(),
    };
    onSave(patch);
    setApiKey('');
    setSaved(true);
    // El id se guarda para limpiarlo al desmontar: en el panel, guardar y
    // cerrar deja un setState apuntando a un componente que ya no existe.
    savedTimer.current = setTimeout(() => setSaved(false), 2000);
  }

  function handleSaveSites() {
    onSave({
      productiveSites: productiveInput.split(/[\s,]+/).filter(Boolean),
      distractionSites: distractionInput.split(/[\s,]+/).filter(Boolean),
    });
  }

  function handleAddTag() {
    if (!newTagName.trim()) return;
    onSaveTagDefs([...tagDefinitions, createTagDef(newTagName, newTagColor)]);
    setNewTagName('');
  }

  const rowStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 10 };
  const labelStyle: CSSProperties = { fontSize: 9, ...mono, color: 'var(--text-muted)', letterSpacing: '0.1em', textTransform: 'uppercase' as const };
  const inputStyle: CSSProperties = { flex: 1, padding: '6px 10px', fontSize: 11 };
  const selectStyle: CSSProperties = { padding: '6px 10px', fontSize: 11, background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', color: 'var(--text-primary)', ...mono, cursor: 'pointer' };

  const tabBtnStyle = (active: boolean): CSSProperties => ({
    padding: '3px 8px', fontSize: 9, ...mono, letterSpacing: '0.06em',
    background: active ? 'var(--accent-dim)' : 'transparent',
    border: `1px solid ${active ? 'var(--accent)' : 'var(--border)'}`,
    borderRadius: 'var(--radius-sm)', color: active ? 'var(--accent)' : 'var(--text-muted)',
    cursor: 'pointer',
  });

  return (
    <div style={{
      padding: '10px 14px', background: 'var(--bg-surface)',
      borderBottom: '1px solid var(--border)', animation: 'fadeSlide 0.15s ease both',
    }}>
      {/* Settings tabs */}
      <div style={{ display: 'flex', gap: 5, marginBottom: 10 }}>
        <button style={tabBtnStyle(settingsTab === 'ai')} onClick={() => setSettingsTab('ai')}>IA</button>
        <button style={tabBtnStyle(settingsTab === 'sites')} onClick={() => setSettingsTab('sites')}>SITIOS</button>
        <button style={tabBtnStyle(settingsTab === 'tags')} onClick={() => setSettingsTab('tags')}>TAGS</button>
        <button style={tabBtnStyle(settingsTab === 'data')} onClick={() => setSettingsTab('data')}>DATOS</button>
      </div>

      {settingsTab === 'ai' && (
        <>
          {/* Provider */}
          <div style={rowStyle}>
            <span style={labelStyle}>Proveedor AI</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <select value={provider} onChange={(e) => {
                const next = e.target.value as Settings['aiProvider'];
                setProvider(next);
                setModel(PROVIDER_DEFAULTS[next]!.model);
              }}
                style={{ ...selectStyle, flex: 1 }}>
                <option value="anthropic">Anthropic</option>
                <option value="openrouter">OpenRouter</option>
                <option value="gemini">Google Gemini</option>
                <option value="deepseek">DeepSeek</option>
              </select>
              <button onClick={() => onSave({ aiProvider: provider as Settings['aiProvider'], summaryModel: model })}
                style={{ ...chip('var(--text-secondary)'), padding: '5px 10px' }}>SET</button>
            </div>
          </div>

          {/* API Key */}
          <div style={rowStyle}>
            <span style={labelStyle}>{providerCfg.label}</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <input type="password"
                placeholder={activeKey() ? '•••••••••••• (set)' : providerCfg.placeholder}
                value={apiKey} onChange={(e) => setApiKey(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleSaveKey()}
                style={inputStyle} />
              <button onClick={handleSaveKey} style={{
                padding: '6px 12px', fontSize: 10, ...mono, cursor: 'pointer',
                background: 'var(--accent-dim)', border: '1px solid var(--accent)',
                borderRadius: 'var(--radius-sm)', color: 'var(--accent)', letterSpacing: '0.06em',
              }}>{saved ? '✓ OK' : 'SAVE'}</button>
            </div>
            {activeKey() && (
              <span style={{ fontSize: 9, color: 'var(--active)', ...mono }}>
                ✓ AI activa · {settings.aiProvider} · {settings.summaryModel}
              </span>
            )}
          </div>

          {/* Model */}
          <div style={{ ...rowStyle, marginBottom: 10 }}>
            <span style={labelStyle}>Modelo</span>
            <input type="text" value={model} onChange={(e) => setModel(e.target.value)}
              placeholder={providerCfg.model} style={{ ...inputStyle, ...mono, fontSize: 10 }} />
            <span style={{ fontSize: 8, color: 'var(--text-muted)', ...mono }}>
              {provider === 'openrouter' ? 'e.g. openai/gpt-4o-mini · google/gemini-flash-1.5' : 'e.g. claude-haiku-4-5-20251001 · claude-sonnet-4-6'}
            </span>
          </div>

          {/* Thresholds */}
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', marginBottom: 10 }}>
            <div style={{ flex: 1 }}>
              <div style={labelStyle}>Activo (min)</div>
              <input type="number" min={1} value={activeMin} onChange={(e) => setActiveMin(e.target.value)}
                style={{ ...inputStyle, width: '100%', marginTop: 4 }} />
            </div>
            <div style={{ flex: 1 }}>
              <div style={labelStyle}>Dormido (hs)</div>
              <input type="number" min={1} value={dormantH} onChange={(e) => setDormantH(e.target.value)}
                style={{ ...inputStyle, width: '100%', marginTop: 4 }} />
            </div>
            <button onClick={() => onSave({
              activeThresholdMinutes: Math.max(1, parseInt(activeMin, 10) || 30),
              dormantThresholdHours: Math.max(1, parseInt(dormantH, 10) || 48),
            })} style={{ ...chip('var(--text-secondary)'), padding: '6px 10px', marginBottom: 0 }}>APPLY</button>
          </div>

          {/* Auto-archive toggle */}
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 6 }}>
            <input type="checkbox" checked={settings.autoArchiveForgotten}
              onChange={(e) => onSave({ autoArchiveForgotten: e.target.checked })}
              style={{ accentColor: 'var(--accent)', cursor: 'pointer' }} />
            <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>Auto-archivar olvidadas</span>
          </label>

          {/* Tab count alert */}
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 6 }}>
            <input type="checkbox" checked={settings.tabCountAlert ?? false}
              onChange={(e) => onSave({ tabCountAlert: e.target.checked })}
              style={{ accentColor: 'var(--accent)', cursor: 'pointer' }} />
            <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>Alerta si supero</span>
            <input type="number" min={5} max={200}
              value={settings.tabCountAlertThreshold ?? 30}
              onChange={(e) => onSave({ tabCountAlertThreshold: Math.max(5, parseInt(e.target.value, 10) || 30) })}
              style={{ width: 45, padding: '2px 5px', fontSize: 10 }} />
            <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>tabs</span>
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 10 }}>
            <span style={{ fontSize: 10, color: 'var(--text-secondary)' }}>Tope del archivo</span>
            <input type="number" min={10} max={5000}
              value={settings.archiveLimit ?? 500}
              onChange={(e) => onSave({ archiveLimit: Math.max(10, parseInt(e.target.value, 10) || 500) })}
              style={{ width: 60, padding: '2px 5px', fontSize: 10 }} />
            <span style={{ fontSize: 9, color: 'var(--text-muted)' }}>
              al pasarlo se podan las más viejas
            </span>
          </label>

          <StorageUsageRow />
        </>
      )}

      {settingsTab === 'sites' && (
        <>
          <div style={rowStyle}>
            <span style={labelStyle}>🟢 Sitios productivos</span>
            <textarea value={productiveInput} onChange={(e) => setProductiveInput(e.target.value)}
              rows={3} style={{ ...inputStyle, resize: 'none', fontSize: 10, ...mono }} />
          </div>
          <div style={rowStyle}>
            <span style={labelStyle}>🔴 Sitios de distracción</span>
            <textarea value={distractionInput} onChange={(e) => setDistractionInput(e.target.value)}
              rows={3} style={{ ...inputStyle, resize: 'none', fontSize: 10, ...mono }} />
          </div>
          <button onClick={handleSaveSites} style={{ ...chip('var(--accent)', true), padding: '5px 12px' }}>
            Guardar listas
          </button>
          <div style={{ fontSize: 8, color: 'var(--text-muted)', ...mono, marginTop: 5 }}>
            Un dominio por línea o separado por comas
          </div>
        </>
      )}

      {settingsTab === 'tags' && (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 10 }}>
            {tagDefinitions.map((t) => (
              <div key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <TagBadge tag={t} />
                <button onClick={() => onSaveTagDefs(tagDefinitions.filter((d) => d.id !== t.id))}
                  style={{ fontSize: 9, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer' }}>✕</button>
              </div>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
            <input value={newTagName} onChange={(e) => setNewTagName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleAddTag()}
              placeholder="Nombre del tag…" style={{ flex: 1, padding: '5px 8px', fontSize: 10 }} />
          </div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 8 }}>
            {TAG_COLORS.map((c) => (
              <button key={c} onClick={() => setNewTagColor(c)} style={{
                width: 16, height: 16, borderRadius: '50%', background: c,
                border: `2px solid ${newTagColor === c ? '#fff' : 'transparent'}`, cursor: 'pointer',
              }} />
            ))}
          </div>
          <button onClick={handleAddTag} style={{ ...chip('var(--accent)', true), padding: '4px 12px' }}>
            + Agregar tag
          </button>
        </>
      )}

      {settingsTab === 'data' && (
        <>
          <div style={{ marginBottom: 14 }}>
            <ShortcutsRow />
          </div>

          <div style={{ fontSize: 9, ...mono, color: 'var(--text-muted)', marginBottom: 8, letterSpacing: '0.08em' }}>
            EXPORTAR / IMPORTAR CONFIGURACIÓN
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button onClick={() => {
              const data = {
                settings: { ...settings, anthropicApiKey: '', openrouterApiKey: '', googleApiKey: '', deepseekApiKey: '' },
                tagDefinitions: [],
              };
              const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url; a.download = 'tabzero-settings.json'; a.click();
              URL.revokeObjectURL(url);
            }} style={{ ...chip('var(--accent)'), padding: '6px 12px', textAlign: 'left' as const }}>
              ↓ Exportar configuración (sin API keys)
            </button>
            <button onClick={() => {
              const data = JSON.stringify(settings, null, 2);
              const blob = new Blob([data], { type: 'application/json' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url; a.download = 'tabzero-settings-full.json'; a.click();
              URL.revokeObjectURL(url);
            }} style={{ ...chip('var(--forgotten)'), padding: '6px 12px', textAlign: 'left' as const }}>
              ↓ Exportar todo (incluye API keys)
            </button>
            <label style={{ ...chip('var(--text-secondary)'), padding: '6px 12px', cursor: 'pointer', display: 'block' }}>
              ↑ Importar configuración
              <input type="file" accept=".json" style={{ display: 'none' }} onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = (ev) => {
                  try {
                    const parsed = JSON.parse(ev.target?.result as string);
                    const patch = parsed.settings ?? parsed;
                    onSave(patch);
                  } catch { alert('Archivo JSON inválido'); }
                };
                reader.readAsText(file);
                e.target.value = '';
              }} />
            </label>
          </div>
          <div style={{ fontSize: 8, color: 'var(--text-muted)', ...mono, marginTop: 10 }}>
            Atajo de teclado: Ctrl+Shift+X → archivar tab actual
          </div>
        </>
      )}
    </div>
  );
}

// ─── Search bar ───────────────────────────────────────────────────────────────

function SearchBar({ query, onChange, isSearching, isAiMode }: {
  query: string; onChange: (q: string) => void; isSearching: boolean; isAiMode: boolean;
}) {
  const rightPadding = query ? (isAiMode ? 52 : 28) : isAiMode ? 32 : 10;
  return (
    <div style={{ position: 'relative', marginBottom: 8 }}>
      <span style={{
        position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)',
        fontSize: 12, color: isAiMode ? 'var(--accent)' : 'var(--text-muted)',
        pointerEvents: 'none', ...mono, transition: 'color 0.2s',
      }}>/</span>
      <input type="text"
        placeholder={isAiMode ? 'context search…' : 'buscar por título, url o resumen…'}
        value={query} onChange={(e) => onChange(e.target.value)}
        style={{
          width: '100%', padding: `6px ${rightPadding}px 6px 22px`, fontSize: 11,
          borderRadius: 'var(--radius)',
          outline: isAiMode ? '1px solid var(--accent)33' : undefined,
          transition: 'outline 0.2s',
        }} />
      {isAiMode && (
        <span style={{
          position: 'absolute', right: query ? 28 : 8, top: '50%', transform: 'translateY(-50%)',
          fontSize: 7, ...mono, letterSpacing: '0.08em', color: 'var(--accent)',
          background: 'var(--accent-dim)', border: '1px solid var(--accent)55',
          borderRadius: 3, padding: '1px 4px', pointerEvents: 'none',
          animation: isSearching ? 'activePulse 0.8s infinite' : undefined,
        }}>{isSearching ? '…' : 'AI'}</span>
      )}
      {query && (
        <button onClick={() => onChange('')} style={{
          position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)',
          fontSize: 10, color: 'var(--text-muted)', padding: 2, lineHeight: 1,
        }}>✕</button>
      )}
    </div>
  );
}

// ─── Logo ─────────────────────────────────────────────────────────────────────

function Logo() {
  return (
    <svg width="22" height="22" viewBox="0 0 22 22" fill="none" aria-hidden>
      <rect x="1.5" y="1.5" width="19" height="19" rx="5" stroke="#4DFFD2" strokeWidth="1.5" />
      <text x="11" y="15.5" textAnchor="middle" fill="#4DFFD2" fontSize="12"
        fontFamily="Fragment Mono, monospace" fontWeight="bold">0</text>
    </svg>
  );
}

// ─── Empty state ──────────────────────────────────────────────────────────────

function EmptyState({ query }: { query: string }) {
  return (
    <div style={{
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      justifyContent: 'center', height: '100%', gap: 10,
      color: 'var(--text-muted)', userSelect: 'none',
    }}>
      <span style={{ fontSize: 32, opacity: 0.3 }}>◌</span>
      <span style={{ fontSize: 11, ...mono }}>
        {query ? `sin resultados para "${query}"` : 'nada aquí'}
      </span>
    </div>
  );
}

// ─── Compact tab card ─────────────────────────────────────────────────────────

function CompactTabCard({ tab, now, selected, onSelect, onFocus, onArchive, selectionMode }: {
  tab: TabRecord; now: number; selected: boolean; selectionMode: boolean;
  onSelect: () => void; onFocus: () => void; onArchive: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  return (
    <div onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
      style={{
        display: 'flex', alignItems: 'center', gap: 7,
        padding: '4px 14px', borderBottom: '1px solid var(--border)',
        background: selected ? 'var(--accent-dim)' : hovered ? 'var(--bg-hover)' : 'transparent',
        cursor: 'pointer', transition: 'background 0.1s',
      }}>
      {selectionMode && (
        <input type="checkbox" checked={selected} onChange={onSelect}
          onClick={(e) => e.stopPropagation()}
          style={{ width: 10, height: 10, flexShrink: 0, accentColor: 'var(--accent)' }} />
      )}
      {tab.favIconUrl
        ? <img src={tab.favIconUrl} width={10} height={10} style={{ borderRadius: 2, flexShrink: 0, opacity: 0.8 }}
            onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
        : <span style={{ width: 6, height: 6, borderRadius: '50%', background: statusColor(tab.status), flexShrink: 0 }} />
      }
      <span onClick={onFocus} className="truncate" style={{
        flex: 1, fontSize: 10, color: 'var(--text-primary)', cursor: 'pointer',
      }}>{tab.title || 'Untitled'}</span>
      <span style={{ fontSize: 8, ...mono, color: statusColor(tab.status), flexShrink: 0 }}>
        {formatLastAccessed(tab.lastAccessed, now)}
      </span>
      {hovered && !selectionMode && (
        <button onClick={(e) => { e.stopPropagation(); onArchive(); }}
          style={{ fontSize: 8, ...mono, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer', flexShrink: 0 }}>
          arch
        </button>
      )}
    </div>
  );
}

// ─── Closed tabs view ─────────────────────────────────────────────────────────

function ClosedTabsView({ closedTabs, onRestore, onClear }: {
  closedTabs: ClosedTab[];
  onRestore: (url: string) => void;
  onClear: () => void;
}) {
  return (
    <div style={{ flex: 1, overflowY: 'auto' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 14px', borderBottom: '1px solid var(--border)' }}>
        <span style={{ fontSize: 9, ...mono, color: 'var(--text-muted)', letterSpacing: '0.1em' }}>
          TABS CERRADAS RECIENTEMENTE
        </span>
        {closedTabs.length > 0 && (
          <button onClick={onClear} style={{ ...chip('var(--text-muted)'), padding: '2px 7px', fontSize: 8 }}>
            limpiar
          </button>
        )}
      </div>
      {closedTabs.length === 0 ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 24, color: 'var(--text-muted)', fontSize: 10, ...mono }}>
          ninguna tab cerrada aún
        </div>
      ) : (
        closedTabs.map((t) => (
          <div key={t.id} style={{
            display: 'flex', alignItems: 'center', gap: 8, padding: '7px 14px',
            borderBottom: '1px solid var(--border)', opacity: 0.75,
          }}>
            {t.favIconUrl
              ? <img src={t.favIconUrl} width={12} height={12} style={{ borderRadius: 2, flexShrink: 0, opacity: 0.5, filter: 'grayscale(60%)' }}
                  onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
              : <span style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--text-muted)', flexShrink: 0 }} />
            }
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginBottom: 1 }}>
                <div className="truncate" style={{ fontSize: 11, color: 'var(--text-secondary)', fontWeight: 500 }}>{t.title}</div>
                <span style={{
                  fontSize: 7, ...mono, padding: '1px 3px', borderRadius: 2, flexShrink: 0,
                  background: 'var(--bg-elevated)', border: '1px solid var(--border)',
                  color: 'var(--text-muted)', letterSpacing: '0.05em',
                }}>×</span>
              </div>
              <div className="truncate" style={{ fontSize: 8, ...mono, color: 'var(--text-muted)' }}>{t.url}</div>
            </div>
            <span style={{ fontSize: 8, ...mono, color: 'var(--text-muted)', flexShrink: 0 }}>
              {formatLastAccessed(t.closedAt)}
            </span>
            <button onClick={() => onRestore(t.url)}
              style={{ ...chip('var(--accent)'), padding: '2px 7px', fontSize: 8, flexShrink: 0 }}>
              ↗
            </button>
          </div>
        ))
      )}
    </div>
  );
}

// ─── Main app ─────────────────────────────────────────────────────────────────

export default function App() {
  const {
    tabs, archivedTabs, allLiveTabs, settings, loading,
    filter, setFilter, stats,
    storageError, dismissStorageError,
    archiveTab, deleteFromArchive, restoreFromArchive, clearAllArchive, focusTab,
    saveSettings, syncNow,
    duplicates, closeDuplicates,
    workspaces, workspaceFilter, setWorkspaceFilter, saveWorkspacesData,
    sessions, saveCurrentSession, restoreSession, deleteSession,
    urlTags, tagDefinitions, toggleUrlTag, saveTagDefs, tagFilter, setTagFilter,
    focusState, startFocus, endFocus,
    timeTracking,
    tabNotes, saveNote,
    closedTabs, restoreClosedTab, clearClosedHistory,
    bulkArchive, editArchivedTitle,
  } = useTabs();

  const [showSettings, setShowSettings] = useState(false);
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [showFocus, setShowFocus] = useState(false);
  const [compactMode, setCompactMode] = useState(false);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  const toggleSelect = useCallback((id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  function exitSelection() {
    setSelectionMode(false);
    setSelectedIds(new Set());
  }

  const activeKey = settings ? getActiveApiKey(settings) : '';
  const hasSummaryEnabled = Boolean(activeKey && settings?.summaryEnabled);

  const { query, setQuery, filteredTabs, filteredArchived, isSearching, isAiMode } =
    useContextSearch(tabs, archivedTabs, settings);

  const displayedTabs = filteredTabs;
  const displayedArchived = filteredArchived;

  // Un tick por minuto para todo lo que se deriva de la hora en render: los
  // tiempos relativos, el corte de día de las stats. El panel vive horas y sin
  // esto se queda con el reloj del momento en que se abrió.
  // El sync diferido tras cerrar duplicadas: le damos medio segundo a Chrome
  // para que los onRemoved lleguen antes de releer. Con cleanup porque en el
  // panel cerrar duplicadas y cerrar el panel puede pasar en ese medio segundo.
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleSync = useCallback(() => {
    if (syncTimer.current) clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(() => syncNow(), 500);
  }, [syncNow]);
  useEffect(() => () => { if (syncTimer.current) clearTimeout(syncTimer.current); }, []);

  const wideLayout = useWideLayout();
  const now = useNow(60_000);
  const focusScore = settings ? calcFocusScore(allLiveTabs, settings) : 100;

  const dupCount = duplicates.reduce((s, g) => s + g.tabIds.length - 1, 0);

  // STATS muestra tiempo, no un conteo: es el número que se quiere ver de un
  // vistazo, y la vista de detalle ya desglosa por sitio.
  const secondsToday = [...getTodayStats(timeTracking).values()].reduce((a, b) => a + b, 0);

  const filters: { key: FilterStatus; label: string; count: number | string; color: string }[] = [
    { key: 'active',     label: 'OPEN',       count: stats.active,    color: 'var(--active)'   },
    { key: 'all',        label: 'ALL',        count: stats.total,     color: 'var(--text-secondary)' },
    { key: 'dormant',    label: 'DORMANT',    count: stats.dormant,   color: 'var(--dormant)'  },
    { key: 'forgotten',  label: 'FORGOTTEN',  count: stats.forgotten, color: 'var(--forgotten)' },
    { key: 'archived',   label: 'ARCHIVED',   count: stats.archived,  color: 'var(--archived)' },
    { key: 'closed',     label: 'HISTORY',    count: closedTabs.length, color: '#FF9500' },
    { key: 'workspaces', label: 'SPACES',     count: workspaces.length, color: 'var(--accent)' },
    { key: 'sessions',   label: 'SESSIONS',   count: sessions.length, color: '#FF9500' },
    { key: 'stats',      label: 'STATS',      count: formatDuration(secondsToday), color: '#4AFF7A' },
  ];

  async function requestSummary(tabId: number) {
    // El texto de la página necesita <all_urls>. Si lo niega, el background
    // igual resume con title + URL, así que mandamos el mensaje en los dos casos.
    await requestSummaryPermission();
    chrome.runtime.sendMessage({ type: 'GENERATE_SUMMARY', tabId }).catch(() => undefined);
  }

  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100%', flexDirection: 'column', gap: 12 }}>
        <Logo />
        <span style={{ fontSize: 10, ...mono, color: 'var(--text-muted)', animation: 'activePulse 1.2s infinite' }}>
          inicializando…
        </span>
      </div>
    );
  }

  const isSpecialView = filter === 'workspaces' || filter === 'sessions' || filter === 'stats' || filter === 'closed';
  const isEmpty = !isSpecialView && displayedTabs.length === 0 && displayedArchived.length === 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>

      {/* ── Header ──────────────────────────────────────────────────────── */}
      <header style={{
        flexShrink: 0, padding: '10px 14px 0',
        background: 'var(--bg-surface)', borderBottom: '1px solid var(--border)',
      }}>
        {/* Top row */}
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Logo />
            <span style={{ fontSize: 14, fontWeight: 800, letterSpacing: '0.08em', color: 'var(--text-primary)' }}>
              TAB<span style={{ color: 'var(--accent)' }}>ZERO</span>
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            {/* Focus timer */}
            {focusState?.active && (
              <span style={{ fontSize: 9, ...mono, color: '#FF4A4A', animation: 'activePulse 2s infinite' }}>
                <FocusCountdown focusState={focusState} />
              </span>
            )}

            {/* Duplicates badge */}
            {/* Sólo en compacto: con el riel visible serían dos afordances
                simultáneas para lo mismo. El chip existe porque abajo de 640px
                no hay dónde más ponerlo. */}
            {dupCount > 0 && !showDuplicates && !wideLayout && (
              <button onClick={() => { setShowDuplicates(true); setShowFocus(false); setShowSettings(false); }}
                style={{
                  fontSize: 8, ...mono, padding: '2px 6px', borderRadius: 3,
                  background: 'var(--forgotten)18', border: '1px solid var(--forgotten)55',
                  color: 'var(--forgotten)', cursor: 'pointer', letterSpacing: '0.05em',
                }}>
                {dupCount} dup
              </button>
            )}

            {/* Sync */}
            <button onClick={syncNow} title="Sincronizar" style={{
              fontSize: 13, color: 'var(--text-muted)', lineHeight: 1, padding: 2,
            }}>↻</button>

            {/* Focus */}
            <button onClick={() => { setShowFocus((s) => !s); setShowSettings(false); setShowDuplicates(false); }}
              title={focusState?.active ? 'Focus activo' : 'Modo Focus'}
              style={{
                fontSize: 13, lineHeight: 1, padding: 2,
                color: focusState?.active ? '#FF4A4A' : showFocus ? 'var(--accent)' : 'var(--text-muted)',
                transition: 'color 0.15s',
                animation: focusState?.active ? 'activePulse 2s infinite' : undefined,
              }}>🎯</button>

            {/* Compact mode */}
            <button onClick={() => setCompactMode((s) => !s)} title="Modo compacto"
              style={{ fontSize: 11, lineHeight: 1, padding: 2, color: compactMode ? 'var(--accent)' : 'var(--text-muted)', transition: 'color 0.15s', ...mono }}>
              ≡
            </button>

            {/* Selection mode */}
            <button onClick={() => { setSelectionMode((s) => !s); if (selectionMode) exitSelection(); }}
              title="Seleccionar tabs"
              style={{ fontSize: 10, lineHeight: 1, padding: 2, color: selectionMode ? 'var(--accent)' : 'var(--text-muted)', transition: 'color 0.15s', ...mono }}>
              ☐
            </button>

            {/* Settings */}
            <button onClick={() => { setShowSettings((s) => !s); setShowFocus(false); setShowDuplicates(false); }}
              title="Configuración" style={{
                fontSize: 14, lineHeight: 1, padding: 2,
                color: showSettings ? 'var(--accent)' : 'var(--text-muted)', transition: 'color 0.15s',
              }}>⚙</button>
          </div>
        </div>

        {storageError && (
          <div style={{
            display: 'flex', alignItems: 'flex-start', gap: 8,
            padding: '6px 8px', marginBottom: 6,
            background: '#FF4A4A18', border: '1px solid #FF4A4A55',
            borderRadius: 'var(--radius-sm)',
          }}>
            <span style={{ fontSize: 9, ...mono, color: 'var(--forgotten)', lineHeight: 1.45, flex: 1 }}>
              {storageError}
            </span>
            <button onClick={dismissStorageError} aria-label="Cerrar aviso"
              style={{ fontSize: 10, lineHeight: 1, padding: 2, color: 'var(--forgotten)' }}>✕</button>
          </div>
        )}

        {/* Search */}
        <SearchBar query={query} onChange={setQuery} isSearching={isSearching} isAiMode={isAiMode} />

        {/* Filter bar — wrapping */}
        <div style={{ display: 'flex', flexWrap: 'wrap', marginLeft: -4 }}>
          {filters.map((f) => (
            <Badge key={f.key} label={f.label} color={f.color}
              active={filter === f.key} count={f.count}
              onClick={() => { setFilter(f.key); setShowDuplicates(false); setShowFocus(false); setShowSettings(false); }} />
          ))}
        </div>

        {/* Tag filter chips */}
        {tagDefinitions.length > 0 && !isSpecialView && (
          <div style={{ display: 'flex', gap: 4, paddingBottom: 6, marginTop: 4, overflowX: 'auto', scrollbarWidth: 'none' }}>
            {tagFilter && (
              <button onClick={() => setTagFilter(null)}
                style={{ ...chip('var(--text-muted)'), fontSize: 8, padding: '1px 5px' }}>✕ tag</button>
            )}
            {tagDefinitions.map((t) => (
              <button key={t.id}
                onClick={() => setTagFilter(tagFilter === t.id ? null : t.id)}
                style={{ ...chip(t.color, tagFilter === t.id), fontSize: 8, padding: '1px 6px' }}>
                {t.name}
              </button>
            ))}
          </div>
        )}
      </header>

      {/* ── Panels ───────────────────────────────────────────────────────── */}
      {showSettings && settings && (
        <SettingsPanel settings={settings} tagDefinitions={tagDefinitions}
          onSave={saveSettings} onSaveTagDefs={saveTagDefs} />
      )}

      {showDuplicates && duplicates.length > 0 && (
        <DuplicatePanel groups={duplicates} allTabs={allLiveTabs}
          onClose={() => setShowDuplicates(false)}
          onCloseDups={(keepId, closeIds) => {
            closeDuplicates(keepId, closeIds);
            scheduleSync();
          }} />
      )}

      {showFocus && !focusState?.active && (
        <FocusModal allTabs={allLiveTabs} workspaces={workspaces}
          onStart={async (ids, dur, pom) => {
            // Antes de startFocus a propósito: START_FOCUS cierra las tabs que
            // quedan fuera del set. Pedir después dejaría al usuario sin tabs y
            // sin bloqueo si dice que no.
            if (!settings || !(await requestFocusPermission(settings))) return false;
            startFocus(ids, dur, pom);
            setShowFocus(false);
            return true;
          }}
          onClose={() => setShowFocus(false)} />
      )}

      {focusState?.active && showFocus && (
        <div style={{
          padding: '10px 14px', background: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border)',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: 10, ...mono, color: '#FF4A4A' }}>
              🎯 Focus activo
              {focusState.pomodoroEnabled && <> · <FocusCountdown focusState={focusState} suffix=" restantes" /></>}
            </span>
            <button onClick={() => { endFocus(); setShowFocus(false); }}
              style={{ ...chip('var(--forgotten)'), padding: '3px 8px', fontSize: 9 }}>
              Salir del focus
            </button>
          </div>
        </div>
      )}

      {/* ── Main content ─────────────────────────────────────────────────── */}
      {filter === 'workspaces' && (
        <WorkspacesView
          workspaces={workspaces} allTabs={allLiveTabs}
          onSelectWorkspace={(id) => {
            setWorkspaceFilter(id === workspaceFilter ? null : id);
            setFilter('all');
          }}
          onSave={saveWorkspacesData}
        />
      )}

      {filter === 'sessions' && (
        <SessionsView
          sessions={sessions} allTabs={allLiveTabs}
          onSave={saveCurrentSession} onRestore={restoreSession} onDelete={deleteSession}
        />
      )}

      {filter === 'stats' && settings && (
        <StatsView timeTracking={timeTracking} settings={settings} />
      )}

      {filter === 'closed' && (
        <ClosedTabsView closedTabs={closedTabs} onRestore={restoreClosedTab} onClear={clearClosedHistory} />
      )}

      {!isSpecialView && (
        <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
        {/* La lista manda: nunca baja de 320px. El riel es el que cede ancho
            —flexShrink 1 contra el 0 de antes— porque perder densidad en el
            riel es barato y perderla en la lista es la feature. */}
        <main style={{ flex: 1, minWidth: 320, overflowY: 'auto', overflowX: 'hidden' }}>
          {workspaceFilter && (
            <div style={{ padding: '4px 14px', background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)', display: 'flex', gap: 6, alignItems: 'center' }}>
              <span style={{ fontSize: 9, ...mono, color: 'var(--text-muted)' }}>
                Workspace: {workspaces.find((w) => w.id === workspaceFilter)?.name}
              </span>
              <button onClick={() => setWorkspaceFilter(null)}
                style={{ fontSize: 8, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer' }}>✕</button>
            </div>
          )}

          {selectionMode && selectedIds.size > 0 && (
            <div style={{
              display: 'flex', gap: 6, padding: '6px 14px', alignItems: 'center',
              background: 'var(--bg-elevated)', borderBottom: '1px solid var(--border)',
              position: 'sticky', top: 0, zIndex: 10,
            }}>
              <span style={{ fontSize: 9, ...mono, color: 'var(--text-muted)', flex: 1 }}>
                {selectedIds.size} seleccionadas
              </span>
              <button onClick={() => {
                bulkArchive(Array.from(selectedIds));
                exitSelection();
              }} style={{ ...chip('var(--forgotten)', true), padding: '3px 8px', fontSize: 8 }}>
                archivar todas
              </button>
              <button onClick={() => setSelectedIds(new Set(displayedTabs.map((t) => t.id)))}
                style={{ ...chip('var(--text-muted)'), padding: '3px 8px', fontSize: 8 }}>
                seleccionar todo
              </button>
              <button onClick={exitSelection}
                style={{ fontSize: 9, color: 'var(--text-muted)', background: 'none', border: 'none', cursor: 'pointer' }}>✕</button>
            </div>
          )}

          {isEmpty ? (
            <EmptyState query={query} />
          ) : (
            <>
              {displayedTabs.map((tab) => compactMode ? (
                <CompactTabCard
                  key={tab.id} tab={tab} now={now}
                  selected={selectedIds.has(tab.id)}
                  onSelect={() => toggleSelect(tab.id)}
                  selectionMode={selectionMode}
                  onFocus={() => focusTab(tab.id, tab.windowId)}
                  onArchive={() => archiveTab(tab)}
                />
              ) : (
                <TabCard
                  key={tab.id} tab={tab} now={now}
                  onFocus={() => focusTab(tab.id, tab.windowId)}
                  onArchive={() => archiveTab(tab)}
                  onSummarize={() => requestSummary(tab.id)}
                  hasSummaryEnabled={hasSummaryEnabled}
                  urlTags={urlTags} tagDefinitions={tagDefinitions}
                  onToggleTag={(tagId) => toggleUrlTag(tab.url, tagId)}
                  settings={settings}
                  secondsToday={getDomainSecondsToday(getDomain(tab.url), timeTracking)}
                  note={tabNotes[tab.url] ?? ''}
                  onSaveNote={(n) => saveNote(tab.url, n)}
                  selected={selectedIds.has(tab.id)}
                  onSelect={() => toggleSelect(tab.id)}
                  selectionMode={selectionMode}
                />
              ))}

              {displayedArchived.length > 0 && (
                <>
                  {displayedArchived.map((tab) => (
                    <ArchivedCard key={tab.id} tab={tab}
                      onDelete={() => deleteFromArchive(tab.id)}
                      onRestore={() => restoreFromArchive(tab.id)}
                      onEditTitle={(title) => editArchivedTitle(tab.id, title)} />
                  ))}
                  <div style={{ padding: '8px 14px', display: 'flex', justifyContent: 'flex-end', borderTop: '1px solid var(--border)' }}>
                    <button onClick={() => {
                      if (confirm(`¿Borrar ${displayedArchived.length} tabs archivadas?`)) clearAllArchive();
                    }} style={{ ...chip('var(--forgotten)'), padding: '3px 8px' }}>
                      BORRAR TODO EL ARCHIVO
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </main>

        {/* El riel se DESMONTA debajo de 640px, no se esconde: un display:none
            seguiría montando sus componentes y corriendo sus efectos. */}
        {wideLayout && (
          <SideRail
            focusScore={focusScore}
            duplicates={duplicates}
            allTabs={allLiveTabs}
            onCloseDups={(keepId, closeIds) => { closeDuplicates(keepId, closeIds); scheduleSync(); }}
            timeTracking={timeTracking}
            settings={settings}
          />
        )}
        </div>
      )}

      {/* ── Footer ───────────────────────────────────────────────────────── */}
      <footer style={{
        flexShrink: 0, padding: '5px 14px', borderTop: '1px solid var(--border)',
        background: 'var(--bg-surface)', display: 'flex', alignItems: 'center', gap: 10,
      }}>
        {/* Distraction bar — se mueve al riel cuando hay lugar, no se duplica. */}
        <div style={{ display: wideLayout ? 'none' : 'flex', alignItems: 'center', gap: 5, flex: 1 }}>
          <div style={{ width: 50, height: 3, background: 'var(--bg-elevated)', borderRadius: 2, overflow: 'hidden' }}>
            <div style={{
              height: '100%',
              width: `${focusScore}%`,
              background: focusScore > 70 ? '#4AFF7A' : focusScore > 40 ? '#FF9500' : '#FF4A4A',
              transition: 'width 0.5s, background 0.5s',
            }} />
          </div>
          <span style={{ fontSize: 8, ...mono, color: 'var(--text-muted)' }}>
            Foco {focusScore}% <span style={{ opacity: 0.6 }}>(tabs)</span>
          </span>
        </div>

        {/* Status dots */}
        {([
          { status: 'active',    count: stats.active    },
          { status: 'dormant',   count: stats.dormant   },
          { status: 'forgotten', count: stats.forgotten  },
        ] as const).map(({ status, count }) => (
          <div key={status} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <Dot status={status} />
            <span style={{ fontSize: 9, ...mono, color: statusColor(status) }}>{count}</span>
          </div>
        ))}

        <span style={{
          fontSize: 8, ...mono, color: 'var(--text-muted)', letterSpacing: '0.08em',
        }}>TABZERO v1.1</span>
      </footer>
    </div>
  );
}
