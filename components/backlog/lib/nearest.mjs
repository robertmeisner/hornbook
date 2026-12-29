// The name meant by a mistyped word, shared by hb and the task script (DH-820, DH-3065): the one within two edits, where
// two swapped letters or the beginning of a name count as one, or null.
export function nearest(word, names) {
  const dist = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
    return b.startsWith(a) ? Math.min(1, d[a.length][b.length]) : d[a.length][b.length];
  };
  const [best] = names.map((n) => [n, dist(word, n)]).sort((x, y) => x[1] - y[1] || x[0].length - y[0].length);
  return best && best[1] <= 2 && best[1] < word.length ? best[0] : null;
}
