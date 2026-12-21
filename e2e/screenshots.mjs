#!/usr/bin/env node
// README screenshots (docs/screenshots/NN-name.png) from the isolated stand: light theme, 1100x690 viewport, each shot a 16:10 clip of the feature scaled to 2400x1500
// (every PNG is 2400x1500), synthetic English demo data only.
//   1. start the stand, build and install Beesk (see README.md), 2. node demo-seed.mjs, 3. node screenshots.mjs [--machine id]
// Never calls Telegram or OpenAI: the Telegram card shows a stored fake token (written straight into the stand's
// secret file), unverified, and voice is only switched on, not verified.
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { hostname } from "node:os";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  INSTANCE,
  REPO,
  SCRATCH_ROOT,
  bbCli,
  readState,
} from "./lib/stand.mjs";
import { createUi } from "./lib/ui.mjs";

const args = process.argv.slice(2);
const MACHINE = args.includes("--machine")
  ? args[args.indexOf("--machine") + 1]
  : hostname().split(".")[0];
const ART = join(SCRATCH_ROOT, "artifacts");
const OUT = join(REPO, "docs/screenshots");
mkdirSync(OUT, { recursive: true });
const demo = JSON.parse(readFileSync(join(SCRATCH_ROOT, "demo.json"), "utf8"));
const URL = `http://127.0.0.1:${readState().port}`;
const B = createUi({
  getUrl: () => URL,
  machine: MACHINE,
  artDir: ART,
  prefix: "shot",
});
const { ui, goto } = B;
const dispatcherPath = `/projects/${demo.projects["Acme web"].id}/threads/${demo.threads.Beesk}`;

// Every shot is a clip of the 1100x690 viewport with a 16:10 aspect, scaled to exactly 2400x1500 px, so each feature fills the frame.
let VW = 1100,
  VH = 688;
const OUT_W = 2400;
/** Smaller viewport = bigger UI in the same 2400x1500 output; width is a multiple of 16 so the 16:10 height is whole pixels. */
const view = (w, dsf = 1) => {
  VW = w;
  VH = (w * 10) / 16;
  ui(
    `await p.setViewport({width:${VW},height:${VH},deviceScaleFactor:${dsf}}); 1`,
  );
};
const rectJs = async (find) =>
  ui(
    `return await p.evaluate(() => { const els = (${find})(); const rs = els.filter(Boolean).map((e) => e.getBoundingClientRect()); if (!rs.length) return null; const x = Math.min(...rs.map((r) => r.left)), y = Math.min(...rs.map((r) => r.top)); return { x, y, w: Math.max(...rs.map((r) => r.right)) - x, h: Math.max(...rs.map((r) => r.bottom)) - y }; })`,
  );
/** Grow a rect by pad, fix its aspect to 16:10 around its centre, keep it inside the viewport. */
const fit = (r, pad = 24, minW = 0, left = false) => {
  let w = Math.max(r.w + pad * 2, (r.h + pad * 2) * 1.6, minW);
  w = Math.min(w, VW);
  const h = w / 1.6;
  const x = Math.min(
    Math.max(left ? r.x - pad : r.x + r.w / 2 - w / 2, 0),
    VW - w,
  );
  const y = Math.min(Math.max(r.y + r.h / 2 - h / 2, 0), VH - h);
  return { x, y, w };
};
const save = (name, c) => {
  const file = join(ART, `shot-${name}.png`);
  if (c === "full")
    ui(`await p.screenshot({ path: ${JSON.stringify(file)} }); 1`); // viewport already at the output scale (menus close on a clipped capture)
  else {
    c = {
      x: Math.round(c.x),
      y: Math.round(c.y),
      w: Math.round(c.w / 16) * 16,
    };
    ui(
      `await p.screenshot({ path: ${JSON.stringify(file)}, clip: { x: ${c.x}, y: ${c.y}, width: ${c.w}, height: ${c.w / 1.6}, scale: ${OUT_W / c.w} } }); 1`,
    );
  }
  copyFileSync(file, join(OUT, `${name}.png`));
  spawnSync("sips", ["-z", "1500", "2400", join(OUT, `${name}.png`)], {
    stdio: "ignore",
  }); // pin the exact size
  console.log("saved", name);
};
/** Keep a clip below the settings page title bar (60 px). */
const below = (c) => ({ ...c, y: Math.max(c.y, 60) });
const settle = (ms = 800) => sleep(ms);
const pageJs = (js) => ui(`await p.evaluate(() => { ${js} }); 1`);
// A stand without a provider account fails the dispatcher's first turn: hide that noise (failed turn, retry queue, error toast,
// backdrop dims) and mask thread ids. The popup, when wanted, says "needs your answer" like a real blocked-thread reminder.
const tidy = (popup = false) =>
  pageJs(`
  window.__tidyPopup = ${popup};
  const run = () => {
    const KEEP = ['Ownership changed', 'These threads are now children'];
    const hideBlock = (phrase) => {
      const leaves = [...document.querySelectorAll('div, span, p, button')].filter((e) => e.children.length === 0 && e.textContent.trim().startsWith(phrase));
      for (const leaf of leaves) {
        let a = leaf;
        while (a.parentElement && a.parentElement !== document.body && getComputedStyle(a).position !== 'fixed') {
          const pe = a.parentElement;
          if (pe.getBoundingClientRect().height > 260 || KEEP.some((k) => pe.textContent.includes(k)) || pe.querySelector('textarea, [contenteditable]')) break;
          a = pe;
        }
        a.style.display = 'none';
      }
    };
    ['Provisioning thread interrupted', 'Stopped manually', 'Model metadata', 'Worked for', 'Provider connection failed', 'unexpected status 401',
     'Dispatcher error', 'Retry failed turn', 'Provider unavailable'].forEach(hideBlock);
    if (!window.__tidyPopup) { hideBlock('Ship push notification copy needs'); hideBlock('Still waiting for you'); hideBlock('1 thread needs'); }
    for (const e of document.querySelectorAll('span, div')) {
      const t = e.textContent.trim();
      if (e.children.length <= 1 && /^(Working|Retrying|Queued|Failed)$/.test(t)) e.style.visibility = 'hidden';
      if (e.children.length === 0 && t === 'Queue') { let a = e; for (let i = 0; i < 3 && a.parentElement && !a.parentElement.querySelector('textarea, [contenteditable]'); i++) a = a.parentElement; a.style.display = 'none'; }
    }
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (/thr_[a-z0-9]{6,}/.test(n.nodeValue)) n.nodeValue = n.nodeValue.replace(/thr_[a-z0-9]{6,}/g, 'thr_example');
      if (window.__tidyPopup && n.nodeValue.includes('needs an error check')) n.nodeValue = n.nodeValue.replace('needs an error check', 'needs your answer');
      if (n.nodeValue.includes('Retry by sending a follow-up message')) n.nodeValue = n.nodeValue.replace('Retry by sending a follow-up message', 'Ask anything.');
    }
  };
  window.__tidyRun = run;
  if (!document.getElementById('__tidy-style')) { const st = document.createElement('style'); st.id = '__tidy-style'; st.textContent = '[class*="bg-black/"] { background: transparent !important; } p[data-placeholder^="Retry by sending"], p[data-placeholder^="Retry by sending"]::before { visibility: hidden !important; color: transparent !important; }'; document.head.append(st); }
  if (!window.__tidyObs) { let q = 0; window.__tidyObs = new MutationObserver(() => { if (q) return; q = requestAnimationFrame(() => { q = 0; window.__tidyRun(); }); }); window.__tidyObs.observe(document.body, { childList: true, subtree: true, characterData: true }); }
  run();
`);
const toggle = (label, want = true) =>
  ui(
    `return await p.evaluate(() => { const s = [...document.querySelectorAll('[role=switch]')].find((e) => (e.getAttribute('aria-label') || '').includes(${JSON.stringify(label)})); if (!s) return 'missing'; if ((s.getAttribute('aria-checked') === 'true') !== ${want}) s.click(); return 'ok'; })`,
  );
const scrollToHeading = (text, offset = 0) =>
  ui(
    `await p.evaluate(() => { const h = [...document.querySelectorAll('h1,h2,h3')].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); h?.scrollIntoView({ block: 'start' }); ${offset ? `document.scrollingElement?.scrollBy(0, ${-offset}); h?.parentElement && 0;` : ""} }); await new Promise((r) => setTimeout(r, 600)); 1`,
  );
const clickText = (text, exact = true) =>
  ui(
    `const b = await p.evaluate(() => { const e = [...document.querySelectorAll('button,[role=button],[role=menuitem],[role=option],div,span')].filter((x) => x.children.length < 4 && (${exact} ? x.textContent.trim() === ${JSON.stringify(text)} : x.textContent.trim().includes(${JSON.stringify(text)}))).sort((a, b) => a.textContent.length - b.textContent.length)[0]; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }); if (!b) throw new Error('not found: ' + ${JSON.stringify(text)}); await p.mouse.click(b.x, b.y); 1`,
  );
const palette = (q) =>
  ui(
    `await p.keyboard.press('Escape'); await p.keyboard.down('Meta'); await p.keyboard.down('Shift'); await p.keyboard.press('p'); await p.keyboard.up('Shift'); await p.keyboard.up('Meta'); await new Promise(r=>setTimeout(r,700)); await p.keyboard.type(${JSON.stringify(q)}); await new Promise(r=>setTimeout(r,900)); 1`,
  );

// Fake Telegram token straight into the stand's secret file: no request to Telegram is ever made.
const secrets = join(INSTANCE, "data/plugins/beesk/files/secrets.json");
mkdirSync(join(INSTANCE, "data/plugins/beesk/files"), { recursive: true });
writeFileSync(
  secrets,
  JSON.stringify({ telegramBotToken: "1234567890:DEMO-token-not-real" }),
  { mode: 0o600 },
);
chmodSync(secrets, 0o600);

const card = (heading) =>
  `() => { const h = [...document.querySelectorAll('h1,h2,h3')].find((x) => x.textContent.trim() === ${JSON.stringify(heading)}); return [h.closest('section')]; }`;
// Shorten a settings card for the shot: hide the rows whose label starts with one of the given texts (outermost row only).
const hideRows = (labels) =>
  pageJs(
    `for (const label of ${JSON.stringify(labels)}) { const rows = [...document.querySelectorAll('section div')].filter((d) => { const r = d.getBoundingClientRect(); return d.textContent.trim().startsWith(label) && r.width > 690 && r.height > 30 && r.height < 140; }); const row = rows.sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height)[0]; if (row) row.style.display = 'none'; }`,
  );

B.open();
try {
  // Switches first, so every later page shows them.
  view(1104);
  goto("/settings/plugins/beesk");
  await settle(1500);
  toggle("Remind me");
  toggle("Send reminders to Telegram");
  toggle("Enable voice");
  await settle(1000);

  // 01 sidebar: the thread list with the dispatcher, its task groups and the pinned/active sections
  view(800);
  goto("/");
  await settle(1500);
  tidy();
  await settle(400);
  save("01-sidebar", { x: 0, y: 0, w: VW });

  // 02 command palette over a clean new-thread screen (backdrop dim removed by tidy), cropped to the palette
  view(1104);
  goto("/");
  await settle(2000);
  palette("beesk");
  await settle(1200);
  tidy();
  // clean backdrop: hide the page behind the palette so nothing shows through it
  pageJs(
    `const d = document.querySelector('[role=dialog]'); let t = d; while (t.parentElement && t.parentElement !== document.body) t = t.parentElement; for (const c of document.body.children) if (c !== t) c.style.visibility = 'hidden';`,
  );
  await settle(500);
  const pal = await rectJs(`() => [document.querySelector('[role=dialog]')]`);
  save(
    "02-dispatcher-palette",
    fit(pal ?? { x: 200, y: 100, w: 700, h: 400 }, 20),
  );
  B.closePalette();
  await settle(400);

  // 03 tasks: coloured dots in the sidebar and the task strip under the header
  view(960);
  goto(dispatcherPath);
  await settle(2000);
  tidy();
  await settle(500);
  save("03-tasks", { x: 0, y: 0, w: VW });

  // 04 thread row actions: context menu with the Snooze submenu open
  view(896, 2400 / 896);
  goto("/");
  await settle(1500);
  tidy();
  ui(
    `const b = await p.evaluate(() => { const e = [...document.querySelectorAll('*')].find((x) => x.children.length === 0 && x.textContent.trim() === 'Plan holiday release checklist'); const r = e.getBoundingClientRect(); return { x: r.x + 60, y: r.y + r.height / 2 }; }); await p.mouse.click(b.x, b.y, { button: 'right' }); await new Promise(r=>setTimeout(r,700)); 1`,
  );
  ui(
    `const b = await p.evaluate(() => { const e = [...document.querySelectorAll('[role=menuitem]')].find((x) => x.textContent.trim() === 'Snooze'); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }); await p.mouse.move(b.x, b.y); await new Promise(r=>setTimeout(r,900)); 1`,
  );
  save("04-thread-actions", "full");
  ui(`await p.keyboard.press('Escape'); 1`);
  await settle(300);

  // 05 voice: the Voice card (switched on, key not verified)
  view(1104);
  goto("/settings/plugins/beesk");
  await settle(1800);
  scrollToHeading("Voice");
  tidy();
  hideRows(["Spoken lead prefix", "Maximum call length", "Hang up when idle"]);
  await settle(500);
  save("05-voice", below(fit(await rectJs(card("Voice")), 16, 0, true)));

  // 07 Telegram card (token stored, not verified)
  scrollToHeading("Notifications");
  tidy();
  hideRows(["Reminder delay", "Also send desktop", "Test message", "Quiet hours"]);
  await settle(500);
  save("07-telegram", below(fit(await rectJs(card("Notifications")), 16, 0, true)));

  // 08 settings overview
  scrollToHeading("Thread behavior");
  tidy();
  await settle(500);
  // Snooze and Automatic settle only: the Automatic archive section (with its red data-loss warning) is hidden on purpose
  pageJs(
    `const l = [...document.querySelectorAll('*')].filter((x) => x.textContent.trim() === 'Automatic archive').pop(); let a = l; while (a.parentElement && !a.parentElement.textContent.includes('Automatic settle')) a = a.parentElement; a.style.display = 'none';`,
  );
  await settle(400);
  const head = await rectJs(
    `() => [[...document.querySelectorAll('h1,h2,h3')].find((x) => x.textContent.trim() === 'Thread behavior')]`,
  );
  const cardEnd = await rectJs(
    `() => [[...document.querySelectorAll('*')].filter((x) => x.textContent.trim().startsWith('Settle finished pull requests')).pop()]`,
  );
  save(
    "08-settings",
    fit(
      { x: head.x, y: head.y, w: 800, h: cardEnd.y + cardEnd.h + 40 - head.y },
      16,
      0,
      true,
    ),
  );

  // 06 notifications: the in-app popup. A thread that fails without a provider account raises one; it is shown as the real
  // "needs your answer" reminder. Last, because the thread it needs is archived right after.
  view(960, 2400 / 960);
  goto("/");
  await settle(1500);
  // collapse the dispatcher's child list so the sidebar row of the popup's thread is in frame
  pageJs(
    `const b = [...document.querySelectorAll('button,[role=button]')].find((x) => x.textContent.trim() === '4'); b?.click();`,
  );
  await settle(500);
  const spawned = JSON.parse(
    (
      await bbCli(
        [
          "thread",
          "spawn",
          "--project",
          demo.projects["Mobile app"].id,
          "--title",
          "Ship push notification copy",
          "--prompt",
          "Say hello",
          "--provider",
          "codex",
          "--model",
          "gpt-5",
          "--environment",
          demo.projects["Mobile app"].repo,
          "--json",
        ],
        { allowFailure: true },
      )
    ).stdout || "{}",
  );
  if (
    !(await B.until(
      "document.body.innerText.includes('needs an error check')",
      60,
    ))
  )
    console.warn("popup did not appear");
  tidy(true);
  // wait for the enter animation: the popup and all its ancestors fully opaque
  await B.until(
    `(() => { const e = [...document.querySelectorAll('*')].find((x) => x.children.length === 0 && x.textContent.includes('needs your answer')); if (!e) return false; let o = 1; for (let a = e; a; a = a.parentElement) o *= Number(getComputedStyle(a).opacity); return o > 0.99; })()`,
    20,
  );
  await settle(300);
  await settle(200);
  save("06-notifications-popup", "full"); // a clipped capture re-mounts the toast mid-animation
  const sid = spawned.id ?? spawned.thread?.id;
  if (sid)
    await bbCli(["thread", "archive", sid, "--json"], { allowFailure: true });
} finally {
  B.close();
}
