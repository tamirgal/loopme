import { describe, it, expect } from 'vitest';
import { newPracticeVideo, type PracticeLoop, type PracticeVideo } from './practice';
import {
  addTags, artistSuggestions, buildLibrary, libraryUrl, neighbour, noteContext, normalizeTag, normalizeTags, parseLibraryUrl, parseTagInput,
  removeTag, searchLibrary, tagSuggestions, EMPTY_QUERY, tagVocabulary, suggestTags, unionTags,
} from './practiceLibrary';

const loop = (id: string, name: string, startMs: number, endMs: number | null, extra: Partial<PracticeLoop> = {}): PracticeLoop =>
  ({ id, name, notes: '', startMs, endMs, createdAt: 't', updatedAt: 't', ...extra });
const video = (id: string, title: string, channel: string, loops: PracticeLoop[], extra: Partial<PracticeVideo> = {}): PracticeVideo =>
  ({ ...newPracticeVideo(id, '2026-01-01T00:00:00Z'), title, channel, loops, ...extra });

const VIDEOS = [
  video('aaaaaaaaaaa', 'Cordy Fusion Lick Lesson', 'G66', [
    loop('a1', 'Bend lick', 10_000, 20_000, { notes: 'Watch the pre-bend on the second note, keep it slow', tags: ['bends', 'slow'] }),
    loop('a2', 'Intro', 1_000, null, { tags: ['intro'] }),
  ], { artist: 'John Nathan Cordy' }),
  video('bbbbbbbbbbb', 'Sweep picking basics', 'Guitar Channel', [
    loop('b1', 'Intro', 5_000, 9_000, { notes: 'alternate picking warmup', tags: ['slow', 'picking'] }),
  ], { artist: 'Someone Else' }),
  video('ccccccccccc', 'Old record', 'Legacy Uploader', [loop('c1', 'Old loop', 2_000, 4_000, { notes: 'predates tags' })]),   // no artist, no tags: an old record
];
const LIB = buildLibrary(VIDEOS);

describe('tags', () => {
  it('normalise: trim, strip #, collapse space, lower-case, bound', () => {
    expect(normalizeTag('  #Alt   Picking ')).toBe('alt picking');
    expect(normalizeTag('###')).toBe('');
    expect(normalizeTag('x'.repeat(80))).toHaveLength(32);
  });
  it('de-duplicate case-insensitively, keep first-seen order, drop junk, cap the count', () => {
    expect(normalizeTags(['Slow', 'slow', '#SLOW', 'bends', '', 5 as unknown as string])).toEqual(['slow', 'bends']);
    expect(normalizeTags(undefined)).toEqual([]);
    expect(normalizeTags(Array.from({ length: 30 }, (_, i) => `t${i}`))).toHaveLength(12);
  });
  it('typed input: comma separated, add and remove', () => {
    expect(parseTagInput('slow, #Alt Picking ,slow')).toEqual(['slow', 'alt picking']);
    expect(addTags(['slow'], 'Slow, bends')).toEqual(['slow', 'bends']);
    expect(removeTag(['slow', 'bends'], 'slow')).toEqual(['bends']);
  });
  it('suggestions: most used first, narrowed by prefix, never ones already chosen', () => {
    expect(tagSuggestions(LIB)[0]).toBe('slow');
    expect(tagSuggestions(LIB, 'pi')).toEqual(['picking']);
    expect(tagSuggestions(LIB, '', ['slow'])).not.toContain('slow');
    expect(artistSuggestions(LIB, 'cor')).toEqual(['John Nathan Cordy']);
  });
});

describe('buildLibrary', () => {
  it('reads old records (no artist, no tags) without migration', () => {
    const old = LIB.find((e) => e.loopId === 'c1')!;
    expect(old).toMatchObject({ artist: '', tags: [], channel: 'Legacy Uploader', kind: 'loop' });
  });
  it('flattens every video; a point has endMs null', () => {
    expect(LIB).toHaveLength(4);
    expect(LIB.find((e) => e.loopId === 'a2')).toMatchObject({ kind: 'point', endMs: null });
  });
  it('orders by performer, then video, then start — independent of last-opened time', () => {
    const touched = VIDEOS.map((v) => ({ ...v, lastOpenedAt: v.videoId === 'ccccccccccc' ? '2099-01-01' : v.lastOpenedAt }));
    expect(buildLibrary(touched).map((e) => e.loopId)).toEqual(LIB.map((e) => e.loopId));
    // artist (or channel when none): "G66"-less video uses artist → John…, Legacy Uploader, Someone Else
    expect(LIB.map((e) => e.loopId)).toEqual(['a2', 'a1', 'c1', 'b1']);
  });
  it('shows the video id when player metadata is missing', () => {
    const v = video('ddddddddddd', '', '', [loop('d1', 'x', 0, null)]);
    expect(buildLibrary([v])[0]).toMatchObject({ videoTitle: v.videoId, channel: '' });
  });
});

describe('searchLibrary', () => {
  const ids = (q: string, extra: Partial<typeof EMPTY_QUERY> = {}) => searchLibrary(LIB, { ...EMPTY_QUERY, q, ...extra }).map((e) => e.loopId).sort();
  it('is case-insensitive and matches every field: artist, channel, video title, name, notes, tags', () => {
    expect(ids('JOHN nathan')).toEqual(['a1', 'a2']);      // artist
    expect(ids('g66')).toEqual(['a1', 'a2']);              // channel (uploader), though the artist differs
    expect(ids('sweep')).toEqual(['b1']);                  // video title
    expect(ids('bend lick')).toEqual(['a1']);              // loop name
    expect(ids('PRE-BEND')).toEqual(['a1']);               // notes
    expect(ids('picking')).toEqual(['b1']);                // tag / title / notes
    expect(ids('legacy')).toEqual(['c1']);                 // an old record is searchable at once
  });
  it('matches a tagged passage by time or identifier across fields', () => {
    expect(ids('#BENDS 0:20 cordy pre-bend')).toEqual(['a1']);
    expect(ids('bbbbbbbbbbb:b1')).toEqual(['b1']);
  });
  it('needs ALL terms, in any order and across fields', () => {
    expect(ids('intro slow')).toEqual(['b1']);             // name "Intro" + tag "slow" — a2 is Intro but not slow
    expect(ids('slow intro cordy')).toEqual([]);
    expect(ids('cordy intro')).toEqual(['a2']);
  });
  it('overlapping names from different videos both match; empty query = everything', () => {
    expect(ids('intro')).toEqual(['a2', 'b1']);
    expect(ids('')).toHaveLength(4);
  });
  it('tag filters AND together; kind filters; combined with text', () => {
    expect(ids('', { tags: ['slow'] })).toEqual(['a1', 'b1']);
    expect(ids('', { tags: ['slow', 'bends'] })).toEqual(['a1']);
    expect(ids('', { tags: ['#SLOW'] })).toEqual(['a1', 'b1']);
    expect(ids('', { kinds: ['point'] })).toEqual(['a2']);
    expect(ids('intro', { tags: ['slow'] })).toEqual(['b1']);
  });
  it('no match → empty (a usable state), order of the full list is preserved', () => {
    expect(ids('zzz')).toEqual([]);
    expect(searchLibrary(LIB, { ...EMPTY_QUERY, tags: ['slow'] }).map((e) => e.loopId)).toEqual(['a1', 'b1']);
  });
});

describe('neighbour (previous/next walk exactly the filtered list)', () => {
  const list = searchLibrary(LIB, { ...EMPTY_QUERY, tags: ['slow'] });   // a1, b1
  it('steps within the list and stops at the ends', () => {
    expect(neighbour(list, list[0].key, 1)?.loopId).toBe('b1');
    expect(neighbour(list, list[1].key, 1)).toBeNull();
    expect(neighbour(list, list[0].key, -1)).toBeNull();
    expect(neighbour(list, list[1].key, -1)?.loopId).toBe('a1');
  });
  it('skips items the filter hides (never walks the unfiltered order)', () => {
    expect(neighbour(list, LIB[0].key /* a2, filtered out */, 1)?.loopId).toBe('a1');
    expect(neighbour(list, 'gone:key', -1)?.loopId).toBe('b1');
    expect(neighbour([], 'x', 1)).toBeNull();
  });
});

describe('library URL', () => {
  it('round-trips search, tags, kind and selection; defaults write nothing', () => {
    const url = libraryUrl({ q: ' bend ', tags: ['Slow', 'slow', 'picking'], kinds: ['loop'], videoId: 'aaaaaaaaaaa', loopId: 'a1' });
    expect(url).toBe('#/library?q=bend&tag=slow&tag=picking&kind=loop&v=aaaaaaaaaaa&i=a1');
    expect(parseLibraryUrl(url.split('?')[1])).toEqual({ q: 'bend', tags: ['slow', 'picking'], kinds: ['loop'], videoId: 'aaaaaaaaaaa', loopId: 'a1' });
    expect(libraryUrl({})).toBe('#/library');
    expect(parseLibraryUrl('kind=bogus').kinds).toEqual([]);
    const multi = parseLibraryUrl('kind=starred&kind=point&kind=unknown&kind=starred');
    expect(multi.kinds).toEqual(['point', 'starred']);
    expect(libraryUrl(multi)).toBe('#/library?kind=point&kind=starred');
  });
});

describe('noteContext', () => {
  const note = `${'intro words '.repeat(20)}then the tricky pre-bend happens here ${'outro words '.repeat(20)}`;
  it('shows the window around the first matching term, else the start', () => {
    expect(noteContext(note, ['pre-bend'])).toContain('pre-bend');
    expect(noteContext(note, ['pre-bend']).startsWith('…')).toBe(true);
    expect(noteContext(note, ['nothing'])).toMatch(/^intro words/);
    expect(noteContext(note, [], 100).length).toBeLessThanOrEqual(101);
  });
  it('short and empty notes come back flattened / empty', () => {
    expect(noteContext('a\n\n b', [])).toBe('a b');
    expect(noteContext('  ', ['x'])).toBe('');
  });
});

import { creditsOf as _creditsOf } from './practiceLibrary';
describe('creditsOf — performer and channel are both named', () => {
  it('both, different', () => expect(_creditsOf({ artist: 'John Nathan Cordy', channel: 'G66' })).toEqual([{ label: 'Performer', value: 'John Nathan Cordy' }, { label: 'Channel', value: 'G66' }]));
  it('artist missing → channel once', () => expect(_creditsOf({ artist: '', channel: 'G66' })).toEqual([{ label: 'Channel', value: 'G66' }]));
  it('channel missing → performer only', () => expect(_creditsOf({ artist: 'X', channel: '' })).toEqual([{ label: 'Performer', value: 'X' }]));
  it('equal (case-insensitive) → one merged entry', () => expect(_creditsOf({ artist: 'G66', channel: ' g66 ' })).toEqual([{ label: 'Performer & channel', value: 'G66' }]));
  it('neither → nothing', () => expect(_creditsOf({ artist: '', channel: '' })).toEqual([]));
});


describe('video-level tags', () => {
  const V = [
    video('aaaaaaaaaaa', 'Lesson', 'Ch', [loop('a1', 'x', 0, 1000, { tags: ['Slow', 'bends'] }), loop('a2', 'y', 2000, null)], { tags: ['Cordy', 'slow'] }),
    video('bbbbbbbbbbb', 'Empty video', 'Ch', [], { tags: ['jazz standards', 'cordy'] }),
    video('ccccccccccc', 'Old', 'Ch', [loop('c1', 'z', 0, 1000)]),
  ];
  const lib = buildLibrary(V);
  it('every item inherits the video tags (dynamic union, deduped, case-folded); own tags stay separate', () => {
    const a1 = lib.find((e) => e.loopId === 'a1')!, a2 = lib.find((e) => e.loopId === 'a2')!;
    expect(a1.tags).toEqual(['bends', 'cordy', 'slow']);
    expect(a1.ownTags).toEqual(['slow', 'bends']);
    expect(a1.videoTags).toEqual(['cordy', 'slow']);
    expect(a2.tags).toEqual(['cordy', 'slow']);
    expect(lib.find((e) => e.loopId === 'c1')).toMatchObject({ tags: [], videoTags: [], ownTags: [] });   // old record
  });
  it('removing a video tag keeps a same-name tag the item was given itself', () => {
    const after = buildLibrary([{ ...V[0], tags: ['cordy'] }]);
    expect(after.find((e) => e.loopId === 'a1')!.tags).toEqual(['bends', 'cordy', 'slow']);   // "slow" survives, it is the item's own
    expect(after.find((e) => e.loopId === 'a2')!.tags).toEqual(['cordy']);                     // inherited-only "slow" is gone
  });
  it('search and tag filters see inherited tags; stats/topTags count the union', () => {
    expect(searchLibrary(lib, { ...EMPTY_QUERY, q: 'cordy' }).map((e) => e.loopId)).toEqual(['a1', 'a2']);
    expect(searchLibrary(lib, { ...EMPTY_QUERY, tags: ['cordy', 'bends'] }).map((e) => e.loopId)).toEqual(['a1']);
    expect(tagSuggestions(lib)[0]).toBe('cordy');
  });
  it('vocabulary spans video and item tags of every video, including videos with no items', () => {
    const vocab = tagVocabulary(V);
    expect(vocab.map((c) => c.tag).sort()).toEqual(['bends', 'cordy', 'jazz standards', 'slow']);
    expect(vocab.find((c) => c.tag === 'cordy')!.count).toBe(2);
    expect(vocab.find((c) => c.tag === 'slow')!.count).toBe(2);
  });
  it('suggestions match the actual query over the WHOLE vocabulary before the limit is applied', () => {
    const vocab = Array.from({ length: 50 }, (_, i) => ({ tag: `common ${i}`, count: 100 - i })).concat([{ tag: 'rare zebra', count: 1 }]);
    expect(suggestTags(vocab, 'zebra', [], 8)).toEqual(['rare zebra']);          // would be [] if limited to the top 8 first
    expect(suggestTags(vocab, '', [], 8)).toHaveLength(8);
    expect(suggestTags(vocab, 'Common  1', ['common 10'], 3)).toEqual(['common 1', 'common 11', 'common 12']);
    expect(suggestTags([{ tag: 'a slow', count: 9 }, { tag: 'slow', count: 1 }], 'slow')).toEqual(['slow', 'a slow']);   // prefix first
    expect(unionTags(['b'], ['A', 'b'])).toEqual(['a', 'b']);
  });
});

it('filters scored loops independently of category, search, and tag filters', () => {
  const entries = LIB.map(entry => entry.loopId === 'a1' ? { ...entry, hasScore: true, starred: true } : entry);
  expect(searchLibrary(entries, { ...EMPTY_QUERY, hasScore: true }).map(entry => entry.loopId)).toEqual(['a1']);
  expect(searchLibrary(entries, { ...EMPTY_QUERY, hasScore: true, kinds: ['starred'], tags: ['slow'], q: 'bend' }))
    .toHaveLength(1);
  expect(searchLibrary(entries, { ...EMPTY_QUERY, hasScore: true, kinds: ['point'] })).toEqual([]);
  expect(searchLibrary(entries, { ...EMPTY_QUERY, hasScore: true, q: 'intro' })).toEqual([]);
  expect(parseLibraryUrl(libraryUrl({ hasScore: true }).split('?')[1]).hasScore).toBe(true);
  expect(parseLibraryUrl('').hasScore).toBeUndefined();
});
