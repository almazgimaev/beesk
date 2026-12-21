#!/usr/bin/env node
// Final pass: G-16 (uninstall Beesk -> BB native list, nothing ticking), P-60 (brand contrast light/dark), focus ring on row action buttons.
//   nice -n 10 node g16-p60.mjs [--threads 110] [--quiet-secs 120]
import { readFileSync, mkdirSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BB_BIN, INSTANCE, REPO, SCRATCH_ROOT, bbCli, buildEnv, readState, run, paths } from "./lib/stand.mjs";
import { createUi } from "./lib/ui.mjs";

const arg = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);
const N = Number(arg("--threads", 110));
const QUIET = Number(arg("--quiet-secs", 120));
const MACHINE = readFileSync(join(homedir(), ".bb/host-id"), "utf8").trim();
const node = (f, ...a) => run(process.execPath, [join(import.meta.dirname, f), ...a], { env: process.env, cwd: import.meta.dirname, timeoutMs: 600_000 });
const res = [];
const check = (id, name, pass, ev = "") => { res.push({ id, pass: !!pass }); console.log(`${pass ? "PASS" : "FAIL"} ${id} ${name}${ev ? " — " + String(ev).slice(0, 400) : ""}`); };
const art = join(SCRATCH_ROOT, "artifacts");
const readFrom = (file, from) => { const fd = openSync(file, "r"); const size = statSync(file).size; const b = Buffer.alloc(Math.max(0, size - from)); readSync(fd, b, 0, b.length, from); closeSync(fd); return b.toString("utf8"); };

// WCAG contrast of two CSS colours resolved through a canvas (handles color-mix/oklch)
const CONTRAST_JS = `(() => { const px = (c) => { const k = document.createElement('canvas'); k.width = k.height = 1; const x = k.getContext('2d', {willReadFrequently:true}); x.fillStyle = '#fff'; x.fillStyle = c; x.clearRect(0,0,1,1); x.fillRect(0,0,1,1); const d = x.getImageData(0,0,1,1).data; return [d[0],d[1],d[2],d[3]/255]; };
 const lum = ([r,g,b]) => { const f = (v) => { v/=255; return v<=0.03928? v/12.92 : Math.pow((v+0.055)/1.055,2.4); }; return 0.2126*f(r)+0.7152*f(g)+0.0722*f(b); };
 const over = (fg, bg) => fg.slice(0,3).map((v,i) => v*fg[3] + bg[i]*(1-fg[3]));
 const bgOf = (el) => { const stack = []; for (let e = el; e; e = e.parentElement) { const c = px(getComputedStyle(e).backgroundColor); if (c[3] > 0) { stack.push(c); if (c[3] >= 1) break; } } let base = [255,255,255]; for (const c of stack.reverse()) base = over(c, base); return base; };
 const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05); };
 return { px, over, bgOf, ratio }; })()`;

let st, URL, B;
try {
  await node("reset.mjs"); await node("start.mjs");
  st = readState(); URL = `http://127.0.0.1:${st.port}`;
  await run(BB_BIN, ["plugin", "build", REPO], { env: buildEnv(st), cwd: REPO, timeoutMs: 600_000 });
  await bbCli(["plugin", "install", `path:${REPO}`, "--yes"], { timeoutMs: 600_000 });
  const repo = join(INSTANCE, "repo"); mkdirSync(repo, { recursive: true });
  await run("git", ["init", "--initial-branch=main", repo]);
  await run("git", ["-C", repo, "-c", "user.name=E", "-c", "user.email=e@x.invalid", "commit", "--allow-empty", "-m", "f"]);
  const pid = JSON.parse((await bbCli(["project", "create", "--name", "G16 fixture", "--root", repo, "--json"])).stdout).id;
  const ids = [];
  for (let i = 0; i < N; i += 3) {
    await Promise.all([...Array(Math.min(3, N - i)).keys()].map(async (j) => {
      const r = JSON.parse((await bbCli(["thread", "spawn", "--project", pid, "--title", `G16 thread ${i + j}`, "--prompt", "", "--provider", "codex", "--model", "gpt-5", "--environment", repo, "--json"])).stdout);
      const id = r.id ?? r.thread?.id;
      await bbCli(["thread", "stop", id, "--json"], { allowFailure: true });
      await bbCli(["thread", "wait", id, "--status", "idle", "--timeout", "30s", "--json"], { allowFailure: true });
      ids.push(id);
    }));
  }
  await bbCli(["settings", "ui", "set", "sidebar.threadListProvider", "beesk/beesk-list"]);
  await bbCli(["settings", "ui", "set", "threadHeader.titleProvider", "beesk/beesk-dispatcher-tab"]);
  const D = ids[0];
  await bbCli(["beesk", "dispatcher", "set", D]);
  for (const c of ids.slice(1, 4)) await bbCli(["beesk", "sidebar", "parent", D, "--thread", c]);
  await bbCli(["beesk", "dispatcher", "task-group", ids[1], "personal"], { allowFailure: true });
  await bbCli(["beesk", "tasks", "assign", ids[2]], { allowFailure: true });
  B = createUi({ getUrl: () => URL, machine: MACHINE, artDir: art, prefix: "g16" });
  const { ui, evalPage, goto } = B;
  B.open(); goto("/"); await sleep(3000);

  // ===== 3. focus ring on row action buttons: A = long-list on (content-visibility), B = long-list attribute removed (no CV rule matches) =====
  const probe = (label) => ui(`await p.evaluate(() => { const rows = [...document.querySelectorAll('[data-beesk-row]')]; const row = rows[40]; row.scrollIntoView({block:'center'}); const btns = [...row.querySelectorAll('button')]; return btns.length; })`);
  const FOCUS = `await p.evaluate(() => { const row = [...document.querySelectorAll('[data-beesk-row]')][40]; row.scrollIntoView({block:'center'}); const first = row.querySelector('a, button'); first.focus(); }); await new Promise(r=>setTimeout(r,400));
    const seen = []; for (let i = 0; i < 6; i++) { await p.keyboard.press('Tab'); await new Promise(r=>setTimeout(r,250)); const o = await p.evaluate(() => { const a = document.activeElement; if (!a || !a.closest('[data-beesk-row]')) return null; const cs = getComputedStyle(a); const row = a.closest('[data-beesk-row]'); const rr = row.getBoundingClientRect(), ar = a.getBoundingClientRect(); const path = []; for (let e = a; e && e !== row; e = e.parentElement) path.push(e.tagName.toLowerCase() + (e.getAttribute('aria-label') ? '[aria-label="' + e.getAttribute('aria-label') + '"]' : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.split(/\\s+/).filter(Boolean).slice(0,3).join('.') : '')); return { tag: a.tagName, label: a.getAttribute('aria-label') || a.title || a.textContent.trim().slice(0,20), selector: path.reverse().join(' > '), focusVisible: a.matches(':focus-visible'), outline: cs.outlineStyle + ' ' + cs.outlineWidth + ' ' + cs.outlineColor, shadow: cs.boxShadow, opacity: cs.opacity, visibility: cs.visibility, insideRow: ar.left >= rr.left - 0.5 && ar.right <= rr.right + 0.5 && ar.top >= rr.top - 0.5 && ar.bottom <= rr.bottom + 0.5, rowCv: getComputedStyle(row).contentVisibility, parentOpacity: getComputedStyle(a.parentElement).opacity }; }); if (o) seen.push(o); }
    seen`;
  const withCv = ui(FOCUS); B.shot("focus-cv-on");
  console.log("CV ON:", JSON.stringify(withCv));
  await evalPage("(() => { document.querySelector('[data-beesk-root]').removeAttribute('data-long-list'); return 1; })()"); await sleep(600);
  const noCv = ui(FOCUS); B.shot("focus-cv-off");
  console.log("CV OFF:", JSON.stringify(noCv));
  const btnOn = withCv.filter((o) => o.tag === "BUTTON"), btnOff = noCv.filter((o) => o.tag === "BUTTON");
  const vis = (o) => (!/^none/.test(o.outline) && !/ 0px /.test(o.outline)) || o.shadow.split(/, (?=rgb|oklch)/).some((x) => !/ 0px 0px 0px 0px$/.test(x.trim()) && !/rgba\(0, 0, 0, 0\)/.test(x));
  check("f1", "row action buttons reached by Tab (both modes)", btnOn.length > 0 && btnOff.length > 0, `on=${btnOn.length} off=${btnOff.length}`);
  check("f2", "INFO focus ring on action buttons identical with/without content-visibility", btnOn.length > 0 && btnOn.every(vis) === btnOff.every(vis), `cvOn visible=${btnOn.map(vis)} cvOff visible=${btnOff.map(vis)}`);
  check("f3", "focused buttons inside row bounds (not clipped) with content-visibility", btnOn.every((o) => o.insideRow));
  console.log("FOCUS selector:", btnOn[0]?.selector);

  // ===== 2. P-60: brand contrast, light + dark =====
  goto("/"); await sleep(1500);
  const D_URL = `/projects/${pid}/threads/${D}`;
  for (const mode of ["light", "dark"]) {
    await B.scheme(mode); goto("/"); await sleep(1500);
    B.shot(`list-${mode}`);
    const c = ui(`const C = ${CONTRAST_JS}; await p.evaluate(() => 1); 1`);
    const list = await evalPage(`(() => { const C = ${CONTRAST_JS}; const root = document.querySelector('[data-beesk-root]') ?? document.body; const brand = getComputedStyle(root).getPropertyValue('--beesk-brand').trim(); const b = C.px(brand); const bg = C.bgOf(root); const hdrs = [...document.querySelectorAll('*')].filter(e => e.children.length === 0 && /^(Pinned|Active|Snoozed|Settled|Parked)( \\(\\d+\\))?$/.test(e.textContent.trim())); const h = hdrs[0]; const hc = h ? C.px(getComputedStyle(h).color) : null; return { brand, brandVsBg: +C.ratio(b.slice(0,3), bg).toFixed(2), bg: bg.map(Math.round), groupHeaderText: h ? h.textContent.trim() : null, groupHeaderColor: hc, groupHeaderContrast: h ? +C.ratio(C.over(hc, C.bgOf(h)), C.bgOf(h)).toFixed(2) : null }; })()`);
    console.log(mode, "list:", JSON.stringify(list));
    goto(D_URL); await sleep(2500);
    B.shot(`header-tab-${mode}`);
    const tab = await evalPage(`(() => { const C = ${CONTRAST_JS}; const tab = document.querySelector('.bb-beesk-tab'); if (!tab) return null; const mark = tab.querySelector('.bb-beesk-mark'); const out = {}; const bg0 = C.bgOf(tab.parentElement); const tcs = getComputedStyle(tab); const tabBg = C.over(C.px(tcs.backgroundColor), bg0); const txt = C.over(C.px(tcs.color), tabBg); out.tabText = +C.ratio(txt, tabBg).toFixed(2); out.markVsHeader = mark ? +C.ratio(C.over(C.px(getComputedStyle(mark).color), bg0), bg0).toFixed(2) : null; out.brandVsHeader = +C.ratio(C.px(getComputedStyle(document.documentElement).getPropertyValue('--beesk-brand').trim() || '#a0553a').slice(0,3), bg0).toFixed(2); out.tabBg = tabBg.map(Math.round); out.headerBg = bg0.map(Math.round); out.ariaCurrent = tab.getAttribute('aria-current'); return out; })()`);
    console.log(mode, "tab:", JSON.stringify(tab));
    check(`p60-${mode}`, `brand token contrast >=3:1 (UI) on list bg; header tab text >=4.5:1`, list.brandVsBg >= 3 && (!tab || tab.tabText >= 4.5), `${JSON.stringify(list)} ${JSON.stringify(tab)}`);
  }
  await B.scheme("light");

  // ===== 1. G-16: uninstall Beesk, restart stand, check native list =====
  B.close();
  await bbCli(["plugin", "uninstall", "beesk", "--yes"]);
  await node("stop.mjs"); await sleep(1500);
  await node("start.mjs"); st = readState(); URL = `http://127.0.0.1:${st.port}`;
  const p = paths(); const logFile = join(p.logs, "server.log");
  B = createUi({ getUrl: () => URL, machine: MACHINE, artDir: art, prefix: "g16" });
  B.open(); B.goto("/"); await sleep(3000);
  const native = await B.evalPage("(() => ({ beeskNodes: document.querySelectorAll('[data-beesk-root],[data-beesk-row],.bb-beesk-tab,[class*=\"beesk\"]').length, threadLinks: (document.body.innerText.match(/G16 thread \\d+/g) || []).length, titleHits: document.body.innerText.includes('G16 thread') }))()");
  console.log("native:", JSON.stringify(native));
  B.shot("after-uninstall");
  check("g1", "BB native list renders threads, no Beesk DOM in list", native.beeskNodes === 0 && native.threadLinks > 0 && native.titleHits, JSON.stringify(native));
  B.goto(`/projects/${pid}/threads/${D}`); await sleep(2000);
  const hdr = await B.evalPage("document.querySelectorAll('.bb-beesk-tab,[class*=\"beesk\"],[data-beesk-root]').length");
  B.shot("after-uninstall-thread");
  check("g2", "no leftover Beesk header tab / slot UI on dispatcher thread", hdr === 0, `beeskNodes=${hdr}`);
  const errs = (B.errors() ?? []).filter((e) => !/ResizeObserver loop/.test(e));
  check("g3", "no console errors after uninstall+restart", errs.length === 0, JSON.stringify(errs).slice(0, 300));
  const pl = (await bbCli(["plugin", "list"])).stdout;
  check("g4", "beesk absent from isolated `plugin list`", !/^beesk\b/m.test(pl) && !/\bbeesk@/.test(pl), pl.split("\n").filter((l) => /beesk/i.test(l)).join("|"));
  B.close();
  // quiet period: no beesk lines / no growth beyond baseline noise
  const start = statSync(logFile).size; await sleep(QUIET * 1000);
  const grown = readFrom(logFile, start); const beeskLines = grown.split("\n").filter((l) => /beesk/i.test(l));
  console.log(`log grew ${grown.length} bytes in ${QUIET}s; beesk lines ${beeskLines.length}; other lines ${grown.split("\n").filter(Boolean).length - beeskLines.length}`);
  check("g5", `server log has no Beesk activity over ${QUIET}s`, beeskLines.length === 0, beeskLines.slice(0, 3).join(" | "));
  const ps = (await run("ps", ["-axo", "pid,command"], { allowFailure: true })).stdout.split("\n").filter((l) => /beesk/i.test(l) && l.includes(".e2e-scratch") && !/zsh -c|ps -axo/.test(l));
  check("g6", "no beesk worker process of the isolated stand", ps.length === 0, ps.join(" | ").slice(0, 300));
} catch (e) { console.error(e.stack ?? e); check("run", "completed", false, e.message); }
finally { try { B?.close(); } catch {} await node("stop.mjs").catch(() => {}); console.log(`${res.filter((r) => r.pass).length}/${res.length} passed`); process.exitCode = res.every((r) => r.pass) ? 0 : 1; }
