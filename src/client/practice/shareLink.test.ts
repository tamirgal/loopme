import { it, expect } from 'vitest';
import { newPracticeVideo } from '../../shared/practice';
import { packLibrary, unpackLibrary } from './shareLink';
import { validateBackup } from './api';

it('round-trips compact records, Unicode, arbitrary imported IDs and date formats', () => {
  const date = '2026-04-14T09:00:00+02:00';
  const { loops, ...video } = newPracticeVideo('aaaaaaaaaaa', date);
  const base = { name: '旋律 🎸', notes: 'שקט', startMs: 100, endMs: null, createdAt: date, updatedAt: date };
  const uuid = '73bac559-bece-463d-a839-794974839c85';
  const backup = validateBackup({ format: 'LoopMe', version: 1,
    videos: [{ ...video, speed: 0.825, lastLoopId: uuid, tags: [], tagsRev: 0 }, { ...video, videoId: 'bbbbbbbbbbb', lastLoopId: 'old' }],
    items: [{ ...base, id: uuid, videoId: video.videoId, endMs: 602, tags: ['slow'],
      score: [{ id: uuid, at: 200, release: 400, midi: 63, string: 2, fret: 8, step: 1, accidental: 1,
        grace: [{ midi: 62, string: 2, fret: 7 }, { midi: 64 }] },
        { id: crypto.randomUUID(), at: 251, release: null, midi: null, cue: { kind: 'chord', text: 'D♭maj7/F' } },
        { id: crypto.randomUUID(), at: 251, release: 390, midi: null, cue: { kind: 'text', text: 'Let it ring 🎸' } },
        { id: crypto.randomUUID(), at: 100, release: null, midi: null, keySignature: 'E♭ major' },
        { id: crypto.randomUUID(), at: 250, release: null, midi: null, bar: { meter: '4/4', tuplets: [8, 3, 5, 0], pickup: { at: 200, slots: 2 } } },
        { id: crypto.randomUUID(), at: 602, release: null, midi: null, bar: { meter: '6/8', tuplets: [] } },
        { id: crypto.randomUUID(), at: 400, release: 500, midi: null }] },
      { ...base, id: 'cue/01', videoId: 'bbbbbbbbbbb' }] });
  expect(unpackLibrary(packLibrary(backup))).toEqual(backup);
  const withSextuplet = { ...backup, items: backup.items.map(item => ({
    ...item, score: item.score?.map(note => note.bar?.meter === '4/4'
      ? { ...note, bar: { ...note.bar, tuplets: [8, 6, 5, 7] } }
      : note),
  })) };
  const sextupletLink = validateBackup(withSextuplet);
  expect(unpackLibrary(packLibrary(sextupletLink))).toEqual(sextupletLink);
  const dated = { ...backup, videos: backup.videos.map(video => ({ ...video, youtubeDate: '2020-02-29' })) };
  expect(unpackLibrary(packLibrary(dated))).toEqual(backup);
  const starred = { ...backup, items: backup.items.map(item => ({ ...item, starred: true })) };
  expect(unpackLibrary(packLibrary(starred))).toEqual(backup);
  expect(() => unpackLibrary(Uint8Array.of(0x91))).toThrow();
});
