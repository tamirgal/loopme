const modifier = /maj(?:or)?|min(?:or)?|dim|aug|sus|add|omit|alt|no|m|M|[b#♭♯](?=[b#♭♯]?\d)|[\d+\-−Δø°]/u.source;
const chord = new RegExp(
  String.raw`(?<![\p{L}\p{N}_♭♯#])([A-G][b#♭♯]{0,2})((?:${modifier}|\((?:${modifier}|[, ])+\))*)(\/[A-G][b#♭♯]{0,2})?(?![\p{L}\p{N}_♭♯#])`,
  'gu',
);
const displayAccidentals = (text: string) => text.replaceAll('b', '♭').replaceAll('#', '♯');

export function displayCueText(text: string) {
  return text.replace(chord, (_, root: string, quality: string, bass = '') =>
    displayAccidentals(root) + quality.replace(/[b#]+(?=\d)/gu, displayAccidentals) + displayAccidentals(bass));
}
