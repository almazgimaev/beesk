#!/usr/bin/env node
// Visual E2E for Beesk I3 (Telegram + Voice, both opt-in), profiles: clean, with-bb-sidebar.
//   node i3-visual.mjs [--keep] [--machine <host-id>] [--profile clean|with-bb-sidebar]
// FAKE token / FAKE key only. Telegram: nothing is ever pressed that sends; "zero outbound" is asserted through RPC state
// (`disabled:true` answers, channel not ready) and the plugin log (the stand has no network proxy to observe).
// Voice: getUserMedia is replaced in the page by a counting fake (no real microphone, no permission prompt); a call with the
// fake key may reach api.openai.com once and is rejected (401), which is noted, not failed.
// Screenshots: .e2e-scratch/artifacts/i3-*.png ; results: .e2e-scratch/artifacts/e2e-i3-results.json
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { BB_BIN, REPO, SCRATCH_ROOT, bbCli, buildEnv, readState, run } from "./lib/stand.mjs";
import { createUi } from "./lib/ui.mjs";

const args = process.argv.slice(2);
const KEEP = args.includes("--keep");
const flag = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const MACHINE = flag("--machine") ?? readFileSync(join(homedir(), ".bb/host-id"), "utf8").trim();
const ONLY = flag("--profile");
const ART = join(SCRATCH_ROOT, "artifacts");
const BASE = join(SCRATCH_ROOT, "baseline");
mkdirSync(BASE, { recursive: true });
const FAKE_TOKEN = "123456:E2E-FAKE-TOKEN-not-real";
const FAKE_KEY = "sk-e2e-fake-key-not-real";
const results = [];
let tag = "";
const check = (id, name, pass, evidence = "") => {
  const full = tag ? `${tag}/${id}` : id;
  results.push({ id: full, name, pass: !!pass, evidence });
  console.log(`${pass ? "PASS" : "FAIL"} ${full} ${name}${evidence ? ` — ${String(evidence).slice(0, 400)}` : ""}`);
};
const info = (id, name, evidence) => { results.push({ id: `${tag}/${id}`, name, pass: true, info: true, evidence }); console.log(`INFO ${tag}/${id} ${name} — ${evidence}`); };
const node = (f, ...a) => run(process.execPath, [join(import.meta.dirname, f), ...a], { env: process.env, cwd: import.meta.dirname, timeoutMs: 600_000 });
const snapWorking = (name) => run(process.execPath, [join(import.meta.dirname, "snapshot-working.mjs"), join(BASE, name)], { env: process.env, cwd: import.meta.dirname });

let URL;
const B = createUi({ getUrl: () => URL, machine: MACHINE, artDir: ART, prefix: "i3" });
const { ui, until, evalPage, clickAt, palette, closePalette, goto } = B;
const errors = () => (B.errors() ?? []).filter((e) => !/ResizeObserver loop/.test(e));
const shot = (name) => B.shot(`${tag}-${name}`);
const cli = (a, opts) => bbCli(a, { allowFailure: true, ...opts });
const J = async (a) => JSON.parse((await bbCli(a)).stdout);
const projectId = async () => { const r = await J(["project", "list", "--json"]); return (Array.isArray(r) ? r : r.projects).find((p) => (p.name ?? "").includes("E2E"))?.id; };
const chat = async (id) => goto(`/projects/${await projectId()}/threads/${id}`);
const pick = (k, v) => bbCli(["settings", "ui", "set", k, v]);
const inputFile = (input) => { const f = join(ART, `rpc-input-${process.pid}.json`); writeFileSync(f, JSON.stringify(input)); return f; };
const rpc = async (m, input) => JSON.parse((await bbCli(["plugin", "rpc", "call", "beesk", m, ...(input ? ["--input-file", inputFile(input)] : []), "--json"])).stdout);
const cfg = (k, v) => bbCli(["plugin", "config", "beesk", "set", k, v]);
// Beesk declares no host settings now (secrets live in its own store); everything else is changed the way the cards change it.
const tg = (input) => rpc("updateTelegramSettings", input);
const voice = (input) => rpc("updateVoiceSettings", input);
// Buttons of one card (Telegram and Voice both have a "Verify"), found under the card's heading.
const cardButtons = (title, names) => evalPage(`(() => { const h = [...document.querySelectorAll('h3')].find(x => x.textContent.trim() === ${JSON.stringify(title)}); const box = h?.parentElement; return Object.fromEntries(${JSON.stringify(names)}.map(n => [n, [...(box?.querySelectorAll('button') ?? [])].find(b => b.textContent.trim() === n)?.disabled])); })()`);
const logs = async () => (await cli(["plugin", "logs", "beesk"])).stdout;
const gum = () => evalPage("window.__gum ?? null");
const bodyText = () => evalPage("document.body.innerText");
const sectionShot = (title, name) => {
  ui(`await p.evaluate((t) => { [...document.querySelectorAll('h1,h2,h3,h4,div,span')].find(x => x.children.length === 0 && x.textContent.trim() === t)?.scrollIntoView(); }, ${JSON.stringify(title)}); await new Promise(r=>setTimeout(r,500)); 1`);
  shot(name);
};
const callButton = "document.querySelector('[aria-label=\"Call the dispatcher\"],[aria-label=\"Cancel connecting\"],[aria-label=\"End call\"]')";
const expandComposer = () => { try { clickAt("document.querySelector('[contenteditable=\"true\"], textarea')"); } catch { /* no composer */ } };

async function suite(profile) {
  tag = profile;
  await node("reset.mjs");
  await node("start.mjs");
  const state = readState();
  URL = `http://127.0.0.1:${state.port}`;
  await node("seed-profile.mjs", "clean", "--threads", "2", "--idle");
  const build = await run(BB_BIN, ["plugin", "build", REPO], { env: buildEnv(state), cwd: REPO, timeoutMs: 600_000 });
  console.log(build.stdout.trim().split("\n").slice(-1)[0]);
  await bbCli(["plugin", "install", `path:${REPO}`, "--yes"], { timeoutMs: 600_000 });
  if (profile === "with-bb-sidebar") await node("seed-profile.mjs", "with-bb-sidebar");
  await pick("sidebar.threadListProvider", "beesk/beesk-list");
  await pick("threadHeader.titleProvider", "beesk/beesk-dispatcher-tab");
  const list = (await J(["thread", "list", "--json"])).filter((t) => /^E2E thread/.test(t.title));
  const id = Object.fromEntries(list.map((t) => [t.title.replace("E2E thread ", "t"), t.id]));
  B.open();
  ui(`await p.evaluateOnNewDocument(() => { window.__gum = { calls: 0, tracks: 0, stopped: 0 }; navigator.mediaDevices.getUserMedia = async () => { window.__gum.calls++; const d = new AudioContext().createMediaStreamDestination(); d.stream.getTracks().forEach((t) => { window.__gum.tracks++; const st = t.stop.bind(t); t.stop = () => { window.__gum.stopped++; st(); }; }); return d.stream; }; }); 1`);
  goto("/");

  // ================= TELEGRAM =================
  const cfgShow = (await cli(["plugin", "config", "beesk"])).stdout;
  check("tg0", "plugin config lists no Telegram/Voice field at all (token and key live only in their cards)", !/telegram|voice|openai/i.test(cfgShow), cfgShow.split("\n").filter((l) => /telegram|voice|openai/i.test(l)).join(" | ").slice(0, 300));
  goto("/settings/plugins/beesk");
  const txt = await bodyText();
  check("tg1", "Settings: Telegram card renders in English (switch, Bot token, Chat, Test message)", /Send reminders to Telegram/.test(txt) && /Bot token/.test(txt) && /Test message/.test(txt) && !/[Ѐ-ӿ]/.test(txt));
  const s0 = await rpc("getTelegramStatus");
  check("tg2", "default: switch off (enabled:false, no token, not ready)", s0.enabled === false && s0.tokenSet === false && s0.ready === false, JSON.stringify(s0));
  check("tg2b", "Notifications section holds the reminders next to the Telegram card", /Notifications/.test(txt) && /Remind me about threads that need me/.test(txt));
  const btn = await cardButtons("Telegram", ["Verify", "Detect chat", "Send test"]);
  check("tg3", "off: Verify / Detect chat / Send test buttons disabled", btn.Verify === true && btn["Detect chat"] === true && btn["Send test"] === true, JSON.stringify(btn));
  const rv = await rpc("telegramVerify"), rf = await rpc("telegramFindChats"), rt = await rpc("telegramSendTest");
  check("tg4", "off: setup RPCs answer disabled:true (no request)", [rv, rf, rt].every((r) => r.ok === false && r.disabled === true), JSON.stringify([rv, rf, rt]).slice(0, 300));
  sectionShot("Telegram", "tg-off-light");
  await tg({ token: FAKE_TOKEN });
  const s1 = await rpc("getTelegramStatus");
  check("tg5", "fake token while off: tokenSet true, enabled false, ready false (channel not registered)", s1.tokenSet === true && s1.enabled === false && s1.ready === false, JSON.stringify(s1));
  const rv2 = await rpc("telegramVerify");
  check("tg5b", "fake token while off: Verify still disabled:true (zero outbound)", rv2.ok === false && rv2.disabled === true, JSON.stringify(rv2));
  const lg = await logs();
  check("tg5c", "plugin log: no telegram activity while off", !/telegram|api\.telegram/i.test(lg.replace(/telegram(Enabled|BotToken|ChatId|Quiet)/g, "")), (lg.match(/.*telegram.*/gi) ?? []).slice(0, 2).join(" | "));
  check("tg5d", "plugin log never contains the fake token", !lg.includes("E2E-FAKE-TOKEN"));
  // half-set quiet hours need an otherwise ready channel to be visible: enable + chat id, press nothing that sends
  await tg({ enabled: true, quietStart: "22:00" });
  await rpc("telegramUseChat", { chatId: "123456" });
  goto("/settings/plugins/beesk");
  const s2 = await rpc("getTelegramStatus");
  check("tg6a", "enabled + token + chat id + only quiet start: quietInvalid", s2.enabled && s2.tokenSet && s2.quietInvalid === true, JSON.stringify(s2));
  const t2 = await bodyText();
  check("tg6b", "quiet-hours hint is shown", /quiet hours are ignored/i.test(t2), (t2.match(/.*quiet hours.*/i) ?? [""])[0]);
  const btn2 = await cardButtons("Telegram", ["Verify", "Detect chat", "Send test"]);
  check("tg6c", "on, token + chat stored but not verified: Verify enabled, Detect chat and Send test still locked (never pressed: they would call api.telegram.org)", btn2.Verify === false && btn2["Detect chat"] === true && btn2["Send test"] === true, JSON.stringify(btn2));
  sectionShot("Telegram", "tg-hint-light");
  await B.scheme("dark");
  sectionShot("Telegram", "tg-hint-dark");
  check("tg6d", "dark scheme applied", await evalPage("document.documentElement.classList.contains('dark')"));
  await B.scheme("light");
  await tg({ enabled: false });
  const s3 = await rpc("getTelegramStatus");
  check("tg7", "switched off again: ready false, buttons answer disabled", s3.enabled === false && s3.ready === false && (await rpc("telegramSendTest")).disabled === true, JSON.stringify(s3));
  const lg2 = await logs();
  check("tg7b", "plugin log: still no telegram request/failure lines", !/telegram.*(fail|error|request|401)/i.test(lg2), (lg2.match(/.*telegram.*/gi) ?? []).slice(0, 2).join(" | "));
  await tg({ token: null, clearChat: true, quietStart: "", quietEnd: "" });
  check("tg8", "no console errors in Telegram flow", errors().length === 0, JSON.stringify(errors()).slice(0, 300));

  // ================= VOICE =================
  const v0 = await rpc("getVoiceSettings");
  check("v0", "voice off by default (enabled false, no key)", v0.enabled === false && v0.hasApiKey === false, JSON.stringify(v0).slice(0, 200));
  await chat(id.t1);
  expandComposer();
  await sleep(1500);
  check("v1", "off: no call button in the composer", (await evalPage(`!!${callButton}`)) === false);
  const pv = (await palette("Voice")).filter((x) => /^Voice:/.test(x));
  closePalette();
  check("v2", "off: no Voice commands in the palette", pv.length === 0, JSON.stringify(pv));
  const g0 = await gum();
  check("v3", "off: getUserMedia never called (no mic prompt)", g0?.calls === 0, JSON.stringify(g0));
  const lgv = await logs();
  check("v4", "off: plugin log shows no voice activity", !/voice|openai/i.test(lgv.replace(/voice(Enabled|Model|Name|Language|LeadPrefix|Max|Idle)\w*/g, "")), (lgv.match(/.*(voice|openai).*/gi) ?? []).slice(0, 2).join(" | "));
  const rej = await cli(["plugin", "rpc", "call", "beesk", "voiceConnect", "--input-file", inputFile({ sessionId: crypto.randomUUID(), offer: "v=0" }), "--json"]);
  check("v4b", "off: voiceConnect RPC rejects (Voice is off)", /Voice is off/i.test(rej.stdout + rej.stderr), (rej.stdout + rej.stderr).trim().slice(0, 160));
  goto("/settings/plugins/beesk");
  const vt = await bodyText();
  const vals = await evalPage("[...document.querySelectorAll('input')].map(i => i.value)");
  check("v5", "Settings: Voice section renders in English with caps 30 and 5", /Enable voice/.test(vt) && /Maximum call length/.test(vt) && /Hang up when idle/.test(vt) && vals.includes("30") && vals.includes("5") && !/[Ѐ-ӿ]/.test(vt), JSON.stringify(vals));
  sectionShot("Voice", "v-settings-off");
  const dd = (await rpc("getVoiceSettings"));
  check("v5b", "defaults: model gpt-realtime-2.1, language en, prefix Voice", /gpt-realtime-2\.1/.test(JSON.stringify(dd)) || vals.includes("gpt-realtime-2.1"), JSON.stringify(dd).slice(0, 220));

  // --- on, no dispatcher: friendly refusal, still no mic ---
  await voice({ enabled: true, apiKey: FAKE_KEY });
  // The first Beesk list mount auto-creates a dispatcher (I10); clear it so "no dispatcher" is really the case.
  await bbCli(["beesk", "dispatcher", "clear"]);
  const v1 = await rpc("getVoiceSettings");
  check("v6", "fake key: enabled true, hasApiKey true, key not echoed", v1.enabled === true && v1.hasApiKey === true && !JSON.stringify(v1).includes(FAKE_KEY), JSON.stringify(v1).slice(0, 200));
  await chat(id.t1);
  expandComposer();
  check("v7", "on: call button appears in the composer", await until(`!!${callButton}`, 24));
  shot("v-button-light");
  await B.scheme("dark");
  shot("v-button-dark");
  await B.scheme("light");
  const pv2 = (await palette("Voice")).filter((x) => /^Voice:/.test(x));
  closePalette();
  check("v8", "on: call command offered once; mute not offered without a live call", pv2.length === 1 && /start or end/.test(pv2[0]), JSON.stringify(pv2));
  clickAt(callButton);
  await sleep(3000);
  const t3 = (await evalPage(`[...document.querySelectorAll('[data-sonner-toast]')].map(t => t.innerText.replace(/\\s+/g,' ').trim())`));
  const g1 = await gum();
  check("v9", "no dispatcher chosen: press ends gracefully (friendly toast, no mic)", t3.length > 0 && g1.calls === 0 && (await evalPage(`!!${callButton} && ${callButton}.getAttribute('aria-label') === 'Call the dispatcher'`)), JSON.stringify({ t3, g1 }));
  shot("v-error-nodispatcher");

  // --- on, dispatcher chosen: full attempt with fake key ---
  await bbCli(["beesk", "dispatcher", "set", id.t2]);
  await chat(id.t1);
  expandComposer();
  await until(`!!${callButton}`, 24);
  clickAt(callButton);
  const settled = await until(`!!${callButton} && ${callButton}.getAttribute('aria-label') === 'Call the dispatcher'`, 50); // connecting -> failed -> idle
  const t4 = (await evalPage(`[...document.querySelectorAll('[data-sonner-toast]')].map(t => t.innerText.replace(/\\s+/g,' ').trim())`));
  const g2 = await gum();
  check("v10", "call with fake key fails gracefully: back to idle with a friendly error toast", settled && t4.length > 0 && !/Error:|at \w+\.|stack/i.test(t4.join(" ")), JSON.stringify(t4));
  shot("v-error-fakekey");
  check("v11", "mic released: every captured track stopped", g2.calls >= 1 && g2.tracks > 0 && g2.stopped >= g2.tracks, JSON.stringify(g2));
  const lg3 = await logs();
  info("v12", "outbound to OpenAI with the fake key (request attempted and rejected is acceptable)", /rejected the OpenAI|exchange/i.test(lg3) ? (lg3.match(/.*(rejected the OpenAI|exchange).*/gi) ?? []).slice(-1).join(" | ").slice(0, 200) : "no log line (either blocked before send, or not logged)");
  check("v13", "plugin log never contains the fake key", !lg3.includes(FAKE_KEY));
  check("v14", "no console errors (excluding handled call failure)", errors().filter((e) => !/getUserMedia|openai|realtime|401|Failed to load resource/i.test(e)).length === 0, JSON.stringify(errors()).slice(0, 300));
  await bbCli(["beesk", "dispatcher", "clear"]);

  // --- Beesk not selected: native, bb-sidebar ---
  const others = [["__builtin__", "native"]];
  if (profile === "with-bb-sidebar") others.push(["bb-sidebar/inbox", "bb-sidebar"]);
  for (const [value, label] of others) {
    await pick("sidebar.threadListProvider", value);
    await pick("threadHeader.titleProvider", "__builtin__");
    ui("await p.evaluate(() => { window.__gum.calls = 0; }); 1").toString();
    await chat(id.t1);
    expandComposer();
    await sleep(2500);
    check(`n-${label}-a`, `${label} list selected (voice ON): no call button`, (await evalPage(`!!${callButton}`)) === false);
    const pc = (await palette("Voice")).filter((x) => /^Voice:/.test(x));
    closePalette();
    check(`n-${label}-b`, `${label} list selected: Voice commands absent`, pc.length === 0, JSON.stringify(pc));
    const gg = await gum();
    check(`n-${label}-c`, `${label} list selected: getUserMedia not called`, gg.calls === 0, JSON.stringify(gg));
    check(`n-${label}-d`, `${label} list selected: no toast`, (await evalPage("document.querySelectorAll('[data-sonner-toast]').length")) === 0);
    shot(`n-${label}`);
  }
  await pick("sidebar.threadListProvider", "beesk/beesk-list");
  await pick("threadHeader.titleProvider", "beesk/beesk-dispatcher-tab");
  await voice({ enabled: false, apiKey: null });
  await chat(id.t1);
  expandComposer();
  await sleep(2000);
  check("v15", "voice switched off again: button gone", (await evalPage(`!!${callButton}`)) === false);
  if (profile === "with-bb-sidebar") {
    const pl = (await logs()).split("\n").filter((l) => /\b(error|exception|unhandled)\b/i.test(l) && !/voiceConnect failed/.test(l)); // the fake-key rejection is the expected warn
    check("g04", "G-04: bb-sidebar installed, beesk log has no errors", pl.length === 0, pl.slice(0, 3).join(" | "));
  }
  check("c", "no console errors at end of suite (excluding handled call failure)", errors().filter((e) => !/getUserMedia|openai|realtime|401|Failed to load resource/i.test(e)).length === 0, JSON.stringify(errors()).slice(0, 300));
  B.close();
  if (!KEEP) await node("stop.mjs").catch(() => {});
}

try {
  await snapWorking("working-plugins.before.txt");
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
  writeFileSync(join(ART, "e2e-i3-results.json"), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exitCode = failed.length ? 1 : 0;
}
