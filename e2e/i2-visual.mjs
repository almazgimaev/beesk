#!/usr/bin/env node
// Visual regression E2E for Beesk I2 (dispatcher control + task colours), two profiles: clean, with-bb-sidebar.
//   node i2-visual.mjs [--keep] [--machine <host-id>] [--profile clean|with-bb-sidebar]
// Fresh isolated instance per profile (reset -> start -> seed 4 idle threads -> build+install Beesk). Exit 1 on any FAIL.
// Real agent turns are out of scope (no provider account): the ```task fence stays unit-tested. The transfer offer popup is
// produced by importing a thread file that carries a context-usage event (lib/inject-usage.mjs), then idling the dispatcher.
// Screenshots: .e2e-scratch/artifacts/i2-*.png ; results: .e2e-scratch/artifacts/e2e-i2-results.json
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { injectUsage } from "./lib/inject-usage.mjs";
import { BB_BIN, REPO, SCRATCH_ROOT, bbCli, buildEnv, readState, run } from "./lib/stand.mjs";
import { createUi } from "./lib/ui.mjs";

const args = process.argv.slice(2);
const KEEP = args.includes("--keep");
const flag = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const MACHINE = flag("--machine") ?? readFileSync(join(homedir(), ".bb/host-id"), "utf8").trim();
const ONLY = flag("--profile");
const ART = join(SCRATCH_ROOT, "artifacts");
const BASE = join(SCRATCH_ROOT, "baseline"); // outside instance/, reset never wipes it
mkdirSync(BASE, { recursive: true });
const results = [];
let tag = "";
const check = (id, name, pass, evidence = "") => {
  const full = tag ? `${tag}/${id}` : id;
  results.push({ id: full, name, pass: !!pass, evidence });
  console.log(`${pass ? "PASS" : "FAIL"} ${full} ${name}${evidence ? ` — ${String(evidence).slice(0, 400)}` : ""}`);
};
const node = (f, ...a) => run(process.execPath, [join(import.meta.dirname, f), ...a], { env: process.env, cwd: import.meta.dirname, timeoutMs: 600_000 });
const snapWorking = (name) => run(process.execPath, [join(import.meta.dirname, "snapshot-working.mjs"), join(BASE, name)], { env: process.env, cwd: import.meta.dirname });

let URL;
const B = createUi({ getUrl: () => URL, machine: MACHINE, artDir: ART, prefix: "i2" });
const { ui, until, evalPage, clickAt, palette, closePalette, goto } = B;
let resizeLoop = 0; // 'ResizeObserver loop completed with undelivered notifications' is a benign browser notice; counted, reported as INFO
const errors = () => { const all = B.errors() ?? []; resizeLoop = Math.max(resizeLoop, all.filter((e) => /ResizeObserver loop/.test(e)).length); return all.filter((e) => !/ResizeObserver loop/.test(e)); };
const shot = (name) => B.shot(`${tag}-${name}`);
const cli = async (a, opts) => (await bbCli(a, { allowFailure: true, ...opts }));
const J = async (a) => JSON.parse((await bbCli(a)).stdout);
const projectId = async () => { const r = await J(["project", "list", "--json"]); return (Array.isArray(r) ? r : r.projects).find((p) => (p.name ?? "").includes("E2E"))?.id; };
const chat = async (id) => goto(`/projects/${await projectId()}/threads/${id}`);
const pick = (k, v) => bbCli(["settings", "ui", "set", k, v]);
const status = async () => JSON.parse((await bbCli(["beesk", "dispatcher", "status"])).stdout);
const rpc = async (m) => JSON.parse((await bbCli(["plugin", "rpc", "call", "beesk", m, "--json"])).stdout);
const tasks = async (...a) => JSON.parse((await bbCli(["beesk", "tasks", "list", "--json", ...a])).stdout);
const toasts = async () => (await evalPage(`[...document.querySelectorAll('[data-sonner-toast]')].map(t => t.innerText.replace(/\\s+/g,' ').trim())`)).filter((t) => !/401|unexpected status|^Beesk This thread needs/i.test(t)); // the auto-created Beesk dispatcher (no provider account) errors by design; t4 got one real turn (offer test) with no provider account: its 401 error popup is expected
const hasHeaderTab = () => evalPage("[...document.querySelectorAll('button,a,[role=tab]')].some(e => e.textContent.trim() === 'Beesk' && e.closest('header, [class*=header]'))");
const DOTS_IN = (id) => `(document.querySelector('a[data-sidebar-thread-id="${id}"]')?.closest('li')?.querySelectorAll('[data-beesk-task-color]').length ?? -1)`; // child rows are not anchors: count the dots inside the parent li
const rowDot = (id) => evalPage(DOTS_IN(id));
const _unused = (id) => evalPage(`!!document.querySelector('a[data-sidebar-thread-id="${id}"]')?.parentElement?.querySelector('[data-beesk-task-color]')`);
const strip = () => evalPage("document.querySelectorAll('.beesk-tasks-strip').length");
const dots = () => evalPage("document.querySelectorAll('.beesk-task-dot-wrap').length");

async function suite(profile) {
  tag = profile;
  await node("reset.mjs");
  await node("start.mjs");
  const state = readState();
  URL = `http://127.0.0.1:${state.port}`;
  await node("seed-profile.mjs", "clean", "--threads", "4", "--idle");
  const build = await run(BB_BIN, ["plugin", "build", REPO], { env: buildEnv(state), cwd: REPO, timeoutMs: 600_000 });
  console.log(build.stdout.trim().split("\n").slice(-1)[0]);
  await bbCli(["plugin", "install", `path:${REPO}`, "--yes"], { timeoutMs: 600_000 });
  if (profile === "with-bb-sidebar") await node("seed-profile.mjs", "with-bb-sidebar");
  await pick("sidebar.threadListProvider", "beesk/beesk-list");
  await pick("threadHeader.titleProvider", "beesk/beesk-dispatcher-tab");
  const list = (await J(["thread", "list", "--json"])).filter((t) => /^E2E thread/.test(t.title));
  const id = Object.fromEntries(list.map((t) => [t.title.replace("E2E thread ", "t"), t.id]));
  B.open();
  goto("/");

  // ================= DISPATCHER =================
  // --- first-use onboarding (I10): the Beesk list mounting with no dispatcher auto-creates a pinned "Beesk" dispatcher ---
  const dispReady = async (not) => { for (let i = 0; i < 60; i++) { const s = await status(); if (s.enabled && s.dispatcher && s.dispatcher !== not) return s; await sleep(1000); } return await status(); };
  const sa = await dispReady();
  const ta0 = sa.dispatcher ? await J(["thread", "get", sa.dispatcher, "--json"]) : {};
  const ta = ta0.thread ?? ta0;
  check("d0a", "clean list mount auto-creates a dispatcher", sa.enabled === true && !!sa.dispatcher && !Object.values(id).includes(sa.dispatcher), JSON.stringify(sa).slice(0, 160));
  check("d0b", "auto-created dispatcher is titled Beesk and pinned", ta.title === "Beesk" && ta.pinnedAt != null, JSON.stringify({ title: ta.title, pinnedAt: ta.pinnedAt }));
  shot("d0-auto-dispatcher");
  await bbCli(["thread", "delete", sa.dispatcher, "--yes"], { allowFailure: true });
  goto("/");
  const sb = await dispReady(sa.dispatcher);
  check("d0c", "deleted dispatcher is recreated on the next list mount", sb.enabled === true && !!sb.dispatcher && sb.dispatcher !== sa.dispatcher, `${sa.dispatcher} -> ${sb.dispatcher}`);
  await bbCli(["beesk", "dispatcher", "clear"]);
  goto("/"); await sleep(8000);
  const sc = await status();
  check("d0d", "explicit clear: not recreated on the next mount", sc.enabled === false && sc.dispatcher === null, JSON.stringify(sc).slice(0, 160));
  // --- none chosen ---
  const s0 = await status();
  check("d1a", "no dispatcher: `dispatcher status` = off", s0.enabled === false && s0.dispatcher === null, JSON.stringify(s0));
  const ctl0 = await rpc("getDispatcherControl");
  check("d1b", "no dispatcher: RPC getDispatcherControl enabled:false", ctl0.enabled === false, JSON.stringify(ctl0).slice(0, 120));
  const tr = await cli(["beesk", "dispatcher", "transfer"]);
  check("d1c", "no dispatcher: `transfer` refuses (non-zero, says control is off)", tr.code !== 0 && /off/i.test(tr.stdout + tr.stderr), `${tr.code} ${(tr.stdout + tr.stderr).trim().slice(0, 100)}`);
  await chat(id.t2);
  await sleep(5000);
  const t0 = await toasts();
  check("d1d", "no dispatcher: no popup after 5 s on a chat", t0.length === 0, JSON.stringify(t0));
  check("d1e", "no dispatcher: no header Beesk tab on a chat", (await hasHeaderTab()) === false);
  shot("d1-off");

  // --- choose via UI (palette), header tab, show, task groups ---
  await chat(id.t1);
  const pal = await palette("dispatcher");
  check("d2a", "palette offers 'Set this thread as the dispatcher' once", pal.filter((x) => x.startsWith("Set this thread as the dispatcher")).length === 1, JSON.stringify(pal));
  ui("await p.keyboard.press('Enter'); await new Promise(r=>setTimeout(r,2500)); 1");
  const s1 = await status();
  check("d2b", "UI choose: status enabled, dispatcher = chosen thread", s1.enabled === true && s1.dispatcher === id.t1, JSON.stringify(s1).slice(0, 200));
  check("d2c", "header shows the Beesk tab on the dispatcher chat", await until("[...document.querySelectorAll('button,a,[role=tab]')].some(e => e.textContent.trim() === 'Beesk')"));
  shot("d2-dispatcher-tab");
  await bbCli(["beesk", "sidebar", "parent", id.t1, "--thread", id.t2]);
  await bbCli(["beesk", "sidebar", "parent", id.t1, "--thread", id.t3]);
  const show = (await bbCli(["beesk", "dispatcher", "show"])).stdout;
  check("d2d", "`dispatcher show` bounded (<=201 lines) and names the dispatcher", show.split("\n").length <= 201 && show.includes(id.t1), `${show.split("\n").length} lines`);
  await bbCli(["beesk", "dispatcher", "task-group", id.t2, "personal"]);
  const sg = (await bbCli(["beesk", "dispatcher", "show"])).stdout;
  check("d2e", "task-group set on a child shows in `show`", sg.includes(id.t2) && /personal/i.test(sg.split(id.t2)[1]?.split("\n")[0] ?? ""), sg.split("\n").filter((l) => l.includes(id.t2)).join(" | "));
  await bbCli(["beesk", "dispatcher", "task-group", id.t2, "auto"]);
  const sg2 = (await bbCli(["beesk", "dispatcher", "show"])).stdout;
  check("d2f", "task-group auto clears the explicit entry", !sg2.split("\n").some((l) => l.includes(id.t2) && /personal/i.test(l)), sg2.split("\n").filter((l) => l.includes(id.t2)).join(" | "));

  // --- clear ---
  await bbCli(["beesk", "dispatcher", "clear"]);
  const s2 = await status();
  check("d3a", "clear: status returns to off", s2.enabled === false && s2.dispatcher === null, JSON.stringify(s2));
  await chat(id.t1);
  check("d3b", "clear: header Beesk tab gone", (await hasHeaderTab()) === false);

  // --- offer popup (needs context usage: import a patched thread file, then idle the dispatcher) ---
  const ctx = await injectUsage(id.t4);
  check("d4a", "seeded dispatcher thread has context usage (900k/1M)", /900,000/.test(ctx), ctx);
  await bbCli(["beesk", "dispatcher", "set", id.t4]);
  await chat(id.t3);
  await cli(["thread", "tell", id.t4, "e2e ping"]);
  await sleep(4000);
  await cli(["thread", "stop", id.t4]);
  const gotOffer = await until(`[...document.querySelectorAll('[data-sonner-toast]')].some(t => /Transfer/.test(t.innerText) && /Later/.test(t.innerText))`, 24);
  check("d4b", "offer popup renders with Transfer and Later buttons", gotOffer, JSON.stringify(await toasts()));
  shot("d4-popup-light");
  const dark1 = await B.scheme("dark");
  shot("d4-popup-dark");
  check("d4c", "dark scheme applied by bb (html.dark) for popup shot", dark1);
  await B.scheme("light");
  const sOff = await status();
  check("d4d", "status reports notice=offered", sOff.notice === "offered", JSON.stringify(sOff).slice(0, 160));
  for (let i = 0; i < 3 && (await status()).notice === "offered"; i++) {
    clickAt(`[...document.querySelectorAll('[data-sonner-toast] button')].find(b => b.textContent.trim() === 'Later')`);
    await sleep(2000);
  }
  const gone = await until(`![...document.querySelectorAll('[data-sonner-toast]')].some(t => /Transfer/.test(t.innerText))`);
  const sLater = await status();
  check("d4e", "Later dismisses the popup and records notice=later", gone && sLater.notice === "later", JSON.stringify(sLater).slice(0, 160));
  await bbCli(["beesk", "dispatcher", "clear"]);

  // --- settings ---
  goto("/settings/plugins/beesk");
  const sec = evalPage(`(() => { const h = [...document.querySelectorAll('h2,h3')].find(x => x.textContent.trim() === 'Handoff to a fresh chat'); return !!h; })()`);
  check("d5a", "Settings: Dispatcher section shows the handoff group", await sec);
  const sw = await evalPage(`Object.fromEntries([...document.querySelectorAll('[role=switch]')].map(s => [s.getAttribute('aria-label') ?? s.closest('[class]')?.innerText?.slice(0,60), s.getAttribute('aria-checked')]))`);
  const keyOf = (re) => Object.entries(sw).find(([k]) => re.test(k ?? ""));
  const compact = keyOf(/auto-compact/i), desktop = keyOf(/desktop notifications/i);
  check("d5b", "defaults: auto-compact OFF, desktop notifications OFF", compact?.[1] === "false" && desktop?.[1] === "false", JSON.stringify({ compact, desktop }));
  const sectionText = await evalPage(`(document.body.innerText)`);
  check("d5c", "settings text is English (no Cyrillic)", !/[Ѐ-ӿ]/.test(sectionText));
  ui(`await p.evaluate(() => { document.querySelectorAll('h2,h3').forEach(h => h.textContent.trim() === 'Handoff to a fresh chat' && h.scrollIntoView()); }); await new Promise(r=>setTimeout(r,500)); 1`);
  shot("d5-settings");
  check("d6", "no console errors in dispatcher flow", (errors() ?? []).length === 0, JSON.stringify(errors()).slice(0, 300));

  // ================= TASKS =================
  await bbCli(["beesk", "dispatcher", "set", id.t1]);
  await bbCli(["beesk", "sidebar", "parent", id.t1, "--thread", id.t2]);
  await bbCli(["beesk", "sidebar", "parent", id.t1, "--thread", id.t3]);
  await bbCli(["beesk", "tasks", "reset"], { allowFailure: true });
  const base = await tasks();
  check("t0", "tasks list --json is a bounded envelope", typeof base.entries === "object" && "total" in base && "nextOffset" in base, JSON.stringify(base).slice(0, 120));
  await bbCli(["beesk", "tasks", "assign", id.t2]);
  await bbCli(["beesk", "tasks", "assign", id.t3, "c5"]);
  const l1 = await tasks();
  const e2 = l1.entries[id.t2], e3 = l1.entries[id.t3];
  check("t1a", "CLI assign: list shows t2 (auto colour) and t3 = c5", !!e2 && e3?.color === "c5", JSON.stringify(l1.entries));
  goto("/"); // children sit under the dispatcher row: expand its child group
  await until(`!!document.querySelector('a[data-sidebar-thread-id="${id.t1}"]')?.parentElement?.querySelector('button[aria-label*="child thread"]')`);
  clickAt(`document.querySelector('a[data-sidebar-thread-id="${id.t1}"]').parentElement.querySelector('button[aria-label*="child thread"]')`);
  await sleep(800);
  if (!(await until(`${DOTS_IN(id.t1)} >= 1`, 4))) { clickAt(`document.querySelector('a[data-sidebar-thread-id="${id.t1}"]').parentElement.querySelector('button[aria-label*="child thread"]')`); await sleep(800); }
  check("t1b", "Beesk rows draw colour dots for the 2 assigned children under the dispatcher row, none on top-level t4", (await until(`${DOTS_IN(id.t1)} === 2`)) && (await rowDot(id.t4)) === 0);
  shot("t1-row-dots-light");
  await bbCli(["beesk", "tasks", "release", id.t2]);
  check("t1c", "CLI release: dot disappears live", await until(`${DOTS_IN(id.t1)} === 1`));
  await bbCli(["beesk", "tasks", "assign", id.t2]);
  check("t1d", "CLI assign again: dot returns live", await until(`${DOTS_IN(id.t1)} === 2`));
  await chat(id.t1);
  check("t2a", "header strip renders on the dispatcher (parent) chat whose children have colours", await until("document.querySelectorAll('.beesk-tasks-strip').length === 1"), `strips=${await strip()}`);
  shot("t2-strip-light");
  const stripText = await evalPage("document.querySelector('.beesk-tasks-strip')?.innerText.replace(/\\s+/g,' ')");
  check("t2b", "strip shows group name and counts", /Work|Personal/.test(stripText ?? ""), stripText);
  clickAt("document.querySelector('.beesk-tasks-group')");
  const menu = await until("!!document.querySelector('.beesk-tasks-menu')");
  check("t2c", "group menu opens (Work / Personal entries)", menu && /Work/.test(await evalPage("document.querySelector('.beesk-tasks-menu')?.innerText")), await evalPage("document.querySelector('.beesk-tasks-menu')?.innerText.replace(/\\s+/g,' ')"));
  shot("t2-group-menu-light");
  ui("await p.keyboard.press('Escape'); 1");
  const darkOk = await B.scheme("dark");
  shot("t2-strip-dark");
  clickAt("document.querySelector('.beesk-tasks-group')");
  await sleep(600);
  shot("t2-group-menu-dark");
  ui("await p.keyboard.press('Escape'); 1");
  check("t2d", "dark scheme applied by bb (html.dark) for strip shots", darkOk);
  await B.scheme("light");
  const cmds = (await palette("Tasks")).filter((x) => /^Tasks:/.test(x));
  closePalette();
  check("t2e", "Beesk selected: Tasks palette commands offered once each (4)", cmds.length === 4 && new Set(cmds).size === 4, JSON.stringify(cmds));
  check("t2f", "no console errors in tasks UI flow", (errors() ?? []).length === 0, JSON.stringify(errors()).slice(0, 300));

  // --- thread delete releases the colour ---
  await bbCli(["thread", "delete", id.t3, "--yes"]);
  let gone3 = false;
  for (let i = 0; i < 20 && !gone3; i++) { await sleep(1000); const l = await tasks(); const a = await tasks("--archive"); gone3 = !(id.t3 in l.entries) && !(id.t3 in a.entries); }
  check("t3", "thread delete: its colour entry is released (active + archive)", gone3);

  // --- NOT selected: native list, and bb-sidebar list when installed ---
  const others = [["__builtin__", "native"]];
  if (profile === "with-bb-sidebar") others.push(["bb-sidebar/inbox", "bb-sidebar"]);
  for (const [value, label] of others) {
    await pick("sidebar.threadListProvider", value);
    await pick("threadHeader.titleProvider", "__builtin__");
    const before = JSON.stringify(await tasks());
    const beforeA = JSON.stringify(await tasks("--archive"));
    await chat(id.t2);
    await sleep(2500);
    await chat(id.t1);
    await sleep(2500);
    check(`n-${label}-a`, `${label} list selected: no strip, no colour dots drawn`, (await strip()) === 0 && (await dots()) === 0, `strip=${await strip()} dots=${await dots()}`);
    const cm = (await palette("Tasks")).filter((x) => /^Tasks:/.test(x));
    closePalette();
    check(`n-${label}-b`, `${label} list selected: Tasks commands absent from palette`, cm.length === 0, JSON.stringify(cm));
    const gb = (await palette("Beesk")).filter((x) => /go to beesk|dispatcher/i.test(x));
    closePalette();
    check(`n-${label}-c`, `${label} list selected: no Go to Beesk / dispatcher commands`, gb.length === 0, JSON.stringify(gb));
    check(`n-${label}-d`, `${label} list selected: no kv write while opening chats (tasks list identical before/after)`, JSON.stringify(await tasks()) === before && JSON.stringify(await tasks("--archive")) === beforeA);
    check(`n-${label}-e`, `${label} list selected: no popup/toast`, (await toasts()).length === 0, JSON.stringify(await toasts()));
    shot(`n-${label}`);
  }
  await pick("sidebar.threadListProvider", "beesk/beesk-list");
  await pick("threadHeader.titleProvider", "beesk/beesk-dispatcher-tab");
  await chat(id.t1);
  check("n-back", "Beesk reselected: strip returns", await until("document.querySelectorAll('.beesk-tasks-strip').length === 1"), `strips=${await strip()}`);
  if (profile === "with-bb-sidebar") {
    check("g04", "G-04: with bb-sidebar installed, Beesk draws exactly one strip and one tab (no duplicates)", (await strip()) === 1 && (await evalPage("[...document.querySelectorAll('button,a,[role=tab]')].filter(e => e.textContent.trim() === 'Beesk' && e.closest('header, [class*=header]')).length")) <= 1);
    const pl = (await cli(["plugin", "logs", "beesk"])).stdout.split("\n").filter((l) => /\b(error|exception|unhandled)\b/i.test(l));
    check("g04b", "beesk plugin log has no errors", pl.length === 0, pl.slice(0, 3).join(" | "));
  } else {
    const pl = (await cli(["plugin", "logs", "beesk"])).stdout.split("\n").filter((l) => /\b(error|exception|unhandled)\b/i.test(l));
    check("log", "beesk plugin log has no errors", pl.length === 0, pl.slice(0, 3).join(" | "));
  }
  check("info-ro", "INFO ResizeObserver loop notices seen (benign, from the strip fit measurer)", true, String(resizeLoop));
  check("c", "no console errors at end of suite", (errors() ?? []).length === 0, JSON.stringify(errors()).slice(0, 300));
  B.close();
  if (!KEEP) await node("stop.mjs").catch(() => {});
}

try {
  await snapWorking("working-plugins.before.txt"); // read-only
  for (const p of ONLY ? [ONLY] : ["clean", "with-bb-sidebar"]) await suite(p);
} catch (e) {
  check("run", "script completed", false, String(e.stack ?? e.message).slice(0, 600));
  B.close();
  if (!KEEP) await node("stop.mjs").catch(() => {});
} finally {
  tag = "";
  try {
    await snapWorking("working-plugins.after.txt");
    const same = readFileSync(join(BASE, "working-plugins.before.txt"), "utf8") === readFileSync(join(BASE, "working-plugins.after.txt"), "utf8");
    check("W", "working-BB `bb plugin list` identical before/after run", same, same ? "" : "see .e2e-scratch/baseline/");
  } catch (e) { check("W", "working-BB plugin list baseline", false, String(e.message).slice(0, 200)); }
  writeFileSync(join(ART, "e2e-i2-results.json"), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exitCode = failed.length ? 1 : 0;
}
