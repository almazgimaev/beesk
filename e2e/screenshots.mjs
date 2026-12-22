#!/usr/bin/env node
// README media (docs/media/*.png, 2400x1500) from the isolated stand: the real Beesk UI with a staged conversation.
// The staged chat, call bar and highlight frames are injected into the page for the shot (nothing is stored in the app).
//   1. start the stand, build and install Beesk (see e2e/README.md), 2. node demo-seed.mjs, 3. node screenshots.mjs [--machine id]
// Never calls Telegram or OpenAI.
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
const OUT = join(REPO, "docs/media");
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
const ONLY = (process.env.ONLY ?? "").split(",").filter(Boolean);
const want = (n) => !ONLY.length || ONLY.includes(n);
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

// ---- staging -------------------------------------------------------------------------------------------------
const ACCENT = "#e5a000";
const PAD = 8;
const T = (id, name, body) =>
  `<section class="beesk-task-block not-prose" data-beesk-task-color="${id}" style="margin:20px 0"><div class="beesk-task-block-name">${name}</div><p style="margin:0;font-size:14px;line-height:1.55">${body}</p></section>`;
const dot = (id) =>
  `<span class="beesk-task-dot beesk-task-dot-inline" data-beesk-task-color="${id}" style="margin-right:7px"></span>`;
const CHAT_USER = `  <div style="align-self:flex-end;max-width:84%;background:var(--accent);border-radius:16px;padding:9px 14px">Three things today: fix the flaky checkout test, review the onboarding copy, and move the billing cron to a queue.</div>
`;
const CHAT_BLOCKS = `  <div>
    <div>Three briefs, three threads:</div>
    ${T("c1", "Fix flaky checkout test", "Reproduce the failure on CI, find the race in the payment step, open a PR with a fix and a regression test.")}
    ${T("c5", "Review onboarding copy", "Read the three welcome screens, tighten the wording and list every edit for approval.")}
    ${T("c3", "Migrate billing cron to queue", "Move the nightly job onto the queue and keep the old cron as a fallback until it passes.")}
  </div>
`;
const CHAT_REPORT = `  <div>
    <div style="margin-bottom:4px">Report from your tasks:</div>
    <div>${dot("c1")}Checkout test is fixed, PR #214 is open.</div>
    <div>${dot("c5")}Onboarding copy reviewed, 6 edits suggested.</div>
    <div>${dot("c3")}Billing cron runs on the queue, tests are green.</div>
  </div>
`;
const chatBox = (inner, extra = "") =>
  `<div id="__chat" style="display:flex;flex-direction:column;gap:14px;padding:6px 0 4px;font-size:14px;line-height:1.6;color:var(--foreground);${extra}">${inner}</div>`;
const CHAT = chatBox(CHAT_USER + CHAT_BLOCKS + CHAT_REPORT);
const CHAT_BOTTOM = chatBox(CHAT_USER + CHAT_REPORT, "margin-top:auto");
const CHAT_REMIND = chatBox(
  `  <div>
    <div style="margin-bottom:6px">Still open:</div>
    <div style="margin-bottom:3px">${dot("c1")}Fix flaky checkout test, waiting for CI.</div>
    <div style="margin-bottom:8px">${dot("c5")}Review onboarding copy, needs your OK.</div>
    <div>Want me to nudge them?</div>
  </div>
`,
  "margin-top:110px;font-size:18px;line-height:1.7",
);
const CALL = `
<div id="__call" style="margin:0 0 10px;display:flex;gap:12px;align-items:flex-start;padding:11px 14px;border:1px solid var(--border);border-radius:14px;background:var(--background)">
  <span class="beesk-voice live" style="margin-top:1px">
    <button type="button" aria-label="Mute microphone"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3.5" width="6" height="10" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"/><path d="M12 18v2.5"/></svg></button>
    <span class="beesk-voice-wave dispatcher"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5v-1M9.5 15.5v-7M14 19v-14M18.5 14v-4"/></svg></span>
    <button type="button" aria-label="End call"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/></svg></button>
  </span>
  <div style="flex:1;min-width:0;font-size:13px;line-height:1.55">
    <div style="color:var(--muted-foreground)"><b style="color:var(--foreground);font-weight:600;margin-right:6px">You</b>Fix the checkout test, review the onboarding copy and move the billing cron to a queue.</div>
    <div><b style="font-weight:600;margin-right:6px">Beesk</b>Done: three tasks started, and they have reported back. Checkout is fixed, the PR is open. Copy is reviewed. The cron runs on the queue.</div>
  </div>
  <div style="font-size:12px;color:var(--muted-foreground);white-space:nowrap;padding-top:2px"><span class="beesk-task-dot" style="background:var(--success,#6faf76);margin-right:6px"></span>Speaking · 12:41 / 60:00</div>
</div>`;

/** Replace the chat of the open thread with the staged one and put the call bar above the composer. */
const stage = ({ chat = true, call = false, bottom = false, html = "" } = {}) =>
  pageJs(`
  const col = [...document.querySelectorAll('div')].find((d) => d.className.includes('max-w-[760px]') && d.className.includes('pt-4'));
  const msgs = col.firstElementChild;
  msgs.style.display = 'none';
  if (${chat}) { const h = document.createElement('div'); h.innerHTML = ${JSON.stringify(html || (bottom ? CHAT_BOTTOM : CHAT))}; col.insertBefore(h.firstElementChild, msgs); }
  const form = document.querySelector('form');
  const wrap = form.closest('div.space-y-2');
  if (${call}) { const h = document.createElement('div'); h.innerHTML = ${JSON.stringify(CALL)}; wrap.insertBefore(h.firstElementChild, wrap.firstElementChild); }
  // the row under the composer (project, checkout, branch, approvals) adds nothing to the shot
  const leaf = [...wrap.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent.trim() === 'Project checkout');
  let row = leaf; while (row && row.parentElement !== wrap && row.parentElement) row = row.parentElement;
  if (row && row !== form.parentElement) row.style.display = 'none';
`);

/** Draw highlight frames (an overlay layer, not part of the app) around the union of each finder's elements. */
const frames = (finders) =>
  console.log(
    "frames:",
    ui(`return await p.evaluate(() => {
  document.getElementById('__frames')?.remove();
  const layer = document.createElement('div');
  layer.id = '__frames';
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483000';
  const fails = [];
  [${finders.join(",")}].forEach((find, i) => {
    let els = [];
    try { els = find().filter(Boolean); } catch (e) { fails.push(i + ': ' + e.message); }
    if (!els.length) { fails.push(i + ': empty'); return; }
    const rs = els.map((e) => e.getBoundingClientRect());
    const x = Math.min(...rs.map((r) => r.left)), y = Math.min(...rs.map((r) => r.top));
    const x2 = Math.max(...rs.map((r) => r.right)), y2 = Math.max(...rs.map((r) => r.bottom));
    const d = document.createElement('div');
    d.style.cssText = 'position:absolute;box-sizing:border-box;border:2.5px solid ${ACCENT};border-radius:12px;left:' + (x - ${PAD}) + 'px;top:' + (y - ${PAD}) + 'px;width:' + (x2 - x + ${PAD * 2}) + 'px;height:' + (y2 - y + ${PAD * 2}) + 'px';
    layer.append(d);
  });
  document.body.append(layer);
  return fails.join('; ') || 'ok';
})`),
  );
const F = {
  // Beesk row + its children in the sidebar
  family: `() => {
    const leaf = (t) => [...document.querySelectorAll('*')].find((e) => e.tagName === 'SPAN' && e.children.length === 0 && e.getBoundingClientRect().x < 320 && e.textContent.trim() === t);
    const top = leaf('Beesk').getBoundingClientRect();
    const labels = [...document.querySelectorAll('*')].filter((e) => e.tagName === 'SPAN' && e.children.length === 0 && e.getBoundingClientRect().x < 320 && e.getBoundingClientRect().width > 0 && e.textContent.trim() === 'Acme web' && e.getBoundingClientRect().y < top.y);
    const proj = labels.sort((a, b) => b.getBoundingClientRect().y - a.getBoundingClientRect().y)[0];
    const last = leaf('Fix flaky checkout test').getBoundingClientRect();
    const y0 = proj.getBoundingClientRect().top, y1 = last.bottom;
    return [...document.querySelectorAll('*')].filter((e) => { const r = e.getBoundingClientRect(); return (e.children.length === 0 || e.tagName === 'svg') && r.width > 0 && r.x >= 56 && r.right < 320 && r.top >= y0 - 1 && r.bottom <= y1 + 1; });
  }`,
  header: `() => { const l = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent.trim() === 'Beesk' && e.getBoundingClientRect().top < 70 && e.getBoundingClientRect().x > 320); return [l.closest('button,[role=button]') ?? l.parentElement]; }`,
  block: (i) => `() => [document.querySelectorAll('.beesk-task-block')[${i}]]`,
  strip: `() => [...document.querySelectorAll('.beesk-tasks-strip *')].filter((e) => (e.children.length === 0 || e.tagName === 'svg') && e.getBoundingClientRect().width > 0)`,
  call: `() => [document.getElementById('__call')]`,
  shelves: `() => { const tn = (x) => { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); for (let n = w.nextNode(); n; n = w.nextNode()) if (n.nodeValue.trim().startsWith(x) && n.parentElement.getBoundingClientRect().x < 320 && n.parentElement.getBoundingClientRect().width > 0) return n.parentElement; }; const r0 = tn('Snoozed').getBoundingClientRect(); const r1 = tn('Update dependen').getBoundingClientRect(); return [...document.querySelectorAll('*')].filter((e) => { const r = e.getBoundingClientRect(); return (e.children.length === 0 || e.tagName === 'svg') && r.width > 0 && r.x >= 56 && r.right < 320 && r.top >= r0.top - 2 && r.bottom <= r1.bottom + 2; }); }`,
  goto: `() => { const rows = [...document.querySelectorAll('[role=dialog] *')].filter((e) => { const r = e.getBoundingClientRect(); return e.textContent.trim().startsWith('Go to') && r.height > 28 && r.height < 70 && r.width > 300; }); return [rows[0]]; }`,
};

B.open();
try {
  const thread = `/projects/${demo.projects["Acme web"].id}/threads/${demo.threads.Beesk}`;
  const openThread = async (w) => {
    view(w, OUT_W / w);
    goto(thread);
    await settle(2500);
    tidy();
    await settle(400);
  };

  // hero: the whole story in one frame
  if (want("hero")) {
    await openThread(1184);
    stage({ chat: true, call: true });
    await settle(600);
    pageJs(
      `const p = [...document.querySelectorAll('*')].find((e) => e.children.length === 0 && e.textContent.trim() === 'Personal'); let a = p; while (a && a.parentElement && !(a.getBoundingClientRect().height > 20 && a.getBoundingClientRect().x < 320 && a.getBoundingClientRect().height < 60)) a = a.parentElement; if (a) a.style.display = 'none';`,
    );
    await settle(300);
    frames([F.family, F.header, F.block(0), F.block(1), F.block(2)]);
    await settle(300);
    save("hero", "full");
  }

  // dispatcher: the header button and the palette command with its hotkey
  if (want("dispatcher")) {
    await openThread(1184);
    stage({ chat: true, html: CHAT_REMIND });
    pageJs(
      `const f = document.querySelector('form').closest('.sticky'); if (f) f.style.visibility = 'hidden';`,
    );
    pageJs(
      `const o = document.createElement('div'); o.style.cssText = 'position:fixed;left:0;top:0;bottom:0;width:320px;background:var(--background);z-index:30'; document.body.append(o);`,
    );
    palette("go to bee");
    await settle(1000);
    tidy();
    await settle(300);
    frames([F.header, F.goto]);
    await settle(300);
    save("dispatcher", { x: 250, y: 0, w: 720 });
    B.closePalette();
  }

  // task colours: the filled strip and the coloured briefs
  if (want("colours")) {
    await openThread(1184);
    stage({ chat: true });
    await settle(600);
    frames([F.strip, F.block(0), F.block(1), F.block(2)]);
    await settle(300);
    save("colours", { x: 320, y: 0, w: 864 });
  }

  // voice: the call bar over the composer
  if (want("voice")) {
    await openThread(1184);
    stage({ chat: true, call: true, bottom: true });
    await settle(600);
    frames([F.call]);
    await settle(300);
    save("voice", { x: 352, y: 240, w: 800 });
  }

  // shelves: the sidebar with its shelves expanded, framed
  if (want("shelves")) {
    view(864, OUT_W / 864);
    goto("/");
    await settle(2000);
    tidy();
    pageJs(
      `const b = [...document.querySelectorAll('button,[role=button]')].find((x) => x.textContent.trim() === '4'); b?.click();`,
    );
    await settle(600);
    for (const label of ["Active", "Snoozed", "Parked", "Settled"]) {
      try {
        await clickText(label, false);
      } catch (e) {
        console.log("click failed", label, e.message);
      }
      await settle(500);
    }
    await settle(800);
    ui(`await p.mouse.move(700, 300); 1`);
    await settle(500);
    frames([F.shelves]);
    await settle(300);
    save("shelves", { x: 0, y: 90, w: 704 });
  }
} finally {
  B.close();
}
