const quantity = value => Number.isSafeInteger(value) && value >= 0;
const measured = usage => quantity(usage?.nanoUsd) && quantity(usage?.tokens);
const add = (a, b) => ({ nanoUsd: a.nanoUsd + b.nanoUsd, tokens: a.tokens + b.tokens });
const exceeds = (value, limit) => !measured(value) || value.nanoUsd > limit.nanoUsd || value.tokens > limit.tokens;

// The gateway holds one journal lease. persist must durably write before returning and must throw on any failure.
export function accounting({ limits, state, persist }) {
  if (!measured(limits?.day) || !measured(limits?.run) || !measured(state?.day) || !measured(state?.run)
      || typeof persist !== 'function' || typeof state.stopped !== 'boolean' || !Array.isArray(state.pending)) {
    throw new Error('Benchmark limits or recorded usage unavailable');
  }
  const dayLimit = { ...limits.day };
  const runLimit = { ...limits.run };
  let day = { ...state.day };
  let run = { ...state.run };
  let stopped = state.stopped || state.pending.length > 0 || exceeds(day, dayLimit) || exceeds(run, runLimit);
  const pending = new Map();
  const save = () => {
    try {
      persist(structuredClone({ day, run, stopped, pending: [...pending] }));
    } catch {
      stopped = true;
      throw new Error('Benchmark reservation journal unavailable');
    }
  };

  return {
    reserve(id, bound) {
      if (stopped) throw new Error('Benchmark accounting has stopped');
      if (typeof id !== 'string' || !id || pending.has(id) || !measured(bound) || bound.tokens === 0) {
        throw new Error('Benchmark request bound unavailable');
      }
      let outstanding = bound;
      for (const reservation of pending.values()) outstanding = add(outstanding, reservation);
      if (exceeds(add(day, outstanding), dayLimit) || exceeds(add(run, outstanding), runLimit)) {
        throw new Error('Benchmark request exceeds remaining budget');
      }
      pending.set(id, { ...bound });
      save();
    },
    reconcile(id, actual) {
      const bound = pending.get(id);
      if (!bound) throw new Error('Benchmark request has no reservation');
      if (!measured(actual)) {
        stopped = true;
        save();
        throw new Error('Benchmark actual usage unavailable');
      }
      const nextDay = add(day, actual);
      const nextRun = add(run, actual);
      if (!measured(nextDay) || !measured(nextRun)) {
        stopped = true;
        save();
        throw new Error('Benchmark usage exceeds representable totals');
      }
      day = nextDay;
      run = nextRun;
      pending.delete(id);
      stopped ||= exceeds(actual, bound) || exceeds(day, dayLimit) || exceeds(run, runLimit);
      save();
    },
  };
}

// The fixed provider route must enforce these input and output ceilings, including billed reasoning and cache tokens.
export function requestBound(pricing, { inputLimit, outputLimit } = {}) {
  if (!quantity(pricing?.maxInputNanoUsd) || !quantity(pricing?.maxOutputNanoUsd) ||
      !quantity(inputLimit) || inputLimit < 1 || !quantity(outputLimit) || outputLimit < 1) {
    throw new Error('Benchmark request pricing or token ceiling unavailable');
  }
  const bound = {
    nanoUsd: inputLimit * pricing.maxInputNanoUsd + outputLimit * pricing.maxOutputNanoUsd,
    tokens: inputLimit + outputLimit,
  };
  if (!measured(bound)) throw new Error('Benchmark request bound is out of range');
  return bound;
}
