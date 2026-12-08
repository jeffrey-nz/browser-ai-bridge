import { eventBus } from "#web/eventBus.js";

//[[ THE LIVE FEED: what the bridge is doing, as it happens. Everything already goes out on the
//   one "sync_event" bus (/api/sync streams it): cooldowns, captchas, session states. This adds
//   the turns and the sessions, and keeps the last KEEP events so a dashboard opened now has the
//   recent history rather than a blank feed. In memory only, like turnLog.js. ]]

const KEEP = 200;
const ring = [];

eventBus.on("sync_event", (e) => {
  ring.push({ ...e, timestamp: e.timestamp ?? Date.now() });
  if (ring.length > KEEP) ring.splice(0, ring.length - KEEP);
});

/** Put one event on the bus (and so on /api/sync, the dashboard feed and the backlog). */
export function emitFeed(type, fields = {}) {
  eventBus.emit("sync_event", { type, timestamp: Date.now(), ...fields });
}

/** The recent events, oldest first. */
export function feedBacklog() {
  return ring.slice();
}

/** Every event from now on; returns the unsubscribe. */
export function onFeed(listener) {
  const wrapped = (e) =>
    listener({ ...e, timestamp: e.timestamp ?? Date.now() });
  eventBus.on("sync_event", wrapped);
  return () => eventBus.off("sync_event", wrapped);
}

export function _resetFeed() {
  ring.length = 0;
}
