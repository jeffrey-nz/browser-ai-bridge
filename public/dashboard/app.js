// The bridge dashboard. Everything comes from GET /api/dashboard (every few seconds, and at once
// when the live feed says something changed), GET/PUT /api/dashboard/settings, and the live feed
// GET /api/dashboard/feed (Server-Sent Events: the recent backlog, then each event as it happens). Built with DOM calls, never innerHTML: provider error
// text and page titles come from websites.
"use strict";

const REFRESH_MS = 5000;
let data = null;
let settings = [];
const pending = {}; // key -> new value (string)

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "checked" || k === "disabled" || k === "value") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const $ = (id) => document.getElementById(id);
const fmtMB = (mb) =>
  mb === null || mb === undefined
    ? "—"
    : mb >= 1024
      ? `${(mb / 1024).toFixed(1)} GB`
      : `${Math.round(mb)} MB`;
const fmtSecs = (s) => {
  if (s === null || s === undefined) return "—";
  if (s < 60) return `${Math.round(s)}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${(s / 3600).toFixed(1)}h`;
  return `${(s / 86400).toFixed(1)}d`;
};
const ago = (iso) =>
  iso ? `${fmtSecs((Date.now() - new Date(iso).getTime()) / 1000)} ago` : "";

async function getJSON(url, opts) {
  const res = await fetch(url, opts);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `${res.status} ${res.statusText}`);
  return body;
}

// ---------------------------------------------------------------- header + tiles

function renderHeader() {
  const b = data.bridge;
  const ready = b.phase === "ready" && b.browser === "connected";
  const state = $("state");
  state.textContent = ready ? "ready" : `${b.phase} · browser ${b.browser}`;
  state.className = `pill ${ready ? "good" : "warn"}`;
  const s = data.system;
  $("sub").textContent =
    `${s.hostname} · port ${b.port} · up ${fmtSecs(s.bridge.uptimeSeconds)} · ` +
    `${b.activeSessions} answering of ${b.sessions} session(s) · captchas: ${b.captchaMode}`;
  $("updated").textContent =
    `updated ${new Date(data.at).toLocaleTimeString()}`;
  document.title = `${ready ? "●" : "○"} Bridge dashboard`;
}

function tile(label, value, note, level, pct) {
  return h(
    "div",
    { class: `tile ${level || ""}` },
    h("div", { class: "label" }, label),
    h("div", { class: "value" }, value),
    note ? h("div", { class: "note" }, note) : null,
    pct === undefined || pct === null
      ? null
      : h(
          "div",
          { class: "bar" },
          h("i", { style: `width:${Math.max(0, Math.min(100, pct))}%` }),
        ),
  );
}

function renderTiles() {
  const s = data.system;
  const usedPct = s.freePercent === null ? null : 100 - s.freePercent;
  const memLevel =
    s.freePercent === null
      ? ""
      : s.freePercent < 15
        ? "bad"
        : s.freePercent < 30
          ? "warn"
          : "";
  const swapPct = s.swapTotalMB ? (s.swapUsedMB / s.swapTotalMB) * 100 : null;
  const swapLevel =
    swapPct === null ? "" : swapPct > 85 ? "bad" : swapPct > 60 ? "warn" : "";
  const load1 = s.loadAverage[0];
  const loadLevel = load1 > s.cpus * 2 ? "bad" : load1 > s.cpus ? "warn" : "";
  const c = s.chrome;
  const chromeMB = c ? (c.footprintMB ?? c.rssMB) : null;
  const chromeShare =
    chromeMB && s.totalMB ? (chromeMB / s.totalMB) * 100 : null;
  const tiles = [
    tile(
      "Memory free",
      s.freePercent === null ? "—" : `${s.freePercent}%`,
      `${fmtMB(s.totalMB)} in all`,
      memLevel,
      usedPct,
    ),
    tile(
      "Swap used",
      s.swapUsedMB === null || s.swapUsedMB === undefined
        ? "—"
        : fmtMB(s.swapUsedMB),
      s.swapTotalMB ? `of ${fmtMB(s.swapTotalMB)}` : "not reported here",
      swapLevel,
      swapPct,
    ),
  ];
  if (s.compressedMB !== null && s.compressedMB !== undefined)
    tiles.push(
      tile(
        "Compressed pages",
        fmtMB(s.compressedMB),
        `held in ${fmtMB(s.compressorMB)} of RAM`,
      ),
    );
  tiles.push(
    tile(
      "Load (1 / 5 / 15 min)",
      s.loadAverage
        .map((x) => (x >= 10 ? Math.round(x) : x.toFixed(1)))
        .join(" · "),
      `${s.cpus} CPUs · machine up ${fmtSecs(s.uptimeSeconds)}`,
      loadLevel,
    ),
    tile(
      "Bridge's Chrome",
      c ? fmtMB(chromeMB) : "—",
      c
        ? `${c.processes} processes${c.footprintMB !== null ? " · footprint incl. compressed" : " · resident"}`
        : "no Chrome found on the debugging port",
      chromeShare > 35 ? "warn" : "",
      chromeShare,
    ),
    tile(
      "Bridge process",
      fmtMB(s.bridge.rssMB),
      `heap ${fmtMB(s.bridge.heapUsedMB)} · pid ${s.bridge.pid}`,
    ),
  );
  if (data.tabs)
    tiles.push(
      tile(
        "Tabs",
        String(data.tabs.total),
        `${data.tabs.inherited} not the bridge's · ${data.tabs.other} non-AI`,
      ),
    );
  $("tiles").replaceChildren(...tiles);

  const caps = data.bridge.captchas || [];
  const box = $("captchas");
  box.hidden = caps.length === 0;
  if (caps.length)
    box.replaceChildren(
      h(
        "h2",
        {},
        `Waiting on you: ${caps.length} captcha${caps.length > 1 ? "s" : ""}`,
      ),
      ...caps.map((c) =>
        h(
          "p",
          {},
          `${c.provider}: ${c.kind} (${c.detail}) — waiting ${fmtSecs(c.waitingSeconds)}, held off another ${fmtSecs(c.remainingSeconds)}. The tab is in front.`,
        ),
      ),
    );
}

// ---------------------------------------------------------------- providers

function authPill(a) {
  if (!a) return h("span", { class: "pill" }, "not checked");
  const map = {
    signedIn: ["good", "signed in"],
    signedOut: ["bad", "signed out"],
    captcha: ["warn", "captcha"],
    suspended: ["bad", "suspended"],
    unknown: ["warn", "unclear"],
  };
  const [cls, text] = map[a.state] || ["", a.state];
  return h("span", { class: `pill ${cls}`, title: a.detail || "" }, text);
}

function renderProviders() {
  const rows = data.providers
    .slice()
    .sort(
      (a, b) =>
        a.turnedOff - b.turnedOff ||
        (a.tierIndex < 0) - (b.tierIndex < 0) ||
        a.tierIndex - b.tierIndex ||
        a.name.localeCompare(b.name),
    )
    .map((p) => {
      const t = p.turns;
      const s = p.sessions;
      const last = t?.last;
      const answers = t
        ? h(
            "span",
            {},
            `${t.ok} ok`,
            t.failed
              ? h(
                  "span",
                  { class: "pill bad", style: "margin-left:6px" },
                  `${t.failed} failed`,
                )
              : null,
          )
        : h("span", { class: "muted" }, "none yet");
      const lastCell = last
        ? h(
            "td",
            {},
            h(
              "span",
              { class: `pill ${last.ok ? "good" : "bad"}` },
              last.ok ? "answered" : "failed",
            ),
            " ",
            h(
              "span",
              { class: "muted small" },
              ago(new Date(last.at).toISOString()),
            ),
            !last.ok && last.error
              ? h("span", { class: "sub" }, last.error)
              : null,
          )
        : h("td", { class: "muted" }, "—");
      const cooldown = s?.cooldown
        ? h(
            "span",
            { class: "pill warn" },
            `${fmtSecs(s.cooldownSeconds)} left`,
          )
        : s?.cooldown === null
          ? h("span", { class: "muted small" }, "n/a")
          : h("span", { class: "muted" }, "—");
      const toggle = h(
        "label",
        {
          class: "switch",
          title: p.turnedOff
            ? "Turned off: skipped in chains, refused alone"
            : "On",
        },
        h("input", {
          type: "checkbox",
          checked: !p.turnedOff,
          onchange: (e) => toggleProvider(p.id, e.target.checked),
        }),
        h("span"),
      );
      return h(
        "tr",
        { class: p.turnedOff ? "off" : "" },
        h(
          "td",
          {},
          p.url
            ? h("a", { href: p.url, target: "_blank", rel: "noopener" }, p.name)
            : p.name,
          h(
            "span",
            { class: "sub" },
            p.id,
            !p.warmed && !p.turnedOff
              ? " · not warmed (BROWSER_AI_PROVIDERS)"
              : "",
          ),
        ),
        h(
          "td",
          {},
          authPill(p.auth),
          p.auth
            ? h(
                "span",
                { class: "sub" },
                `${ago(p.auth.checkedAt)}${p.auth.detail ? ` · ${p.auth.detail}` : ""}`,
              )
            : null,
        ),
        h("td", {}, answers),
        h(
          "td",
          { class: "num" },
          t?.medianMs ? `${(t.medianMs / 1000).toFixed(1)}s` : "—",
        ),
        lastCell,
        h("td", { class: "num" }, s ? `${s.active} / ${s.total}` : "—"),
        h("td", { class: "num" }, String(p.tabs)),
        h("td", {}, cooldown),
        h(
          "td",
          { class: "num" },
          p.tierIndex >= 0 ? `#${p.tierIndex + 1}` : "—",
        ),
        h("td", {}, toggle),
      );
    });
  $("providers").tBodies[0].replaceChildren(...rows);
}

async function toggleProvider(id, on) {
  const current = new Set(
    valueOf("DISABLED_PROVIDERS").split(",").filter(Boolean),
  );
  if (on) current.delete(id);
  else current.add(id);
  await save({ DISABLED_PROVIDERS: [...current].join(",") });
}

async function recheck() {
  const btn = $("recheck");
  btn.disabled = true;
  btn.textContent = "Checking each site…";
  try {
    await getJSON("/api/auth");
  } catch (err) {
    alert(`Sign-in check failed: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.textContent = "Re-check sign-ins";
    refresh();
  }
}

// ---------------------------------------------------------------- settings

const valueOf = (key) =>
  key in pending
    ? pending[key]
    : (settings.find((s) => s.key === key)?.value ?? "");

function markChanged() {
  const n = Object.keys(pending).length;
  $("save").disabled = n === 0;
  $("save-msg").textContent = n ? `${n} unsaved change${n > 1 ? "s" : ""}` : "";
}

function setPending(key, value) {
  const s = settings.find((x) => x.key === key);
  if (s && String(s.value) === String(value)) delete pending[key];
  else pending[key] = String(value);
  markChanged();
  renderSettings();
}

function badges(s) {
  return h(
    "div",
    { class: "badges" },
    h(
      "span",
      { class: `pill ${s.live ? "good" : ""}` },
      s.live ? "live" : "after restart",
    ),
    s.source === "environment"
      ? h(
          "span",
          {
            class: "pill warn",
            title:
              "An environment variable sets this; the saved value applies when it is gone.",
          },
          "set by environment",
        )
      : s.source === "settings file"
        ? h("span", { class: "pill" }, "saved")
        : null,
  );
}

function providerIds() {
  return (data?.providers || []).map((p) => p.id).sort();
}
const nameOf = (id) => data?.providers.find((p) => p.id === id)?.name || id;

function orderEditor(s) {
  const chosen = valueOf(s.key).split(",").filter(Boolean);
  const rest = providerIds().filter((id) => !chosen.includes(id));
  const set = (list) => setPending(s.key, list.join(","));
  const item = (id, i) =>
    h(
      "li",
      {},
      h("span", { class: "muted small" }, `#${i + 1}`),
      h("span", { class: "grow" }, nameOf(id)),
      h(
        "button",
        {
          class: "tiny",
          type: "button",
          disabled: i === 0,
          onclick: () => {
            const l = [...chosen];
            [l[i - 1], l[i]] = [l[i], l[i - 1]];
            set(l);
          },
        },
        "↑",
      ),
      h(
        "button",
        {
          class: "tiny",
          type: "button",
          disabled: i === chosen.length - 1,
          onclick: () => {
            const l = [...chosen];
            [l[i + 1], l[i]] = [l[i], l[i + 1]];
            set(l);
          },
        },
        "↓",
      ),
      h(
        "button",
        {
          class: "tiny",
          type: "button",
          onclick: () => set(chosen.filter((x) => x !== id)),
        },
        "remove",
      ),
    );
  return h(
    "div",
    {},
    chosen.length
      ? h("ol", { class: "order" }, chosen.map(item))
      : h(
          "p",
          { class: "muted small" },
          "No fallback: a request is answered by the provider it names, or not at all.",
        ),
    rest.length
      ? h(
          "div",
          { class: "chips", style: "margin-top:8px" },
          h("span", { class: "muted small" }, "add:"),
          rest.map((id) =>
            h(
              "button",
              {
                class: "tiny",
                type: "button",
                onclick: () => set([...chosen, id]),
              },
              `+ ${nameOf(id)}`,
            ),
          ),
        )
      : null,
  );
}

function setEditor(s) {
  const chosen = new Set(valueOf(s.key).split(",").filter(Boolean));
  return h(
    "div",
    { class: "chips" },
    providerIds().map((id) =>
      h(
        "label",
        {},
        h("input", {
          type: "checkbox",
          checked: chosen.has(id),
          onchange: (e) => {
            if (e.target.checked) chosen.add(id);
            else chosen.delete(id);
            setPending(s.key, [...chosen].join(","));
          },
        }),
        nameOf(id),
      ),
    ),
  );
}

function inputFor(s) {
  if (s.type === "providerOrder") return orderEditor(s);
  if (s.type === "providerSet") return setEditor(s);
  if (s.type === "choice")
    return h(
      "select",
      { onchange: (e) => setPending(s.key, e.target.value) },
      s.choices.map((c) =>
        h(
          "option",
          { value: c, selected: c === valueOf(s.key) ? "" : undefined },
          c === "" ? "(off)" : c,
        ),
      ),
    );
  const isMs = s.unit === "ms";
  const shown = isMs ? Number(valueOf(s.key)) / 1000 : Number(valueOf(s.key));
  return h(
    "span",
    {},
    h("input", {
      type: "number",
      min: s.min ?? 0,
      step: isMs ? "1" : "1",
      value: String(shown),
      onchange: (e) =>
        setPending(
          s.key,
          isMs ? Math.round(Number(e.target.value) * 1000) : e.target.value,
        ),
    }),
    h("span", { class: "unit" }, isMs ? "seconds" : ""),
    h(
      "span",
      { class: "unit" },
      `default ${isMs ? Number(s.default) / 1000 : s.default}`,
    ),
  );
}

function renderSettings() {
  const groups = {};
  for (const s of settings) (groups[s.group] ??= []).push(s);
  $("settings").replaceChildren(
    ...Object.entries(groups).map(([group, list]) =>
      h(
        "div",
        { class: "group" },
        h("h3", {}, group),
        list.map((s) =>
          h(
            "div",
            { class: `setting ${s.key in pending ? "changed" : ""}` },
            h(
              "div",
              {},
              h("div", { class: "name" }, s.label),
              h("div", { class: "muted small" }, s.key),
              badges(s),
            ),
            h("div", {}, inputFor(s), h("p", { class: "muted small" }, s.help)),
          ),
        ),
      ),
    ),
  );
}

async function loadSettings() {
  const body = await getJSON("/api/dashboard/settings");
  settings = body.settings;
  $("settings-file").textContent =
    `Saved in ${body.file}. A variable set in the bridge's environment wins over the saved value.`;
  renderSettings();
}

async function save(changes = pending) {
  $("save").disabled = true;
  $("save-msg").textContent = "saving…";
  try {
    const body = await getJSON("/api/dashboard/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ changes }),
    });
    settings = body.settings;
    for (const k of Object.keys(changes)) delete pending[k];
    const notes = [];
    if (body.restartNeeded.length)
      notes.push(
        `${body.restartNeeded.join(", ")} take effect when the bridge restarts`,
      );
    if (body.keptByEnvironment.length)
      notes.push(
        `${body.keptByEnvironment.join(", ")} saved, but the bridge's environment sets them and wins`,
      );
    $("save-msg").textContent = notes.length
      ? `Saved. ${notes.join("; ")}.`
      : "Saved and applied.";
    renderSettings();
    refresh();
  } catch (err) {
    $("save-msg").textContent = `Not saved: ${err.message}`;
  } finally {
    $("save").disabled = Object.keys(pending).length === 0;
  }
}

// ---------------------------------------------------------------- live feed

const FEED_MAX = 150;
const inflight = new Map(); // provider:session -> turn_start event
let refreshSoon = null;

const clock = (ts) =>
  new Date(ts).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
const secs = (ms) => (ms == null ? "" : fmtSecs(ms / 1000));
const feedName = (id) => (id ? nameOf(id) : "bridge");

/** One event as [level, text], or null for the ones not worth a line. */
function describe(e) {
  switch (e.type) {
    case "turn_start":
      return [
        "idle",
        `asked${e.chars ? ` (${e.chars.toLocaleString()} chars)` : ""}${e.label && e.label !== "API Turn" ? ` · ${e.label}` : ""}`,
      ];
    case "turn_end":
      return e.ok
        ? [
            "good",
            `answered in ${secs(e.ms)}${e.answerChars ? ` (${e.answerChars.toLocaleString()} chars)` : ""}`,
          ]
        : ["bad", `failed after ${secs(e.ms)}: ${e.error || "unknown error"}`];
    case "session_opened":
      return ["idle", `session ${e.session} opened`];
    case "session_closed":
      return [
        e.stalled ? "warn" : "idle",
        `session ${e.session} closed${e.stalled ? " (stalled)" : ""}`,
      ];
    case "provider_cooldown":
      return e.active
        ? ["warn", `cooling down for ${fmtSecs(e.remainingSeconds)}`]
        : ["good", "cooldown over"];
    case "captcha":
      return [
        e.event === "needed" ? "bad" : "warn",
        `captcha ${e.event}${e.kind ? ` (${e.kind})` : ""}`,
      ];
    case "session_state_change": {
      const st = e.payload?.state;
      return st === "stalled" || st === "awaiting_operator"
        ? [
            "warn",
            `session ${String(e.payload.sessionId).slice(0, 8)} ${st.replace("_", " ")}`,
          ]
        : null;
    }
    case "settings_saved":
      return ["idle", `settings saved: ${(e.keys || []).join(", ")}`];
    default:
      return null;
  }
}

function addFeedLine(e) {
  const d = describe(e);
  if (!d) return;
  const [level, text] = d;
  const li = h(
    "li",
    { class: `feed-line ${level}${e.backlog ? " old" : ""}` },
    h("time", {}, clock(e.timestamp)),
    h("span", { class: "who" }, feedName(e.provider)),
    h("span", { class: "what" }, text),
  );
  const list = $("feed");
  list.prepend(li);
  while (list.children.length > FEED_MAX) list.lastChild.remove();
}

function renderInflight() {
  const box = $("inflight");
  box.replaceChildren(
    ...[...inflight.values()]
      .sort((a, b) => a.timestamp - b.timestamp)
      .map((e) =>
        h(
          "div",
          { class: "turn" },
          h("span", { class: "spin" }),
          h("b", {}, feedName(e.provider)),
          h("span", { class: "muted" }, ` session ${e.session}`),
          h("span", { class: "elapsed" }, secs(Date.now() - e.timestamp)),
        ),
      ),
  );
  box.hidden = inflight.size === 0;
}

function onEvent(e) {
  const key = `${e.provider}:${e.session}`;
  if (e.type === "turn_start") inflight.set(key, e);
  if (e.type === "turn_end" || e.type === "session_closed")
    inflight.delete(key);
  addFeedLine(e);
  renderInflight();
  // A change worth showing in the tables: fetch the overview now, not in up to 5 s.
  if (
    !e.backlog &&
    e.type !== "turn_start" &&
    e.type !== "session_state_change"
  ) {
    clearTimeout(refreshSoon);
    refreshSoon = setTimeout(refresh, 400);
  }
}

function connectFeed() {
  const live = $("live-state");
  const src = new EventSource("/api/dashboard/feed");
  src.onopen = () => {
    live.textContent = "live";
    live.className = "pill good";
  };
  src.onmessage = (m) => {
    try {
      onEvent(JSON.parse(m.data));
    } catch {
      /* a malformed line is skipped */
    }
  };
  src.onerror = () => {
    live.textContent = "reconnecting…";
    live.className = "pill warn";
    // The backlog comes again on reconnect: start the list and the in-flight turns afresh.
    $("feed").replaceChildren();
    inflight.clear();
    renderInflight();
  };
}

// ---------------------------------------------------------------- loop

async function refresh() {
  try {
    data = await getJSON("/api/dashboard");
    renderHeader();
    renderTiles();
    renderProviders();
    if (!settings.length) await loadSettings();
  } catch (err) {
    $("state").textContent = "bridge not answering";
    $("state").className = "pill bad";
    $("sub").textContent = err.message;
  }
}

$("recheck").addEventListener("click", recheck);
$("save").addEventListener("click", () => save());
refresh().then(connectFeed);
setInterval(refresh, REFRESH_MS);
setInterval(renderInflight, 1000);
