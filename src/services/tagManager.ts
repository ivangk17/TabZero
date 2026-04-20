import type { TagDef } from '../types';

export function getTagsForUrl(url: string, urlTags: Record<string, string[]>): string[] {
  return urlTags[url] ?? [];
}

export function toggleTag(
  url: string,
  tagId: string,
  urlTags: Record<string, string[]>
): Record<string, string[]> {
  const current = urlTags[url] ?? [];
  const next = current.includes(tagId)
    ? current.filter((id) => id !== tagId)
    : [...current, tagId];
  const updated = { ...urlTags };
  if (next.length === 0) {
    delete updated[url];
  } else {
    updated[url] = next;
  }
  return updated;
}

export function findTagDef(tagId: string, defs: TagDef[]): TagDef | undefined {
  return defs.find((d) => d.id === tagId);
}

export function createTagDef(name: string, color: string): TagDef {
  return { id: crypto.randomUUID(), name: name.trim(), color };
}

export const TAG_COLORS = [
  '#4A9EFF', '#FF4A4A', '#4AFF7A', '#A855F7',
  '#FF9500', '#4DFFD2', '#FF6B9D', '#FFD700',
];
