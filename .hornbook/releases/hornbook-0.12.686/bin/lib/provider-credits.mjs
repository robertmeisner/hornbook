// A provider account with no credits left, told from a failed step's error text by the providers' own wordings (DH-2417,
// DH-2421). Only these exact substrings count: a broader match would also catch Codex's "purchase more credits" usage-limit
// text. A balance does not refill on a timer, so the route hold keeps such a failure until it is cleared. OpenAI's
// `insufficient_quota` code also answers a reached hard spending limit, which does not refill on a timer either.
// components/workflows/.shared/gate.mjs keeps its own copy, since a release copies it apart from this library;
// test/provider-credits-stop.test.mjs keeps the two equal.
export const CREDITS_WORDINGS = ['Credit balance is too low', 'Insufficient Balance', 'prepayment credits are depleted', 'You have no credits remaining', 'insufficient_quota'];

// The recognised wording a text holds, or null. Provider errors may echo credentials or paths, so only this is ever quoted.
export const creditsWording = (text) => CREDITS_WORDINGS.find((w) => String(text ?? '').includes(w)) ?? null;

// The first step whose error text holds a credits wording, as { step, wording }, or null.
export function creditsOf(nodeErrors) {
  for (const [step, message] of Object.entries(nodeErrors ?? {})) {
    const wording = typeof message === 'string' ? creditsWording(message) : null;
    if (wording) return { step, wording };
  }
  return null;
}

// The credits stop on one line: the failed step, the provider's recognised words and the way forward.
export const creditsLine = ({ step, wording }, actor) => `provider account has no credits at ${step}: "${wording}"; add credits to the account or use another provider, then clear the route hold with hb run --clear-route-hold <route> --as ${actor || '<you>'}`;
