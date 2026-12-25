// The signs of the results a run left, one for each kind (`image`, `audio`, `video`), on every view; Live draws them in the
// browser too, so they stand among its files.
const paths = {
  image: 'M2 3H18V17H2Z M3 15L8 9L12 13L15 10L18 14 M13 7h1',
  audio: 'M3 8H6L11 4V16L6 12H3Z M14 7Q17 10 14 13 M16 4Q22 10 16 16',
  video: 'M2 4H13V16H2Z M13 9L18 6V14L13 11',
};

export function mediaIcons(kinds, y) {
  if (!kinds?.size) return '';
  return [...kinds].map((kind, i) => {
    const label = 'Recorded ' + kind;
    const position = y === undefined ? '' : ` x="${218 - (kinds.size - i) * 18}" y="${y}"`;
    const icon = `<svg${position} width="16" height="16" viewBox="0 0 20 20" role="img" aria-label="${label}" fill="none" stroke="var(--accent)" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">${y === undefined ? '' : `<title>${label}</title>`}<path d="${paths[kind]}"/></svg>`;
    return y === undefined ? `<span class="media-kind" title="${label}">${icon}</span>` : icon;
  }).join('');
}
