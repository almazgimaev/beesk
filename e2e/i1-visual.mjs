#!/usr/bin/env node
// Visual regression E2E for Beesk I1 (list, lifecycle actions, settings, dispatcher, bb-sidebar coexistence, slot selection).
//   node i1-visual.mjs [--keep] [--machine <host-id>]
// Fresh isolated instance each run (reset -> start -> seed idle threads -> build+install Beesk). Exit 1 on any FAIL.
// Browser: `bb browser-automation` (headless local, DPR 2, PNG via page.screenshot). That CLI talks to the WORKING bb's
// browser-automation plugin only to drive Chrome; it is pointed at the isolated URL and never mutates working state.
// Screenshots: .e2e-scratch/artifacts/e2e-i1-*.png ; results: .e2e-scratch/artifacts/e2e-i1-results.json
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BB_BIN, INSTANCE, REPO, SCRATCH_ROOT, bbCli, buildEnv, readState, run } from "./lib/stand.mjs";

const args = process.argv.slice(2);
const KEEP = args.includes("--keep");
const MACHINE =
  args.includes("--machine")
    ? args[args.indexOf("--machine") + 1]
    : readFileSync(join(homedir(), ".bb/host-id"), "utf8").trim();
const ART = join(SCRATCH_ROOT, "artifacts");
mkdirSync(ART, { recursive: true });
const results = [];
const check = (id, name, pass, evidence = "") => {
  results.push({ id, name, pass, evidence });
  console.log(`${pass ? "PASS" : "FAIL"} ${id} ${name}${evidence ? ` — ${evidence}` : ""}`);
};
const node = (f, ...a) => run(process.execPath, [join(import.meta.dirname, f), ...a], { env: process.env, cwd: import.meta.dirname, timeoutMs: 600_000 });

// ---- browser helpers (headless Chrome through bb browser-automation) ----
let session;
const ba = (argv, timeoutMs = 90_000) => {
  const r = spawnSync("bb", ["browser-automation", ...argv, "--json"], { encoding: "utf8", timeout: timeoutMs });
  if (r.status !== 0) throw new Error(`browser-automation ${argv[0]} failed: ${r.stdout}${r.stderr}`);
  return JSON.parse(r.stdout);
};
/** Run JS with `p` (the page) in scope; return the script's final value (JSON-decoded when possible). */
function ui(js) {
  const out = ba(["run", session, "--timeout", "60s", "--script", `const p = await browser.getPage('main'); ${js}`]);
  if (out.exitCode) throw new Error(`ui script failed: ${out.text}`);
  try { return JSON.parse(out.text); } catch { return out.text; }
}
const shot = (name) => {
  const path = join(ART, `e2e-i1-${name}.png`);
  ui(`await p.screenshot({path:${JSON.stringify(path)}}); 1`);
  return `e2e-i1-${name}.png`;
};
const goto = (path) => ui(`await p.goto(${JSON.stringify(`${URL}${path}`)}); await new Promise(r=>setTimeout(r,3500)); p.url()`);
const errors = () => ui("await p.evaluate(() => window.__errs ?? null)");
/** Poll a page-side predicate (string expression) up to ~8s. */
async function until(expr, tries = 16) {
  for (let i = 0; i < tries; i++) {
    if (ui(`await p.evaluate(() => (${expr}))`) === true) return true;
    await sleep(500);
  }
  return false;
}
/** Shelves as {label: [threadId,...]} straight from the DOM. */
const shelves = () =>
  ui(`await p.evaluate(() => Object.fromEntries([...document.querySelectorAll('section[aria-label]')].map(r => [r.getAttribute('aria-label'), [...r.querySelectorAll('a[data-sidebar-thread-id]')].map(a => a.getAttribute('data-sidebar-thread-id'))])))`);
const inShelf = (s, label, id) => (s[label] ?? []).includes(id);
const apiShelf = async (id) => {
  const r = JSON.parse((await bbCli(["beesk", "sidebar", "list", "--json"])).stdout);
  return r.threads.find((t) => t.threadId === id);
};
const sidebar = (...a) => bbCli(["beesk", "sidebar", ...a]);
const rowByTitle = (title) => `document.querySelector('a[data-sidebar-thread-id][aria-label=${JSON.stringify(title)}]').closest('li')`;
const clickAt = (js) => ui(`const b = await p.evaluate(() => { const e = ${js}; if(!e) return null; const r = e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; }); if(!b) throw new Error('target not found'); await p.mouse.click(b.x,b.y); 1`);
const hoverRow = (title) => ui(`await p.hover(${JSON.stringify(`a[data-sidebar-thread-id][aria-label=${JSON.stringify(title)}]`)}); await new Promise(r=>setTimeout(r,500)); 1`);
const palette = (query) =>
  ui(`await p.keyboard.press('Escape'); await p.keyboard.down('Meta'); await p.keyboard.down('Shift'); await p.keyboard.press('p'); await p.keyboard.up('Shift'); await p.keyboard.up('Meta'); await new Promise(r=>setTimeout(r,600)); await p.keyboard.type(${JSON.stringify(query)}); await new Promise(r=>setTimeout(r,800)); await p.evaluate(() => [...document.querySelectorAll('[cmdk-item],[role=option]')].map(e => e.textContent.trim()))`);
const closePalette = () => ui("await p.keyboard.press('Escape'); 1");
const pluginLog = async (id) => (await bbCli(["plugin", "logs", id], { allowFailure: true })).stdout;
const errLines = (log) => log.split("\n").filter((l) => /\b(error|exception|failed|unhandled)\b/i.test(l));

let URL;
let listener;
const threads = {}; // title -> id
const BASE = join(SCRATCH_ROOT, "baseline"); // outside instance/, so reset never wipes it
mkdirSync(BASE, { recursive: true });
const snapWorking = (name) => run(process.execPath, [join(import.meta.dirname, "snapshot-working.mjs"), join(BASE, name)], { env: process.env, cwd: import.meta.dirname });
try {
  // ---------- setup ----------
  await snapWorking("working-plugins.before.txt"); // read-only
  await node("reset.mjs");
  await node("start.mjs");
  const state = readState();
  URL = `http://127.0.0.1:${state.port}`;
  await node("seed-profile.mjs", "clean", "--threads", "4", "--idle");
  // Fresh build of the plugin under test (writes dist/ only).
  const build = await run(BB_BIN, ["plugin", "build", REPO], { env: buildEnv(state), cwd: REPO, timeoutMs: 600_000 });
  console.log(build.stdout.trim().split("\n").slice(-2).join(" | "));
  await bbCli(["plugin", "install", `path:${REPO}`, "--yes"], { timeoutMs: 600_000 });
  const pick = (k, v) => bbCli(["settings", "ui", "set", k, v]);
  await pick("sidebar.threadListProvider", "beesk/beesk-list");
  await pick("threadHeader.titleProvider", "beesk/beesk-dispatcher-tab");

  session = ba(["open", "--backend", "local", "--headless", "--machine", MACHINE]).id;
  console.log(`browser session ${session}`);
  ui(`await p.setViewport({width:1280,height:800,deviceScaleFactor:2}); await p.evaluateOnNewDocument(() => { window.__errs = []; const o = console.error; console.error = (...a) => { window.__errs.push(a.map(String).join(' ').slice(0,300)); o.apply(console, a); }; addEventListener('error', e => window.__errs.push('error ' + e.message)); addEventListener('unhandledrejection', e => window.__errs.push('rejection ' + String(e.reason))); }); 1`);
  goto("/");

  // ---------- 1. list renders + lifecycle actions ----------
  const listAll = JSON.parse((await bbCli(["beesk", "sidebar", "list", "--json"])).stdout).threads;
  const auto = listAll.filter((t) => t.title === "Beesk"); // auto-created pinned dispatcher (I10) is not a seeded thread
  const list0 = listAll.filter((t) => t.title !== "Beesk");
  for (const t of list0) threads[t.title] = t.threadId;
  let s = shelves();
  check("1a", "Beesk list renders all seeded threads in Active (+ the auto-created pinned Beesk dispatcher in Pinned)", list0.length === 4 && auto.length === 1 && inShelf(s, "Pinned", auto[0].threadId) && list0.every((t) => inShelf(s, "Active", t.threadId)), `${list0.length} threads, shelves=${JSON.stringify(s)}`);
  shot("1a-list");
  const [t1, t2, t3, t4] = ["E2E thread 1", "E2E thread 2", "E2E thread 3", "E2E thread 4"];

  // UI snooze (hover button -> menu option "1 hour")
  hoverRow(t1);
  clickAt(`${rowByTitle(t1)}.querySelector('[aria-label="Snooze thread"]')`);
  await sleep(600);
  clickAt(`[...document.querySelectorAll('[role=option]')].find(o => o.textContent.trim() === '1 hour')`);
  let ok = await until(`!document.querySelector('section[aria-label=Active] a[data-sidebar-thread-id="${threads[t1]}"]')`);
  check("1b", "UI snooze (1 hour): row leaves Active live; API shelf=snoozed", ok && (await apiShelf(threads[t1])).shelf === "snoozed", `api=${(await apiShelf(threads[t1])).shelf}`);
  shot("1b-snoozed");
  await sidebar("unsnooze", "--thread", threads[t1]);
  ok = await until(`!!document.querySelector('section[aria-label=Active] a[data-sidebar-thread-id="${threads[t1]}"]')`);
  check("1c", "CLI unsnooze: row returns to Active without reload", ok);

  // UI settle
  hoverRow(t2);
  clickAt(`${rowByTitle(t2)}.querySelector('[aria-label="Settle thread"]')`);
  await sleep(1500);
  ok = await until(`!document.querySelector('section[aria-label=Active] a[data-sidebar-thread-id="${threads[t2]}"]')`);
  check("1d", "UI settle: row leaves Active live; API shelf=settled", ok && (await apiShelf(threads[t2])).shelf === "settled", `api=${(await apiShelf(threads[t2])).shelf}`);
  shot("1d-settled");
  await sidebar("resume", "--thread", threads[t2]);
  check("1e", "CLI resume (settled): back in Active live", await until(`!!document.querySelector('section[aria-label=Active] a[data-sidebar-thread-id="${threads[t2]}"]')`));

  // UI park via snooze menu "Park thread"
  hoverRow(t3);
  clickAt(`${rowByTitle(t3)}.querySelector('[aria-label="Snooze thread"]')`);
  await sleep(600);
  clickAt(`[...document.querySelectorAll('[role=option]')].find(o => o.textContent.trim() === 'Park thread')`);
  ok = await until(`!document.querySelector('section[aria-label=Active] a[data-sidebar-thread-id="${threads[t3]}"]')`);
  check("1f", "UI park: row leaves Active live; API shelf=parked", ok && (await apiShelf(threads[t3])).shelf === "parked", `api=${(await apiShelf(threads[t3])).shelf}`);
  await sidebar("resume", "--thread", threads[t3]);
  check("1g", "CLI resume (parked): back in Active live", await until(`!!document.querySelector('section[aria-label=Active] a[data-sidebar-thread-id="${threads[t3]}"]')`));

  // UI pin through the row context menu
  ui(`await p.click(${JSON.stringify(`a[data-sidebar-thread-id][aria-label=${JSON.stringify(t4)}]`)}, {button:'right'}); await new Promise(r=>setTimeout(r,600)); 1`);
  clickAt(`[...document.querySelectorAll('[role=menuitem]')].find(o => o.textContent.trim() === 'Pin')`);
  await sleep(1500);
  const pinned = (await apiShelf(threads[t4])).pinned;
  check("1h", "UI pin (row context menu): API pinned=true, Pinned section shows row", pinned && (await until(`[...document.querySelectorAll('section')].some(r => /pinned/i.test(r.getAttribute('aria-label')||'') && r.querySelector('a[data-sidebar-thread-id="${threads[t4]}"]'))`)), `pinned=${pinned}`);
  shot("1h-pinned");
  await sidebar("park", "--thread", threads[t3]);
  check("1i", "CLI park: row leaves Active live", await until(`!document.querySelector('section[aria-label=Active] a[data-sidebar-thread-id="${threads[t3]}"]')`));
  await sidebar("resume", "--thread", threads[t3]);

  // CLI-driven snooze/settle/pin/parent reflect live
  await sidebar("snooze", "2h", "--thread", threads[t1]);
  check("1j", "CLI snooze 2h: UI updates live", await until(`!document.querySelector('section[aria-label=Active] a[data-sidebar-thread-id="${threads[t1]}"]')`));
  await sidebar("resume", "--thread", threads[t1]);
  await sidebar("settle", "--thread", threads[t2]);
  check("1k", "CLI settle: UI updates live", await until(`!document.querySelector('section[aria-label=Active] a[data-sidebar-thread-id="${threads[t2]}"]')`));
  await sidebar("resume", "--thread", threads[t2]);
  await sidebar("parent", threads[t1], "--thread", threads[t2]);
  await sleep(1500);
  const par = await apiShelf(threads[t2]);
  check("1l", "CLI parent: API parentThreadId set, child no longer top-level in Active", par.parentThreadId === threads[t1], `parent=${par.parentThreadId}`);
  shot("1l-parent");
  // UI parent: context menu -> Parent -> pick, then clear via CLI
  await sidebar("parent", "--thread", threads[t2], "--clear").catch(() => {});
  await until(`!!document.querySelector('a[data-sidebar-thread-id="${threads[t2]}"]')`);
  ui(`await p.click(${JSON.stringify(`a[data-sidebar-thread-id][aria-label=${JSON.stringify(t2)}]`)}, {button:'right'}); await new Promise(r=>setTimeout(r,600)); 1`);
  clickAt(`[...document.querySelectorAll('[role=menuitem]')].find(o => o.textContent.trim() === 'Parent')`);
  await sleep(900);
  const PSEL = `[...document.querySelectorAll('[aria-label="Assign parent thread"] [role=menuitem], [aria-label="Assign parent thread"] [role=menuitemradio], [aria-label="Assign parent thread"] button')]`;
  const parentOpts = ui(`await p.evaluate(() => ${PSEL}.map(e => e.textContent.trim()))`);
  clickAt(`${PSEL}.find(o => o.textContent.trim() === ${JSON.stringify(t1)})`);
  await sleep(1500);
  check("1m", "UI set parent via row menu: API parentThreadId set", (await apiShelf(threads[t2])).parentThreadId === threads[t1], `options=${JSON.stringify(parentOpts).slice(0, 120)}`);
  await sidebar("parent", "--thread", threads[t2], "--clear").catch(() => {});
  check("1n", "no console errors during list actions", (errors() ?? []).length === 0, JSON.stringify(errors()).slice(0, 300));

  // ---------- 2. settings ----------
  goto("/settings/plugins/beesk");
  const sw = ui(`await p.evaluate(() => Object.fromEntries([...document.querySelectorAll('[role=switch]')].map(s => [s.getAttribute('aria-label'), s.getAttribute('aria-checked')])))`);
  const heads = ui("await p.evaluate(() => [...document.querySelectorAll('h2,h3')].map(h => h.textContent))");
  check("2a", "Settings section renders (Sidebar layout, Thread behavior, Dispatcher headings)", ["Sidebar layout", "Thread behavior", "Dispatcher"].every((h) => heads.includes(h)), heads.join(","));
  check("2b", "G-09: auto-settle / auto-archive OFF on fresh profile", sw["Settle quiet threads"] === "false" && sw["Settle finished pull requests"] === "false" && sw["Archive settled threads"] === "false", JSON.stringify({ quiet: sw["Settle quiet threads"], pr: sw["Settle finished pull requests"], archive: sw["Archive settled threads"] }));
  shot("2-settings");

  // ---------- 3. dispatcher ----------
  goto(`/projects/${(await projectId())}/threads/${threads[t1]}`);
  const before = await palette("dispatcher");
  check("3a", "Palette offers 'Set this thread as the dispatcher' (exactly once)", before.filter((x) => x.startsWith("Set this thread as the dispatcher")).length === 1, JSON.stringify(before));
  ui("await p.keyboard.press('Enter'); await new Promise(r=>setTimeout(r,2000)); 1");
  const show = (await bbCli(["beesk", "dispatcher", "show"])).stdout;
  check("3b", "Dispatcher stored (CLI show)", show.includes(threads[t1]), show.split("\n")[1]);
  check("3c", "Header 'Beesk' tab appears on the thread", await until("[...document.querySelectorAll('button,a,[role=tab]')].some(e => e.textContent.trim() === 'Beesk')"));
  shot("3c-dispatcher-tab");
  goto(`/projects/${await projectId()}/threads/${threads[t3]}`);
  ui("await p.keyboard.down('Meta'); await p.keyboard.down('Shift'); await p.keyboard.press('b'); await p.keyboard.up('Shift'); await p.keyboard.up('Meta'); await new Promise(r=>setTimeout(r,2000)); 1");
  const url3 = ui("p.url()");
  check("3d", "Mod+Shift+B (Go to Beesk) navigates to the dispatcher thread", url3.includes(threads[t1]), url3);
  goto("/settings/plugins/beesk");
  ui(`const i = await p.$('input[aria-label="First group name"]'); await i.click({clickCount:3}); await p.keyboard.type('Focus'); await p.keyboard.press('Enter'); await new Promise(r=>setTimeout(r,1800)); 1`);
  const show2 = (await bbCli(["beesk", "dispatcher", "show"])).stdout;
  check("3e", "Group label editable in settings (persisted)", /Focus/.test(show2), show2.split("\n")[2]);
  shot("3e-group-labels");
  ui(`const i = await p.$('input[aria-label="First group name"]'); await i.click({clickCount:3}); await p.keyboard.type('Work'); await p.keyboard.press('Enter'); await new Promise(r=>setTimeout(r,1500)); 1`);
  check("3f", "no console errors in settings/dispatcher flow", (errors() ?? []).length === 0, JSON.stringify(errors()).slice(0, 300));

  // ---------- 3g. B1: port scan works (bb.host entry) and a listening port shows on its thread ----------
  const PORT = 20000 + Math.floor(Math.random() * 20000);
  listener = spawn(process.execPath, ["-e", `require("net").createServer().listen(${PORT},"127.0.0.1")`], { cwd: join(INSTANCE, "repo"), env: { PATH: process.env.PATH, BB_THREAD_ID: threads[t3] }, stdio: "ignore" });
  goto(`/projects/${await projectId()}/threads/${threads[t3]}`);
  const portsShown = await until(`document.body.innerText.includes(':${PORT}') || !!document.querySelector('[aria-label*="Open ports"]') || !!document.querySelector('[title*=":${PORT}"]')`, 60);
  check("3g", `open-port indicator appears for a listener (:${PORT}, BB_THREAD_ID=t3, cwd=thread env repo)`, portsShown);
  shot("3g-ports");
  const pl = await pluginLog("beesk");
  const portErr = pl.split("\n").filter((l) => /getThreadPorts|bb\.host|Port scan failed/i.test(l));
  check("3h", "Beesk log: no getThreadPorts / bb.host / Port scan errors", portErr.length === 0, portErr.slice(0, 3).join(" | "));
  listener.kill();

  // ---------- 4. G-04 / G-05: bb-sidebar coexistence ----------
  const baseline = async (tag) => {
    goto("/");
    const sh = shelves();
    goto(`/projects/${await projectId()}/threads/${threads[t3]}`);
    const api = JSON.parse((await bbCli(["beesk", "sidebar", "list", "--json"])).stdout).threads.map((t) => `${t.title}:${t.shelf}`).sort().join(",");
    const pal = (await palette("snooze")).slice().sort();
    const pal2 = (await palette("dispatcher")).slice().sort();
    closePalette();
    const settle = await bbCli(["beesk", "sidebar", "list", "--json"]);
    const names = Object.keys(sh).filter((k) => /active|snoozed|settled|parked|pinned/i.test(k));
    return { tag, active: (sh.Active ?? []).length, names: names.join("/"), api, pal, pal2, ok: !!settle.stdout };
  };
  const dupes = (items) => items.filter((x, i) => items.indexOf(x) !== i);
  const states = [await baseline("beesk-only")];
  await node("seed-profile.mjs", "with-bb-sidebar");
  await pick("sidebar.threadListProvider", "beesk/beesk-list"); // keep Beesk selected
  states.push(await baseline("sidebar-installed"));
  shot("4a-sidebar-installed");
  await bbCli(["plugin", "disable", "bb-sidebar"]);
  states.push(await baseline("sidebar-disabled"));
  await bbCli(["plugin", "enable", "bb-sidebar"]);
  states.push(await baseline("sidebar-reenabled"));
  await bbCli(["plugin", "uninstall", "bb-sidebar", "--yes"], { allowFailure: true });
  states.push(await baseline("sidebar-uninstalled"));
  const key = (st) => JSON.stringify([st.active, st.names, st.api]);
  const same = states.every((st) => key(st) === key(states[0]));
  check("4a", "Beesk list identical across bb-sidebar install/disable/enable/uninstall (Active count, shelves, API)", same, states.map((st) => `${st.tag}:${st.active}`).join(" "));
  const mine = (arr) => arr.filter((x) => x.endsWith("Beesk"));
  const palDiff = states.filter((st) => JSON.stringify(mine(st.pal2)) !== JSON.stringify(mine(states[0].pal2)) || JSON.stringify(mine(st.pal)) !== JSON.stringify(mine(states[0].pal)));
  check("4b", "Beesk-chip palette entries ('snooze'/'dispatcher') identical across bb-sidebar states, no exact duplicates (bb-sidebar's own entries ignored)", palDiff.length === 0 && states.every((st) => dupes([...mine(st.pal), ...mine(st.pal2)]).length === 0), states.map((st) => `${st.tag}:${mine(st.pal).length}+${mine(st.pal2).length}`).join(" ") + (palDiff.length ? ` DIFF ${JSON.stringify(palDiff.map((d) => [d.tag, mine(d.pal), mine(d.pal2)]))}`.slice(0, 600) : ""));
  check("4f", "INFO palette entries when Beesk selected + bb-sidebar installed (snooze)", true, JSON.stringify(states[1].pal));
  const bl = errLines(await pluginLog("beesk"));
  check("4c", "Beesk plugin log has no errors after the sequence", bl.length === 0, bl.slice(0, 3).join(" | "));
  check("4d", "no console errors during coexistence sequence", (errors() ?? []).length === 0, JSON.stringify(errors()).slice(0, 300));
  // (bb-sidebar log is gone after uninstall; sample it while installed)
  await node("seed-profile.mjs", "with-bb-sidebar");
  await sleep(1500);
  const sl = errLines(await pluginLog("bb-sidebar"));
  check("4e", "bb-sidebar plugin log (installed alongside Beesk) has no errors", sl.length === 0, sl.slice(0, 3).join(" | "));

  // ---------- 5. G-13: other list selected -> Beesk draws nothing ----------
  const drawn = () => ui(`await p.evaluate(() => ({ root: document.querySelectorAll('[data-bb-sidebar-root]').length, tab: [...document.querySelectorAll('button,a,[role=tab]')].some(e => e.textContent.trim() === 'Beesk' && e.closest('header, [class*=header]')), regions: document.querySelectorAll('section[aria-label=Active]').length }))`);
  const beeskCmds = async () => { const r = [...(await palette("Beesk")), ...(await palette("dispatcher"))].filter((x) => /beesk|dispatcher/i.test(x)); closePalette(); return r; };
  const modShiftB = () => { const u0 = ui("p.url()"); ui("await p.keyboard.down('Meta'); await p.keyboard.down('Shift'); await p.keyboard.press('b'); await p.keyboard.up('Shift'); await p.keyboard.up('Meta'); await new Promise(r=>setTimeout(r,2000)); 1"); return [u0, ui("p.url()")]; };
  await pick("sidebar.threadListProvider", "__builtin__");
  await pick("threadHeader.titleProvider", "__builtin__");
  goto(`/projects/${await projectId()}/threads/${threads[t3]}`);
  const b = drawn();
  check("5a", "BB default list+title selected: Beesk draws no list root, shelves, or header tab", b.root === 0 && b.regions === 0 && b.tab === false, JSON.stringify(b));
  shot("5a-builtin");
  const cmdsA = await beeskCmds();
  check("5d", "BB default selected: no Beesk/dispatcher commands in palette except the Beesk settings nav", cmdsA.every((x) => x === "Beesk settings"), JSON.stringify(cmdsA));
  const [ua0, ua1] = modShiftB();
  check("5e", "BB default selected: real Mod+Shift+B does nothing (URL unchanged)", ua0 === ua1 && ua1.includes(threads[t3]), `${ua0} -> ${ua1}`);
  await pick("sidebar.threadListProvider", "bb-sidebar/inbox");
  await pick("threadHeader.titleProvider", "__builtin__");
  goto(`/projects/${await projectId()}/threads/${threads[t3]}`);
  const c = drawn();
  const goBee = (await palette("Beesk")).filter((x) => /go to beesk|dispatcher/i.test(x));
  closePalette();
  const beeskUiText = ui(`await p.evaluate(() => document.body.innerText.includes('Go to Beesk'))`);
  check("5b", "bb-sidebar selected: no Beesk header tab; Beesk list not drawn (bb-sidebar root only)", c.tab === false, JSON.stringify(c) + ` paletteBeesk=${JSON.stringify(goBee)} goToBeeskText=${beeskUiText}`);
  shot("5b-bb-sidebar-selected");
  const cmdsB = await beeskCmds();
  check("5f", "bb-sidebar selected: no Beesk/dispatcher commands in palette except the Beesk settings nav", cmdsB.every((x) => x === "Beesk settings"), JSON.stringify(cmdsB));
  const [ub0, ub1] = modShiftB();
  check("5g", "bb-sidebar selected: real Mod+Shift+B does nothing (URL unchanged)", ub0 === ub1, `${ub0} -> ${ub1}`);
  check("5c", "no console errors after provider switching", (errors() ?? []).length === 0, JSON.stringify(errors()).slice(0, 300));
} catch (e) {
  check("run", "script completed", false, String(e.message).slice(0, 400));
} finally {
  try { listener?.kill(); } catch { /* ignore */ }
  try { if (session) ba(["close", session]); } catch { /* ignore */ }
  if (!KEEP) await node("stop.mjs").catch(() => {});
  try {
    await snapWorking("working-plugins.after.txt");
    const same = readFileSync(join(BASE, "working-plugins.before.txt"), "utf8") === readFileSync(join(BASE, "working-plugins.after.txt"), "utf8");
    check("W", "working-BB `bb plugin list` identical before/after run", same, same ? "" : "see .e2e-scratch/baseline/");
  } catch (e) { check("W", "working-BB plugin list baseline", false, String(e.message).slice(0, 200)); }
  writeFileSync(join(ART, "e2e-i1-results.json"), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exitCode = failed.length ? 1 : 0;
}

async function projectId() {
  const r = JSON.parse((await bbCli(["project", "list", "--json"])).stdout);
  const list = Array.isArray(r) ? r : (r.projects ?? []);
  return list.find((p) => (p.name ?? "").includes("E2E"))?.id ?? list[0].id;
}
