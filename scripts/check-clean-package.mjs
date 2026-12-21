// Packs the plugin exactly as `files` says, unpacks the tarball and fails if
// it holds anything private or personal. Run after `npm run build`.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const FORBIDDEN_CONTENT = [
  { name: "home path (/Users/ or /home/)", re: /\/(?:Users|home)\/[A-Za-z0-9._-]+\//u },
  { name: "bb thread id (thr_…)", re: /\bthr_[a-z0-9]{10}\b/u },
  { name: "Cyrillic", re: /[Ѐ-ӿ]/u },
  // ".claude-plugin" is a path name inside the bundled bb SDK, not a personal dir.
  { name: ".claude directory", re: /\.claude(?![-\w])/u },
  { name: "auth.json", re: /auth\.json/u },
];
const FORBIDDEN_NAMES = [
  { name: "patch file", re: /\.patch$/u },
  { name: ".claude directory", re: /(^|\/)\.claude(\/|$)/u },
  { name: "ROLLBACK.sh", re: /ROLLBACK\.sh$/u },
  { name: "test fixture", re: /(^|\/)(fixtures|test-fixtures)(\/|$)/u },
  { name: "sqlite database", re: /\.(sqlite|sqlite3|db)$/u },
];

// Images are checked by name only; scanning their bytes as UTF-8 gives false hits.
const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|woff2?)$/iu;

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}

const work = mkdtempSync(join(tmpdir(), "beesk-pack-"));
const problems = [];
try {
  const out = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", work], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  });
  const tarball = join(work, JSON.parse(out)[0].filename);
  const dest = join(work, "unpacked");
  execFileSync("mkdir", ["-p", dest]);
  execFileSync("tar", ["-xzf", tarball, "-C", dest]);

  const files = walk(dest);
  console.log(`Packed ${files.length} files.`);
  for (const file of files) {
    const rel = relative(dest, file);
    for (const rule of FORBIDDEN_NAMES) {
      if (rule.re.test(rel)) problems.push(`${rel}: forbidden ${rule.name}`);
    }
    if (statSync(file).size > 8 * 1024 * 1024) continue;
    if (BINARY_EXT.test(rel)) continue;
    const text = readFileSync(file, "utf8");
    for (const rule of FORBIDDEN_CONTENT) {
      const m = rule.re.exec(text);
      if (m) {
        const line = text.slice(0, m.index).split("\n").length;
        problems.push(`${rel}:${line}: ${rule.name}`);
      }
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

if (problems.length > 0) {
  console.error(`Clean package check failed (${problems.length}):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exitCode = 1;
} else {
  console.log("Clean package check passed.");
}
