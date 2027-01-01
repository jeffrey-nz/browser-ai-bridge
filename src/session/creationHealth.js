//[[ A BRIDGE THAT OPENS NOTHING STILL SAID "READY".
//
//   Seen twice: an image bridge for three hours on 2026-12-16, and a text bridge on
//   2027-01-02. Every POST /api/sessions, for every provider, ended "Session creation
//   timed out after 90s" while /api/ping answered `status: ready, browser: connected`,
//   because nothing counted the timeouts. Restarting the process cured it both times.
//
//   One slow site must not look like this, so `wedged` needs several timeouts in a row,
//   from more than one provider, with no session opened in between. It is a report for
//   whoever supervises the process; the bridge does not restart itself on it. ]]
const WEDGED_TIMEOUTS = 4;
const WEDGED_PROVIDERS = 2;

let timeouts = 0;
let since = null;
const providers = new Set();

/** A caller was told that opening a session for `providerId` ran out of time. */
export function noteCreationTimeout(providerId, now = Date.now()) {
  timeouts += 1;
  since ??= now;
  providers.add(providerId);
}

/** Any session, for any provider, was opened: the browser can still do it. */
export function noteSessionCreated() {
  timeouts = 0;
  since = null;
  providers.clear();
}

/** What /api/ping reports as `sessionCreation`. */
export function creationHealth() {
  return {
    timeoutsInARow: timeouts,
    providers: [...providers],
    since: since === null ? null : new Date(since).toISOString(),
    wedged: timeouts >= WEDGED_TIMEOUTS && providers.size >= WEDGED_PROVIDERS,
  };
}
