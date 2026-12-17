import { scoreEventDescription } from '../../../shared/score';
import type { Backup } from '../api';
import { ruleLabel } from '../routines';
import { listEntity, project, same } from './model';

type Video = Backup['videos'][number];
type Item = Backup['items'][number];
export type RecoveryChoice = 'drive' | 'device' | 'both';
export interface RecoveryRow {
  id: string;
  label: string;
  local: string;
  remote: string;
  addition: boolean;
  both: boolean;
  locked: boolean;
}
export function planRecovery(
  device: Backup,
  remote: Backup,
  conflicted: Set<string>,
  choices: Record<string, RecoveryChoice> = {},
) {
  const library = structuredClone(remote),
    rows: RecoveryRow[] = [];
  const videos = new Map(library.videos.map((v) => [v.videoId, v]));
  const key = (v: string, i: string) => JSON.stringify([v, i]);
  const items = new Map(library.items.map((i) => [key(i.videoId, i.id), i]));
  const reserved = new Set(device.items.map((i) => key(i.videoId, i.id)));
  const addVideo = (v: Video) => {
    if (!videos.has(v.videoId)) {
      const copy = structuredClone(v);
      videos.set(v.videoId, copy);
      library.videos.push(copy);
    }
  };
  const sourceVideos = new Map(device.videos.map((v) => [v.videoId, v]));
  for (const v of device.videos) {
    const dest = videos.get(v.videoId);
    const label = v.title || v.videoId;
    if (!dest) {
      const id = JSON.stringify([v.videoId, null]);
      rows.push({
        id,
        label,
        local: label,
        remote: 'Absent from Drive',
        addition: true,
        both: false,
        locked: false,
      });
      if (choices[id] === 'device') addVideo(v);
      continue;
    }
    if (Date.parse(v.lastOpenedAt) > Date.parse(dest.lastOpenedAt)) dest.lastOpenedAt = v.lastOpenedAt;
    for (const field of ['title', 'channel', 'artist', 'durationMs', 'tags', 'youtubeDate'] as const) {
      if (same(v[field], dest[field])) continue;
      const id = JSON.stringify([v.videoId, null, field]);
      const locked = conflicted.has(key(v.videoId, ''));
      rows.push({
        id,
        label: label + ' · ' + (field === 'youtubeDate' ? 'YouTube publish date' : field),
        local: JSON.stringify(v[field] ?? ''),
        remote: JSON.stringify(dest[field] ?? ''),
        addition: false,
        both: false,
        locked,
      });
      if (!locked && choices[id] === 'device') Object.assign(dest, { [field]: v[field] });
    }
  }
  const content = (i: Item) => [i.name, i.startMs, i.endMs, i.notes, i.score ?? [], !!i.starred, [...(i.tags ?? [])].sort()];
  const show = (i: Item) =>
    [i.name, i.starred ? 'Starred' : 'Unstarred', i.startMs + '–' + (i.endMs ?? 'bookmark') + ' ms',
      i.notes, ...(i.score ?? []).map(scoreEventDescription), (i.tags ?? []).join(', ')]
      .filter(Boolean)
      .join('\n');
  for (const i of device.items) {
    const id = key(i.videoId, i.id),
      existing = items.get(id);
    if (existing && same(content(existing), content(i))) continue;
    let copyId = i.id + '~shared',
      duplicate = false;
    if (existing) {
      while (items.has(key(i.videoId, copyId)) || reserved.has(key(i.videoId, copyId))) {
        const copy = items.get(key(i.videoId, copyId));
        if (copy && same(content(copy), content(i))) {
          duplicate = true;
          break;
        }
        copyId += '~';
      }
    }
    if (duplicate) continue;
    const locked = conflicted.has(id) || conflicted.has(key(i.videoId, ''));
    rows.push({
      id,
      label: (sourceVideos.get(i.videoId)?.title || i.videoId) + ' · ' + i.name,
      local: show(i),
      remote: existing ? show(existing) : 'Absent from Drive',
      addition: !existing,
      both: !!existing,
      locked,
    });
    const choice = choices[id];
    if (choice === 'device' && !locked) {
      if (existing) Object.assign(existing, structuredClone(i), { score: structuredClone(i.score) });
      else {
        addVideo(sourceVideos.get(i.videoId)!);
        library.items.push(structuredClone(i));
      }
    } else if (existing && choice === 'both') {
      const copy = { ...structuredClone(i), id: copyId };
      library.items.push(copy);
      items.set(key(i.videoId, copyId), copy);
    }
  }
  const lists = library.lists ?? [];
  for (const list of device.lists ?? []) {
    const existing = lists.find((l) => l.id === list.id);
    if (existing && same(list, existing)) continue;
    const id = key(listEntity(list.id), '');
    const locked = conflicted.has(id);
    const describe = (l: typeof list) =>
      [
        l.name,
        ruleLabel(l.rule) + ' · ' + (l.speed ?? 1) + '×',
        ...l.items.map(
          (item, i) => i + 1 + '. ' + item.name + (item.skipped ? ' · Skip' : item.rule ? ' · ' + ruleLabel(item.rule) : ''),
        ),
      ].join('\n');
    let copyId = list.id + '~shared';
    while (lists.some((l) => l.id === copyId) || device.lists?.some((l) => l.id === copyId)) {
      if (lists.some((l) => l.id === copyId && same({ ...l, id: list.id }, list))) break;
      copyId += '~';
    }
    if (lists.some((l) => l.id === copyId && same({ ...l, id: list.id }, list))) continue;
    rows.push({
      id,
      label: 'Practice list · ' + list.name,
      local: describe(list),
      remote: existing ? describe(existing) : 'Absent from Drive',
      addition: !existing,
      both: !!existing,
      locked,
    });
    if (!locked && choices[id] === 'device') {
      if (existing) Object.assign(existing, structuredClone(list));
      else lists.push(structuredClone(list));
    }
    if (existing && choices[id] === 'both') lists.push({ ...structuredClone(list), id: copyId });
  }
  if (lists.length) {
    library.version = 2;
    library.lists = lists;
  }
  return { rows, library };
}
export function recoveryFingerprint(library: Backup) {
  return JSON.stringify([...project(library)].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}
