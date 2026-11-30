// DeepSeek's published table, read from https://api-docs.deepseek.com/quick_start/pricing on 2026-11-30: cache hit
// 0.006 peak / 0.003 off-peak, cache miss 0.30 / 0.15, output 1.20 / 0.60 USD per 1M tokens. Peak (01:00-04:00 and
// 06:00-10:00 UTC, Monday to Friday) costs double, so the off-peak hours are DeepSeek's half price. The values stay in
// thousandths of a USD (6 is 0.006 USD) so the sum is exact.
const RATES = {
  peak: { cacheRead: 6, cacheMiss: 300, output: 1200 },
  offPeak: { cacheRead: 3, cacheMiss: 150, output: 600 },
};

// A step is on DeepSeek when it is bound to provider claude with a requested deepseek-* model.
export const isDeepseekStep = (step) => step?.provider === 'claude'
  && typeof step?.model === 'string' && step.model.startsWith('deepseek-');

// Peak when the step's UTC start is in 01:00-04:00 or 06:00-10:00, Monday to Friday. A missing or unreadable
// start is peak too: the higher rate never understates an unknown time.
export function isPeak(start) {
  if (start === null || start === undefined || start === '') return true;
  const at = new Date(start);
  if (Number.isNaN(at.getTime())) return true;
  const hour = at.getUTCHours();
  return at.getUTCDay() >= 1 && at.getUTCDay() <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10));
}

const count = (x) => Number.isInteger(x) && x >= 0;

// The price of one step in USD from its token split and start, rounded half up to six decimals. The cache reads pay
// the hit rate, the rest of the input the miss rate (cache writes have no rate of their own) and the output its own.
// Null when the split is missing or invalid, so the caller keeps the provider's figure.
export function deepseekPrice(split, start) {
  if (!split || !count(split.input) || !count(split.cacheRead) || !count(split.output) || split.cacheRead > split.input) return null;
  const rate = isPeak(start) ? RATES.peak : RATES.offPeak;
  const thousandths = split.cacheRead * rate.cacheRead + (split.input - split.cacheRead) * rate.cacheMiss + split.output * rate.output;
  // A thousandth of a USD per 1M tokens is 1e-9 USD per token, so six decimals are the nearest thousand.
  return Number((Math.floor((thousandths + 500) / 1000) / 1e6).toFixed(6));
}
