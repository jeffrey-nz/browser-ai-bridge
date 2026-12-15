//[[ THE LAST FEW TURNS PER PROVIDER, for the dashboard: did it answer, how long did it take,
//   what went wrong last. In memory only: it answers "how is it doing right now", and a
//   restart starting it empty is the honest answer to that. ]]
const KEEP = 30;
const turns = new Map(); // providerId -> [{ at, ok, ms, error, label }]

export function recordTurn(providerId, { ok, ms, error = null, label = null }) {
  if (!providerId) return;
  const list = turns.get(providerId) ?? [];
  list.push({ at: Date.now(), ok: !!ok, ms: Math.round(ms), error, label });
  if (list.length > KEEP) list.splice(0, list.length - KEEP);
  turns.set(providerId, list);
}

/** Per provider: counts, median answer time, the last turn and the last failure. */
export function turnSummary() {
  const out = {};
  for (const [id, list] of turns) {
    const okMs = list
      .filter((t) => t.ok)
      .map((t) => t.ms)
      .sort((a, b) => a - b);
    const failures = list.filter((t) => !t.ok);
    out[id] = {
      turns: list.length,
      ok: okMs.length,
      failed: failures.length,
      medianMs: okMs.length ? okMs[Math.floor(okMs.length / 2)] : null,
      last: list[list.length - 1],
      lastFailure: failures[failures.length - 1] ?? null,
    };
  }
  return out;
}

export function resetTurnLog() {
  turns.clear();
}
