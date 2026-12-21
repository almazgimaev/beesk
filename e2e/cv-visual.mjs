#!/usr/bin/env node
// Visual check of content-visibility rows (>=100 rows): focus ring, group expand, scroll round trip, drag.
//   nice -n 10 node cv-visual.mjs [--threads 150]
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BB_BIN, INSTANCE, REPO, SCRATCH_ROOT, bbCli, buildEnv, readState, run } from "./lib/stand.mjs";
import { createUi } from "./lib/ui.mjs";
import { mkdirSync } from "node:fs";

const N = Number(process.argv.includes("--threads") ? process.argv[process.argv.indexOf("--threads") + 1] : 150);
const MACHINE = readFileSync(join(homedir(), ".bb/host-id"), "utf8").trim();
const node = (f, ...a) => run(process.execPath, [join(import.meta.dirname, f), ...a], { env: process.env, cwd: import.meta.dirname, timeoutMs: 600_000 });
const res = [];
const check = (id, name, pass, ev = "") => { res.push({ id, pass: !!pass }); console.log(`${pass ? "PASS" : "FAIL"} ${id} ${name}${ev ? " — " + String(ev).slice(0, 300) : ""}`); };
try {
  await node("reset.mjs"); await node("start.mjs");
  const st = readState();
  const URL = `http://127.0.0.1:${st.port}`;
  await run(BB_BIN, ["plugin", "build", REPO], { env: buildEnv(st), cwd: REPO, timeoutMs: 600_000 });
  await bbCli(["plugin", "install", `path:${REPO}`, "--yes"], { timeoutMs: 600_000 });
  const repo = join(INSTANCE, "repo"); mkdirSync(repo, { recursive: true });
  await run("git", ["init", "--initial-branch=main", repo]);
  await run("git", ["-C", repo, "-c", "user.name=E", "-c", "user.email=e@x.invalid", "commit", "--allow-empty", "-m", "f"]);
  const pid = (JSON.parse((await bbCli(["project", "create", "--name", "CV fixture", "--root", repo, "--json"])).stdout)).id;
  const ids = [];
  for (let i = 0; i < N; i += 3) {
    const batch = [];
    for (let k = i; k < Math.min(N, i + 3); k++) batch.push((async () => {
      const r = JSON.parse((await bbCli(["thread", "spawn", "--project", pid, "--title", `CV thread ${k}`, "--prompt", "", "--provider", "codex", "--model", "gpt-5", "--environment", repo, "--json"])).stdout);
      const id = r.id ?? r.thread?.id;
      await bbCli(["thread", "stop", id, "--json"], { allowFailure: true });
      await bbCli(["thread", "wait", id, "--status", "idle", "--timeout", "30s", "--json"], { allowFailure: true });
      ids.push(id);
    })());
    await Promise.all(batch);
  }
  await bbCli(["settings", "ui", "set", "sidebar.threadListProvider", "beesk/beesk-list"]);
  const D = ids[0];
  for (const c of ids.slice(1, 4)) await bbCli(["beesk", "sidebar", "parent", D, "--thread", c]);
  const B = createUi({ getUrl: () => URL, machine: MACHINE, artDir: join(SCRATCH_ROOT, "artifacts"), prefix: "cv" });
  const { ui, evalPage, goto, clickAt } = B;
  B.open(); goto("/"); await sleep(3000);
  const flag = await evalPage("!!document.querySelector('[data-beesk-root][data-long-list]')");
  const rows = await evalPage("document.querySelectorAll('[data-beesk-row]').length");
  check("cv0", "long-list mode on (data-long-list) with >=100 rows", flag && rows >= 100, `rows=${rows}`);
  const cvOn = await evalPage("getComputedStyle(document.querySelector('[data-beesk-row]')).contentVisibility");
  check("cv0b", "rows use content-visibility:auto", cvOn === "auto", cvOn);
  // focus ring on a row far down (first Tab into list, then arrow/tab several rows)
  const focusInfo = ui(`await p.evaluate(() => { const r = [...document.querySelectorAll('[data-beesk-row] a[data-sidebar-thread-id], [data-beesk-row] button')]; const a = r[40]; a.scrollIntoView({block:'center'}); a.focus(); }); await new Promise(r=>setTimeout(r,500));
    await p.keyboard.press('Tab'); await new Promise(r=>setTimeout(r,300)); await p.keyboard.down('Shift'); await p.keyboard.press('Tab'); await p.keyboard.up('Shift'); await new Promise(r=>setTimeout(r,500));
    await p.evaluate(() => { const a = document.activeElement; const row = a.closest('[data-beesk-row]'); const cs = getComputedStyle(a); const rr = row.getBoundingClientRect(), ar = a.getBoundingClientRect(); return { tag: a.tagName, outline: cs.outlineStyle + ' ' + cs.outlineWidth, shadow: cs.boxShadow.slice(0,80), insideRow: ar.left >= rr.left - 0.5 && ar.right <= rr.right + 0.5 && ar.top >= rr.top - 0.5 && ar.bottom <= rr.bottom + 0.5, focusVisible: a.matches(':focus-visible'), rowCv: getComputedStyle(row).contentVisibility }; })`);
  console.log(JSON.stringify(focusInfo));
  B.shot("focus-ring");
  check("cv1", "keyboard focus (focus-visible) shows a ring and stays inside its row", focusInfo?.focusVisible && focusInfo.insideRow && (!/^none/.test(focusInfo.outline) || /rgba?\((?!0, 0, 0, 0)/.test(focusInfo.shadow)), JSON.stringify(focusInfo));
  // scroll to bottom and back: measure anchor jumps
  const jump = ui(`const sc = await p.evaluate(() => { let e = document.querySelector('[data-beesk-row]'); while (e && !(e.scrollHeight > e.clientHeight + 50 && /(auto|scroll)/.test(getComputedStyle(e).overflowY))) e = e.parentElement; window.__sc = e; return e ? e.scrollHeight : -1; });
    if (sc < 0) throw new Error('no scroller');
    const out = await p.evaluate(async () => { const e = window.__sc; const h0 = e.scrollHeight; const heights = [h0]; const steps = 12; for (let i = 1; i <= steps; i++) { e.scrollTop = (e.scrollHeight - e.clientHeight) * i / steps; await new Promise(r => setTimeout(r, 120)); heights.push(e.scrollHeight); } const bottom = e.scrollTop; for (let i = steps - 1; i >= 0; i--) { e.scrollTop = (e.scrollHeight - e.clientHeight) * i / steps; await new Promise(r => setTimeout(r, 120)); heights.push(e.scrollHeight); } return { h0, hMin: Math.min(...heights), hMax: Math.max(...heights), top: e.scrollTop, bottom }; });
    out`);
  console.log(JSON.stringify(jump));
  check("cv2", "scroll bottom and back: scrollHeight drift <= 3% and returns to top", jump && (jump.hMax - jump.hMin) / jump.h0 <= 0.03 && jump.top <= 2, JSON.stringify(jump));
  B.shot("scrolled-top");
  // expand group
  const exp = ui(`await p.evaluate(() => { const b = document.querySelector('button[aria-label*="child thread"]'); b?.scrollIntoView({block:'center'}); }); await new Promise(r=>setTimeout(r,500)); await p.evaluate(() => document.querySelector('button[aria-label*="child thread"]')?.click()); await new Promise(r=>setTimeout(r,900)); await p.evaluate(() => ({ children: [...document.querySelectorAll('button[aria-label*="child thread"]')][0]?.closest('li')?.querySelectorAll('a, [data-thread-id]').length }))`);
  B.shot("group-expanded");
  check("cv3", "expanding a group with 3 children shows them", (exp?.children ?? 0) >= 3, JSON.stringify(exp));
  // drag-drop: drag a row onto another and check the lifted row isn't clipped and the list survives
  const drag = ui(`const pos = await p.evaluate(() => { const rows = [...document.querySelectorAll('[data-beesk-row]')]; rows[6].scrollIntoView({block:'center'}); const r = rows[6].getBoundingClientRect(); const r2 = rows[3].getBoundingClientRect(); return { x: r.x + 40, y: r.y + r.height/2, y2: r2.y + r2.height/2 }; });
    await p.mouse.move(pos.x, pos.y); await p.mouse.down(); for (let i = 1; i <= 8; i++) { await p.mouse.move(pos.x + 4, pos.y + (pos.y2 - pos.y) * i / 8); await new Promise(r=>setTimeout(r,60)); }
    const mid = await p.evaluate(() => ({ dragging: document.querySelectorAll('[data-dragging]').length, cv: [...document.querySelectorAll('[data-dragging]')].map(e => getComputedStyle(e).contentVisibility) }));
    await p.screenshot({path:${JSON.stringify(join(SCRATCH_ROOT, "artifacts/cv-drag.png"))}});
    await p.mouse.up(); await new Promise(r=>setTimeout(r,600));
    ({ mid, rowsAfter: await p.evaluate(() => document.querySelectorAll('[data-beesk-row]').length) })`);
  console.log(JSON.stringify(drag));
  check("cv4", "drag: dragged row opts out of content-visibility; list intact after drop", (drag.mid.dragging === 0 || drag.mid.cv.every((v) => v === "visible")) && drag.rowsAfter >= 100, JSON.stringify(drag));
  const errs = (B.errors() ?? []).filter((e) => !/ResizeObserver loop/.test(e));
  check("cv5", "no console errors", errs.length === 0, JSON.stringify(errs).slice(0, 200));
  B.close();
} catch (e) { console.error(e.stack ?? e); check("run", "completed", false, e.message); }
finally { await node("stop.mjs").catch(() => {}); console.log(`${res.filter((r) => r.pass).length}/${res.length} passed`); process.exitCode = res.every((r) => r.pass) ? 0 : 1; }
