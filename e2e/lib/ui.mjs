// Headless-browser helpers shared by the visual E2E scripts (bb browser-automation, DPR 2, PNG screenshots).
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export function createUi({ getUrl, machine, artDir, prefix }) {
  mkdirSync(artDir, { recursive: true });
  let session;
  const ba = (argv, timeoutMs = 90_000) => {
    const r = spawnSync("bb", ["browser-automation", ...argv, "--json"], { encoding: "utf8", timeout: timeoutMs });
    if (r.status !== 0) throw new Error(`browser-automation ${argv[0]} failed: ${r.stdout}${r.stderr}`);
    return JSON.parse(r.stdout);
  };
  /** Run JS with `p` (the page) in scope; return the final value (JSON-decoded when possible). */
  const ui = (js) => {
    const out = ba(["run", session, "--timeout", "60s", "--script", `const p = await browser.getPage('main'); ${js}`]);
    if (out.exitCode) throw new Error(`ui script failed: ${out.text}`);
    try { return JSON.parse(out.text); } catch { return out.text; }
  };
  const api = {
    sleep,
    ui,
    open() {
      session = ba(["open", "--backend", "local", "--headless", "--machine", machine]).id;
      ui(`await p.setViewport({width:1280,height:800,deviceScaleFactor:2}); await p.evaluateOnNewDocument(() => { window.__errs = []; const o = console.error; console.error = (...a) => { window.__errs.push(a.map(String).join(' ').slice(0,300)); o.apply(console, a); }; addEventListener('error', e => window.__errs.push('error ' + e.message)); addEventListener('unhandledrejection', e => window.__errs.push('rejection ' + String(e.reason))); }); 1`);
      return session;
    },
    close() { try { if (session) ba(["close", session]); } catch { /* ignore */ } },
    shot(name) {
      const file = `${prefix}-${name}.png`;
      ui(`await p.screenshot({path:${JSON.stringify(join(artDir, file))}}); 1`);
      return file;
    },
    goto: (path) => ui(`await p.goto(${JSON.stringify(`${getUrl()}${path}`)}); await new Promise(r=>setTimeout(r,3500)); p.url()`),
    errors: () => ui("await p.evaluate(() => window.__errs ?? null)"),
    /** Poll a page-side predicate (expression string) up to tries*0.5 s. */
    async until(expr, tries = 16) {
      for (let i = 0; i < tries; i++) {
        if (ui(`await p.evaluate(() => (${expr}))`) === true) return true;
        await sleep(500);
      }
      return false;
    },
    evalPage: (expr) => ui(`await p.evaluate(() => (${expr}))`),
    clickAt: (js) => ui(`const b = await p.evaluate(() => { const e = ${js}; if(!e) return null; const r = e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; }); if(!b) throw new Error('target not found'); await p.mouse.click(b.x,b.y); 1`),
    palette: (query) =>
      ui(`await p.keyboard.press('Escape'); await p.keyboard.down('Meta'); await p.keyboard.down('Shift'); await p.keyboard.press('p'); await p.keyboard.up('Shift'); await p.keyboard.up('Meta'); await new Promise(r=>setTimeout(r,600)); await p.keyboard.type(${JSON.stringify(query)}); await new Promise(r=>setTimeout(r,800)); await p.evaluate(() => [...document.querySelectorAll('[cmdk-item],[role=option]')].map(e => e.textContent.trim()))`),
    closePalette: () => ui("await p.keyboard.press('Escape'); 1"),
    /** Colour scheme through the real prefers-color-scheme media query; returns whether bb switched to .dark. */
    async scheme(mode) {
      ui(`await p.emulateMediaFeatures([{name:'prefers-color-scheme', value:${JSON.stringify(mode)}}]); await new Promise(r=>setTimeout(r,900)); 1`);
      return (await api.evalPage("document.documentElement.classList.contains('dark')")) === (mode === "dark");
    },
  };
  return api;
}
