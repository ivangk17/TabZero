import type { TabRecord, Workspace } from '../types';
import { getDomain } from '../lib/utils';

export function matchWorkspace(url: string, workspaces: Workspace[]): string | undefined {
  const domain = getDomain(url);
  if (!domain) return undefined;
  return workspaces.find((ws) =>
    ws.domains.some((d) => domain === d || domain.endsWith(`.${d}`))
  )?.id;
}

export function getWorkspaceTabs(
  tabs: TabRecord[],
  workspaceId: string,
  workspaces: Workspace[]
): TabRecord[] {
  const ws = workspaces.find((w) => w.id === workspaceId);
  if (!ws) return [];
  return tabs.filter((t) => {
    const domain = getDomain(t.url);
    return ws.domains.some((d) => domain === d || domain.endsWith(`.${d}`));
  });
}

export function suggestWorkspaces(
  tabs: TabRecord[],
  workspaces: Workspace[]
): Array<{ workspace: Workspace; tabIds: number[] }> {
  return workspaces
    .map((ws) => ({
      workspace: ws,
      tabIds: getWorkspaceTabs(tabs, ws.id, workspaces).map((t) => t.id),
    }))
    .filter((s) => s.tabIds.length > 0);
}

export function createWorkspace(name: string, color: string, domains: string[]): Workspace {
  return {
    id: crypto.randomUUID(),
    name: name.trim(),
    color,
    domains: domains.map((d) => d.trim().toLowerCase().replace(/^www\./, '')),
  };
}

export const WORKSPACE_COLORS = [
  '#4DFFD2', '#4A9EFF', '#A855F7', '#FF9500',
  '#FF4A4A', '#4AFF7A', '#FF6B9D', '#FFD700',
];
