// Shared by the hb ui colour tests (not a test file itself): the four palettes read from a page's base style, and the
// WCAG 2 contrast of two hex colours.

// The four palettes of `style`, each a map of `--name` to value. A token a later block does not set keeps its earlier
// value, as the cascade does.
export function palettes(style) {
  // `--name:value` declarations of the first block that `head` opens.
  const tokens = (head) => {
    const at = style.indexOf(head);
    if (at < 0) return {};
    const body = style.slice(at + head.length, style.indexOf('}', at));
    return Object.fromEntries(body.split(';').map((d) => d.trim()).filter((d) => d.startsWith('--'))
      .map((d) => [d.slice(0, d.indexOf(':')), d.slice(d.indexOf(':') + 1).trim()]));
  };
  const light = tokens(':root{');
  const lightChosen = tokens(':root[data-theme=light]{');
  const darkChosen = tokens(':root[data-theme=dark]{');
  const darkSystem = tokens('@media (prefers-color-scheme: dark){:root:not([data-theme]){');
  const greenChosen = tokens(':root[data-theme=green]{');
  const greenDarkSystem = tokens('@media (prefers-color-scheme: dark){:root[data-theme=green]{');
  const dark = { ...light, ...darkChosen };
  const green = { ...light, ...greenChosen };
  const greenDark = { ...green, ...greenDarkSystem };
  return { light, lightChosen, darkChosen, darkSystem, greenChosen, greenDarkSystem, dark, green, greenDark,
    PALETTES: [['Light', light], ['Dark', dark], ['Green', green], ['Green dark', greenDark]] };
}

export const HEX = /^#[0-9a-f]{3}([0-9a-f]{3})?$/;

// WCAG 2 relative luminance and contrast ratio of two #rgb or #rrggbb colours.
export function luminance(hex) {
  let h = hex.slice(1);
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// A style's rules, each as [selectors, declarations], selectors split at top-level commas; a rule inside an at-rule
// block is listed as its own rule.
export function rules(css) {
  return [...css.replace(/\/\*[^]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim().split(/,(?![^(]*\))/).map((s) => s.trim()), m[2]]);
}
