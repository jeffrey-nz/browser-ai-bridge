import os from "node:os";
import fs from "node:fs";
import process from "node:process";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const MB = 1024 * 1024;

//[[ HOW MUCH MEMORY IS THERE, AND HOW MUCH IS THE BRIDGE'S CHROME USING.
//
//   On macOS a process's RSS badly undercounts it: on 2026-12-08 an 8 GB laptop had ~18 GB of
//   pages in the compressor and 8.8 GB of swap while every process looked small by RSS. So on
//   macOS the Chrome figure is `top`'s footprint (MEM: resident + compressed), and the machine
//   figures come from memory_pressure, vm.swapusage and vm_stat. Elsewhere: /proc/meminfo on
//   Linux, os.freemem() as the floor. Every source is optional; a missing one is null, never
//   a made-up zero. Cached briefly, because `top -l 1` takes about a second. ]]

const CACHE_MS = 10_000;
let cached = null;

async function sh(cmd, args, timeout = 4000) {
  try {
    const { stdout } = await run(cmd, args, { timeout, maxBuffer: 8 * MB });
    return stdout;
  } catch {
    return null;
  }
}

function parseSize(v) {
  const m = /^([\d.]+)([BKMG])\+?$/.exec(String(v).trim());
  if (!m) return null;
  return Number(m[1]) * { B: 1 / MB, K: 1 / 1024, M: 1, G: 1024 }[m[2]];
}

/** pid → { ppid, rssMB, args } for every process (ps is on macOS and Linux). */
async function processTable() {
  const out = await sh("ps", ["-axo", "pid=,ppid=,rss=,args="]);
  if (!out) return null;
  const table = new Map();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m)
      table.set(Number(m[1]), {
        ppid: Number(m[2]),
        rssMB: Number(m[3]) / 1024,
        args: m[4],
      });
  }
  return table;
}

/** The bridge's Chrome: the process listening on its debugging port, and all its children. */
export function chromeTree(table, cdpPort) {
  const root = [...table.entries()].find(
    ([, p]) =>
      p.args.includes(`--remote-debugging-port=${cdpPort}`) &&
      !/Helper|--type=/.test(p.args),
  );
  if (!root) return [];
  const pids = new Set([root[0]]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const [pid, p] of table)
      if (!pids.has(pid) && pids.has(p.ppid)) {
        pids.add(pid);
        grew = true;
      }
  }
  return [...pids];
}

async function macFootprints() {
  const out = await sh(
    "top",
    ["-l", "1", "-n", "600", "-stats", "pid,mem"],
    6000,
  );
  if (!out) return null;
  const map = new Map();
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\S+)\s*$/.exec(line);
    if (m) map.set(Number(m[1]), parseSize(m[2]));
  }
  return map;
}

async function macMachine() {
  const [pressure, swap, vm] = await Promise.all([
    sh("memory_pressure", []),
    sh("sysctl", ["-n", "vm.swapusage"]),
    sh("vm_stat", []),
  ]);
  const freePct = pressure && /free percentage:\s*(\d+)%/.exec(pressure);
  const used = swap && /used = ([\d.]+)M/.exec(swap);
  const total = swap && /total = ([\d.]+)M/.exec(swap);
  const page = vm && /page size of (\d+) bytes/.exec(vm);
  const stored = vm && /stored in compressor:\s+(\d+)/.exec(vm);
  const occupied = vm && /occupied by compressor:\s+(\d+)/.exec(vm);
  const pageMB = page ? Number(page[1]) / MB : null;
  return {
    freePercent: freePct ? Number(freePct[1]) : null,
    swapUsedMB: used ? Number(used[1]) : null,
    swapTotalMB: total ? Number(total[1]) : null,
    compressedMB:
      stored && pageMB ? Math.round(Number(stored[1]) * pageMB) : null,
    compressorMB:
      occupied && pageMB ? Math.round(Number(occupied[1]) * pageMB) : null,
  };
}

function linuxMachine() {
  try {
    const info = Object.fromEntries(
      fs
        .readFileSync("/proc/meminfo", "utf8")
        .split("\n")
        .map((l) => /^(\w+):\s+(\d+)/.exec(l))
        .filter(Boolean)
        .map((m) => [m[1], Number(m[2]) / 1024]),
    );
    return {
      freePercent: info.MemAvailable
        ? Math.round((info.MemAvailable / info.MemTotal) * 100)
        : null,
      swapUsedMB:
        info.SwapTotal != null
          ? Math.round(info.SwapTotal - info.SwapFree)
          : null,
      swapTotalMB: info.SwapTotal != null ? Math.round(info.SwapTotal) : null,
      compressedMB: null,
      compressorMB: null,
    };
  } catch {
    return {};
  }
}

export async function systemStats({ cdpPort = cdpPortFromEnv() } = {}) {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  const platform = process.platform;
  const machine =
    platform === "darwin"
      ? await macMachine()
      : platform === "linux"
        ? linuxMachine()
        : {};
  const table = platform === "win32" ? null : await processTable();
  let chrome = null;
  if (table) {
    const pids = chromeTree(table, cdpPort);
    if (pids.length) {
      const foot = platform === "darwin" ? await macFootprints() : null;
      const rssMB = pids.reduce(
        (s, pid) => s + (table.get(pid)?.rssMB ?? 0),
        0,
      );
      const footprintMB = foot
        ? pids.reduce(
            (s, pid) => s + (foot.get(pid) ?? table.get(pid)?.rssMB ?? 0),
            0,
          )
        : null;
      chrome = {
        processes: pids.length,
        rssMB: Math.round(rssMB),
        footprintMB: footprintMB === null ? null : Math.round(footprintMB),
      };
    }
  }
  const mem = process.memoryUsage();
  const value = {
    platform,
    hostname: os.hostname(),
    uptimeSeconds: Math.round(os.uptime()),
    cpus: os.cpus().length,
    loadAverage: os.loadavg().map((x) => Math.round(x * 100) / 100),
    totalMB: Math.round(os.totalmem() / MB),
    freeMB: Math.round(os.freemem() / MB),
    ...machine,
    freePercent:
      machine.freePercent ?? Math.round((os.freemem() / os.totalmem()) * 100),
    chrome,
    bridge: {
      pid: process.pid,
      rssMB: Math.round(mem.rss / MB),
      heapUsedMB: Math.round(mem.heapUsed / MB),
      uptimeSeconds: Math.round(process.uptime()),
    },
  };
  cached = { at: Date.now(), value };
  return value;
}

function cdpPortFromEnv() {
  const url = process.env.CDP_URL;
  if (url) {
    const m = /:(\d+)/.exec(url.replace(/^\w+:\/\//, ""));
    if (m) return Number(m[1]);
  }
  return Number(process.env.CDP_PORT) || 9222;
}
