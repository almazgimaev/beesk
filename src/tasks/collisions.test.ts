import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TASK_COLOR_NAMES } from "./palette";

// G-05 / G-06: Beesk's task surfaces must coexist with an installed task-colors plugin,
// and the module must not carry personal or non-English text.
const taskColors = {
  commandIds: ["tasks-toggle-list", "tasks-toggle-scope", "tasks-show-work", "tasks-show-personal"],
  slotIds: ["task-strip", "task-block", "task-dot"],
  shortcuts: ["Alt+Shift+L", "Alt+Shift+S"],
  cli: "task-colors",
  realtime: "task-colors-changed",
  rpc: ["task_colors", "task_claim"],
  localStorage: "task-colors:tasks-v2",
  kv: ["assignments", "archive"],
};

const files = readdirSync("src/tasks", { recursive: true })
  .map(String)
  .filter((name) => /\.(ts|tsx|css)$/.test(name) && !name.endsWith(".test.ts"))
  .map((name) => ({ name, text: readFileSync(`src/tasks/${name}`, "utf8") }));
const source = files.map((file) => file.text).join("\n");
const app = readFileSync("app.tsx", "utf8");
const commands = readFileSync("src/tasks/commands.ts", "utf8");

describe("coexistence with task-colors", () => {
  it("registers no command id, slot id, CLI, channel, rpc, storage key or kv key of task-colors", () => {
    const own = source + app;
    for (const id of taskColors.commandIds) expect(own).not.toMatch(new RegExp(`["'\`]${id}["'\`]`));
    for (const id of taskColors.slotIds) expect(app).not.toMatch(new RegExp(`id: "${id}"`));
    expect(own).not.toMatch(new RegExp(`["'\`]${taskColors.cli}["'\`]`));
    expect(own).not.toContain(taskColors.realtime);
    for (const name of taskColors.rpc) expect(own).not.toContain(name);
    expect(own).not.toContain(taskColors.localStorage);
    for (const key of taskColors.kv) expect(own).not.toMatch(new RegExp(`["']${key}["']`));
  });

  it("registers its commands with Beesk-prefixed ids and no default shortcut", () => {
    const ids = [...commands.matchAll(/id: ["`]([^"`]+)["`]/g)].map((match) => match[1]);
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) expect(id).toMatch(/^beesk-tasks-/);
    expect(commands).not.toContain("defaultShortcut");
    expect(source).not.toMatch(/keydown|addEventListener\(["']key/);
  });
});

describe("English only, no personal naming", () => {
  it("has no Cyrillic text and no name-based group matching", () => {
    expect(source).not.toMatch(/\p{Script=Cyrillic}/u);
    expect(source).not.toMatch(/PERSONAL_NAMES|isPersonalName/);
    expect(Object.values(TASK_COLOR_NAMES)).toEqual([
      "Sky",
      "Teal",
      "Sage",
      "Mustard",
      "Apricot",
      "Peony",
      "Lavender",
      "Graphite",
    ]);
  });
});
