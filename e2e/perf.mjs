#!/usr/bin/env node
// Performance measurements for Beesk vs upstream bb-sidebar on the isolated stand.
//   node perf.mjs [--runs 5] [--idle-secs 120] [--counts 20,200,1000] [--only beesk|baseline] [--machine id]
// Output: .e2e-scratch/artifacts/perf-<variant>.json (+ perf-bundles.json). Median and p95 per metric.
// Everything runs on the isolated stand (bbCli guard before each call). Fake credentials only, no calls.
import { execFileSync, spawnSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { cpus, homedir, tmpdir, totalmem } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BB_BIN, INSTANCE, REPO, SCRATCH_ROOT, bbCli, buildEnv, readState, run } from "./lib/stand.mjs";
import { createUi } from "./lib/ui.mjs";

const args = process.argv.slice(2);
const flag = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const RUNS = Number(flag("--runs", 5));
const IDLE_SECS = Number(flag("--idle-secs", 120));
const COUNTS = flag("--counts", "20,200,1000").split(",").map(Number);
const ONLY = flag("--only");
const MACHINE = flag("--machine") ?? readFileSync(join(homedir(), ".bb/host-id"), "utf8").trim();
const ART = join(SCRATCH_ROOT, "artifacts");
mkdirSync(ART, { recursive: true });
const node = (f, ...a) => run(process.execPath, [join(import.meta.dirname, f), ...a], { env: process.env, cwd: import.meta.dirname, timeoutMs: 600_000 });

const stats = (xs) => {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return { n: 0 };
  const q = (p) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
  return { n: s.length, median: Math.round(q(0.5) * 10) / 10, p95: Math.round(q(0.95) * 10) / 10, min: s[0], max: s.at(-1) };
};
const log = (...a) => console.log(...a);

let URL, cleanPluginDir;
const B = createUi({ getUrl: () => URL, machine: MACHINE, artDir: ART, prefix: "perf" });
const { ui, evalPage, goto } = B;
const J = async (a) => JSON.parse((await bbCli(a)).stdout);
const pick = (k, v) => bbCli(["settings", "ui", "set", k, v]);
const cfg = (k, v) => bbCli(["plugin", "config", "beesk", "set", k, v]);
// Only the token and the key are host settings; the switches and the chat are changed through Beesk's own RPCs.
const rpcSet = (method, input) => {
  const file = join(tmpdir(), `beesk-perf-rpc-${process.pid}.json`);
  writeFileSync(file, JSON.stringify(input));
  return bbCli(["plugin", "rpc", "call", "beesk", method, "--input-file", file, "--json"]);
};

// ---- seeding: idle threads, 8 in parallel ----
let projectIdCache, repoPath, seeded = 0;
async function seedTo(n) {
  if (!projectIdCache) {
    repoPath = join(INSTANCE, "repo");
    mkdirSync(repoPath, { recursive: true });
    await run("git", ["init", "--initial-branch=main", repoPath]);
    await run("git", ["-C", repoPath, "-c", "user.name=E2E", "-c", "user.email=e2e@example.invalid", "commit", "--allow-empty", "-m", "fixture"]);
    const r = JSON.parse((await bbCli(["project", "create", "--name", "E2E fixture", "--root", repoPath, "--json"])).stdout);
    projectIdCache = r.id ?? r.project?.id;
  }
  const one = async (i) => {
    const r = JSON.parse((await bbCli(["thread", "spawn", "--project", projectIdCache, "--title", `Perf thread ${i}`, "--prompt", "", "--provider", "codex", "--model", "gpt-5", "--environment", repoPath, "--json"])).stdout);
    const id = r.id ?? r.thread?.id;
    await bbCli(["thread", "stop", id, "--json"], { allowFailure: true });
    await bbCli(["thread", "wait", id, "--status", "idle", "--timeout", "30s", "--json"], { allowFailure: true });
  };
  while (seeded < n) {
    const batch = [];
    for (let k = 0; k < 4 && seeded < n; k++) batch.push(one(++seeded));
    await Promise.all(batch);
  }
  const st = {}; for (const t of await J(["thread", "list", "--json"])) st[t.status ?? "?"] = (st[t.status ?? "?"] ?? 0) + 1;
  log(`seeded ${seeded} threads; status mix ${JSON.stringify(st)}`);
}
const threadIds = async () => (await J(["thread", "list", "--json"])).filter((t) => /^Perf thread/.test(t.title)).sort((a, b) => Number(a.title.split(" ").pop()) - Number(b.title.split(" ").pop())).map((t) => t.id);
const chatUrl = async (id) => `/projects/${projectIdCache}/threads/${id}`;

// ---- process sampling (stand processes only) ----
function psAll() {
  const out = spawnSync("ps", ["-axo", "pid=,ppid=,rss=,cputime=,command="], { encoding: "utf8", maxBuffer: 1 << 26 }).stdout.split("\n").filter(Boolean);
  return out.map((l) => {
    const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+([\d:.]+)\s+(.*)$/);
    if (!m) return null;
    const t = m[4].split(":").map(Number); // [h:]m:s.ss
    const cpu = t.length === 3 ? t[0] * 3600 + t[1] * 60 + t[2] : t[0] * 60 + t[1];
    return { pid: +m[1], ppid: +m[2], rss: +m[3] / 1024, cpu, cmd: m[5] };
  }).filter(Boolean);
}
const standPids = () => {
  const st = readState();
  const all = psAll();
  const kids = new Set([st.pid]);
  for (let ch = true; ch; ) { ch = false; for (const p of all) if (!kids.has(p.pid) && kids.has(p.ppid)) { kids.add(p.pid); ch = true; } }
  return all.filter((p) => kids.has(p.pid) || p.cmd.includes(INSTANCE));
};
/** group -> processes. server = the bb server (plugin server code runs inside it); worker = the plugin's own host worker. */
function groups() {
  const st = readState();
  const all = psAll();
  const mine = standPids();
  const ids = new Set(mine.map((p) => p.pid));
  const g = { server: [], pluginWorkerBeesk: [], pluginWorkerSidebar: [], otherStandWorkers: [], renderer: [], browserOther: [] };
  for (const p of mine) {
    if (/plugin-host-artifacts\/beesk\//.test(p.cmd)) g.pluginWorkerBeesk.push(p);
    else if (/plugin-host-artifacts\/bb-sidebar\//.test(p.cmd)) g.pluginWorkerSidebar.push(p);
    else if (/bb-plugin-host-worker|bb-provider/.test(p.cmd)) g.otherStandWorkers.push(p);
    else if (p.pid === st.pid || /bb-app\.js/.test(p.cmd)) g.server.push(p);
  }
  const heads = new Set(all.filter((p) => /--headless/.test(p.cmd) && /Chrome|chrome/.test(p.cmd) && !/--type=/.test(p.cmd)).map((p) => p.pid));
  const inTree = (p) => { for (let q = p, i = 0; q && i < 6; i++) { if (heads.has(q.pid)) return true; q = all.find((x) => x.pid === q.ppid); } return false; };
  for (const p of all) {
    if (!/Chrome|chrome/.test(p.cmd) || !inTree(p)) continue;
    (/--type=renderer/.test(p.cmd) ? g.renderer : g.browserOther).push(p);
  }
  void ids;
  return g;
}
const sum = (ps, k) => ps.reduce((n, p) => n + p[k], 0);
async function idleSample(label, secs) {
  const s0 = groups();
  const t0 = Date.now();
  const rssMax = {};
  const stepMs = 10_000;
  while (Date.now() - t0 < secs * 1000) {
    await sleep(stepMs);
    const g = groups();
    for (const k of Object.keys(g)) rssMax[k] = Math.max(rssMax[k] ?? 0, sum(g[k], "rss"));
  }
  const s1 = groups();
  const dt = (Date.now() - t0) / 1000;
  const out = { label, seconds: Math.round(dt) };
  for (const k of Object.keys(s1)) out[k] = { procs: s1[k].length, rssMB: Math.round(sum(s1[k], "rss")), rssPeakMB: Math.round(rssMax[k] ?? 0), cpuPct: Math.round(((sum(s1[k], "cpu") - sum(s0[k], "cpu")) / dt) * 1000) / 10 };
  log(`idle ${label}:`, JSON.stringify(out));
  return out;
}

// ---- page helpers: in-page timing with rAF polling ----
const WAIT = `const until = (pred, max = 8000) => new Promise((res) => { const t0 = performance.now(); const tick = () => { let ok = false; try { ok = pred(); } catch {} if (ok) return res(performance.now()); if (performance.now() - t0 > max) return res(-1); requestAnimationFrame(tick); }; tick(); });`;
const timed = (body) => ui(`await p.evaluate(async () => { ${WAIT} ${body} })`);
const HOOK = `await p.evaluateOnNewDocument(() => { window.__net = []; const note = (k, v) => window.__net.push(k + ' ' + String(v).slice(0, 160)); const f = window.fetch; window.fetch = function (i, o) { try { note('fetch', (typeof i === 'string' ? i : i.url) + ' ' + (o && typeof o.body === 'string' ? o.body.slice(0, 100) : '')); } catch {} return f.apply(this, arguments); }; const s = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { try { note('ws', typeof d === 'string' ? d : '[bin]'); } catch {} return s.apply(this, arguments); }; });`;

async function openBrowser() {
  B.open();
  ui(HOOK + " 1");
}
let netTag = "x";
const netSummary = async () => {
  const raw = (await evalPage("window.__net ?? []")) ?? [];
  writeFileSync(join(ART, `perf-net-${netTag}.json`), JSON.stringify(raw, null, 1));
  const by = {};
  for (const line of raw) {
    const w = line.match(/"pluginId":"([\w-]+)","method":"([\w.]+)"/);
    const f = line.match(/\/plugins\/([\w-]+)\/rpc\/([\w.]+)/);
    const key = w ? `${w[1]}/${w[2]} (ws sub)` : f ? `${f[1]}/${f[2]} (fetch)` : null;
    if (key) by[key] = (by[key] ?? 0) + 1;
  }
  const beesk = Object.entries(by).filter(([k]) => k.startsWith("beesk/")).reduce((n, [, v]) => n + v, 0);
  return { rawEntries: raw.length, beeskRpcCalls: beesk, pluginRpcByMethod: Object.entries(by).sort((x, y) => y[1] - x[1]).slice(0, 14) };
};

const rowsExpr = "document.querySelectorAll('a[data-sidebar-thread-id]').length";

async function measureStartup(variant, count) {
  const plugin = variant === "beesk" ? "beesk" : "bb-sidebar";
  const load = [], first = [], rowsRendered = [];
  for (let i = 0; i < RUNS; i++) {
    // plugin load: enable -> "loaded version" log line
    await bbCli(["plugin", "disable", plugin]);
    await sleep(500);
    const t0 = Date.now();
    await bbCli(["plugin", "enable", plugin]);
    const t1 = Date.now();
    await sleep(800);
    const lines = (await bbCli(["plugin", "logs", plugin, "-n", "30"], { allowFailure: true })).stdout.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const loaded = [...lines].reverse().find((l) => /loaded version/i.test(l.message));
    load.push(loaded ? loaded.ts - t0 : t1 - t0);
    // cold first render of the selected list
    const ms = ui(`const t0 = Date.now(); await p.goto(${JSON.stringify(URL)} + '/', {waitUntil:'domcontentloaded'}); const r = await p.evaluate(async () => { ${WAIT} const t = await until(() => document.querySelectorAll('a[data-sidebar-thread-id]').length > 0, 30000); return t; }); const rows = await p.evaluate(() => document.querySelectorAll('a[data-sidebar-thread-id]').length); ({total: Date.now() - t0, inPage: r, rows})`);
    first.push(ms.total);
    rowsRendered.push(ms.rows);
  }
  return { pluginLoadMs: stats(load), firstListRenderMs: stats(first), rowsRendered: rowsRendered.at(-1), cliOverheadNote: "plugin load = log ts of 'loaded version' minus time before `bb plugin enable`; includes bundle rebuild + CLI spawn" };
}

async function measureNet(count, variant) {
  netTag = `${variant}-${count}`;
  ui("await p.evaluate(() => { window.__net = []; }); 1");
  await goto("/");
  for (let i = 0, last = -1; i < 40; i++) { const n = await evalPage("(window.__net ?? []).length"); if (n === last && n > 0) break; last = n; await sleep(1500); } // wait until the request count stops growing
  const s = await netSummary();
  return s;
}

async function measureInteractions(variant, ids, dispatcherId) {
  const res = {};
  const D = dispatcherId;
  const other = ids.find((x) => x !== D);
  const sw = [], palOpen = [], palList = [], grp = [], strip = [];
  for (let i = 0; i < RUNS; i++) {
    await goto(await chatUrl(other));
    await sleep(800);
    const found = await evalPage(`!!document.querySelector('a[data-sidebar-thread-id="${D}"]')`);
    if (!found) { res.switchNote = "dispatcher row not in DOM (virtualized or below fold): measured by router-free fallback skipped"; break; }
    const ms = timed(`const a = document.querySelector('a[data-sidebar-thread-id="${D}"]'); const t0 = performance.now(); a.click(); const t = await until(() => location.pathname.endsWith('${D}') && document.querySelector('[contenteditable="true"], textarea') && ${variant === "beesk" ? "[...document.querySelectorAll('button,a,[role=tab]')].some(e => e.textContent.trim() === 'Beesk' && e.closest('header, [class*=header]'))" : "true"}, 10000); return t < 0 ? -1 : t - t0;`);
    if (ms >= 0) sw.push(ms);
  }
  res.threadSwitchMs = stats(sw);
  for (let i = 0; i < RUNS; i++) {
    await goto(await chatUrl(other));
    ui(`await p.keyboard.press('Escape'); await p.evaluate(() => { window.__t0 = performance.now(); }); await p.keyboard.down('Meta'); await p.keyboard.down('Shift'); await p.keyboard.press('p'); await p.keyboard.up('Shift'); await p.keyboard.up('Meta'); 1`);
    const o = timed(`const t = await until(() => document.querySelector('[cmdk-root],[cmdk-input],[role=dialog] input')); return t < 0 ? -1 : t - window.__t0;`);
    if (o >= 0) palOpen.push(o);
    ui(`await p.evaluate(() => { window.__t0 = performance.now(); }); await p.keyboard.type(${JSON.stringify(variant === "beesk" ? "Beesk" : "sidebar")}); 1`);
    const l = timed(`const t = await until(() => [...document.querySelectorAll('[cmdk-item],[role=option]')].length > 0 && [...document.querySelectorAll('[cmdk-item],[role=option]')].some(e => /${variant === "beesk" ? "beesk" : "sidebar"}/i.test(e.textContent))); return t < 0 ? -1 : t - window.__t0;`);
    if (l >= 0) palList.push(l);
    ui("await p.keyboard.press('Escape'); 1");
  }
  res.paletteOpenMs = stats(palOpen);
  res.paletteTypeToBeeskItemsMs = stats(palList); // includes the 5 keystroke delays of the automation
  if (variant === "beesk") {
    await goto("/");
    await sleep(1000);
    for (let i = 0; i < RUNS; i++) {
      const ms = timed(`const b = document.querySelector('button[aria-label*="child thread"]'); if (!b) return -2; const li = b.closest('li'); const n0 = li.querySelectorAll('li, a, [data-thread-id]').length; const t0 = performance.now(); b.click(); const t = await until(() => li.querySelectorAll('li, a, [data-thread-id]').length !== n0); const t1 = performance.now(); const b2 = li.querySelector('button[aria-label*="child thread"]') ?? b; b2.click(); await new Promise(r => setTimeout(r, 300)); return t < 0 ? -1 : t - t0;`);
      if (ms >= 0) grp.push(ms);
    }
    res.groupExpandMs = stats(grp);
    await goto(await chatUrl(D));
    await sleep(1500);
    for (let i = 0; i < RUNS; i++) {
      const ms = timed(`const b = document.querySelector('.beesk-tasks-group'); if (!b) return -2; const t0 = performance.now(); b.click(); const t = await until(() => document.querySelector('.beesk-tasks-menu')); document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true})); return t < 0 ? -1 : t - t0;`);
      ui("await p.keyboard.press('Escape'); 1");
      if (ms >= 0) strip.push(ms);
      await sleep(300);
    }
    res.tasksGroupMenuMs = stats(strip);
  }
  return res;
}

async function setupBeesk() {
  await node("reset.mjs");
  await node("start.mjs");
  const state = readState();
  URL = `http://127.0.0.1:${state.port}`;
  // Install from a clean copy that lives outside the repo. The stand's own data (.e2e-scratch, tens of thousands of
  // files at 1000 threads) sits inside the repo, and bb treats a path install as stale when any file under it is newer
  // than dist/app.js, then rescans the whole tree for Tailwind on every enable. That added 0.6 to 1.1 s to "plugin
  // load" and grew with the thread count, which a marketplace install (prebuilt dist/, no stand data) never pays.
  const dir = mkdtempSync(join(tmpdir(), "beesk-perf-plugin-"));
  const skip = /(^|\/)(\.e2e-scratch|\.git|\.worktrees|node_modules|dist)(\/|$)/;
  cpSync(REPO, dir, { recursive: true, filter: (src) => !skip.test(src.slice(REPO.length)) });
  if (existsSync(join(REPO, "node_modules"))) symlinkSync(join(REPO, "node_modules"), join(dir, "node_modules"));
  await run(BB_BIN, ["plugin", "build", dir], { env: buildEnv(state), cwd: dir, timeoutMs: 600_000 });
  await bbCli(["plugin", "install", `path:${dir}`, "--yes"], { timeoutMs: 600_000 });
  cleanPluginDir = dir;
  projectIdCache = undefined; seeded = 0;
}
async function setupBaseline() {
  await node("reset.mjs");
  await node("start.mjs");
  URL = `http://127.0.0.1:${readState().port}`;
  await node("seed-profile.mjs", "with-bb-sidebar");
  projectIdCache = undefined; seeded = 0;
}

const out = { machine: { cpu: cpus()[0].model, cores: cpus().length, memGB: Math.round(totalmem() / 2 ** 30), node: process.version, bb: (spawnSync("bb", ["--version"], { encoding: "utf8" }).stdout || "").trim() }, runs: RUNS, idleSecs: IDLE_SECS, counts: COUNTS };

async function variantRun(variant) {
  const res = { variant, byCount: {}, idle: [] };
  if (variant === "beesk") await setupBeesk(); else await setupBaseline();
  for (const n of COUNTS) {
    await seedTo(n);
    const ids = await threadIds();
    if (variant === "beesk") {
      await pick("sidebar.threadListProvider", "beesk/beesk-list");
      await pick("threadHeader.titleProvider", "beesk/beesk-dispatcher-tab");
      const D = ids[0];
      await bbCli(["beesk", "dispatcher", "set", D]);
      for (const c of ids.slice(1, 6)) await bbCli(["beesk", "sidebar", "parent", D, "--thread", c]);
      for (const c of ids.slice(1, 4)) await bbCli(["beesk", "tasks", "assign", c]);
    } else {
      await pick("sidebar.threadListProvider", "bb-sidebar/inbox");
    }
    const D = ids[0];
    await openBrowser();
    const r = { threads: n };
    r.startup = await measureStartup(variant, n);
    r.rpcOnListRender = await measureNet(n, variant);
    if (n >= 200 || COUNTS.length === 1) r.interactions = await measureInteractions(variant, ids, D);
    B.close();
    res.byCount[n] = r;
    log(variant, n, JSON.stringify(r).slice(0, 600));
    if (n === 200 || COUNTS.length === 1) {
      res.idleThreads = n;
      res.idle = variant === "beesk" ? await idlePhases() : [await baselineIdle()];
    }
    writeFileSync(join(ART, `perf-${variant}.json`), JSON.stringify({ ...out, ...res }, null, 2));
  }
  return res;
}

// idle phases need their own sequencing (a: off, b: dispatcher, c: telegram+voice) on the 200-thread beesk stand
async function idlePhases() {
  const res = [];
  await openBrowser();
  const ids = await threadIds();
  const D = ids[0];
  await bbCli(["beesk", "dispatcher", "clear"], { allowFailure: true });
  await goto("/");
  await sleep(5000);
  res.push(await idleSample("a: Beesk list selected, no dispatcher, telegram/voice off", IDLE_SECS));
  await bbCli(["beesk", "dispatcher", "set", D]);
  await goto("/");
  await sleep(5000);
  res.push(await idleSample("b: dispatcher chosen", IDLE_SECS));
  await rpcSet("updateTelegramSettings", { token: "123456:E2E-FAKE-TOKEN-not-real", enabled: true });
  await rpcSet("telegramUseChat", { chatId: "123456" });
  await rpcSet("updateVoiceSettings", { apiKey: "sk-e2e-fake-key-not-real", enabled: true });
  await goto("/");
  await sleep(5000);
  res.push(await idleSample("c: dispatcher + telegram + voice enabled (fake creds), no call", IDLE_SECS));
  await rpcSet("updateTelegramSettings", { enabled: false });
  await rpcSet("updateVoiceSettings", { enabled: false });
  B.close();
  return res;
}

async function baselineIdle() {
  await openBrowser();
  await goto("/");
  await sleep(5000);
  const r = await idleSample("bb-sidebar only selected, idle", IDLE_SECS);
  B.close();
  return r;
}

function bundles() {
  const o = {};
  for (const f of ["app.js", "server.js", "host.js", "app.css"]) {
    const p = join(cleanPluginDir ?? REPO, "dist", f);
    try { const b = readFileSync(p); o[f] = { rawKB: Math.round(statSync(p).size / 102.4) / 10, gzipKB: Math.round(gzipSync(b, { level: 9 }).length / 102.4) / 10 }; } catch { o[f] = null; }
  }
  return o;
}

try {
  const results = {};
  if (ONLY !== "baseline") {
    results.beesk = await variantRun("beesk");
    // idle phases at the largest stand <= 200 threads: stand is at COUNTS.at(-1) now; top threads count is fine, note it
    writeFileSync(join(ART, "perf-beesk.json"), JSON.stringify({ ...out, ...results.beesk }, null, 2));
    await node("stop.mjs").catch(() => {});
  }
  if (ONLY !== "beesk") {
    results.baseline = await variantRun("baseline");
    writeFileSync(join(ART, "perf-baseline.json"), JSON.stringify({ ...out, ...results.baseline }, null, 2));
    await node("stop.mjs").catch(() => {});
  }
  writeFileSync(join(ART, "perf-bundles.json"), JSON.stringify(bundles(), null, 2));
  log("bundles", JSON.stringify(bundles()));
} catch (e) {
  console.error("perf failed:", e.stack ?? e.message);
  try { B.close(); await node("stop.mjs"); } catch { /* ignore */ }
  process.exitCode = 1;
}
void execFileSync;
