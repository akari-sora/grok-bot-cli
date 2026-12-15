import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(join(root, rel), "utf8");

// The pages people and agents read. Root pages are named one by one, so personal notes left in a checkout are not collected.
const ROOT_PAGES = ["AGENTS.md", "CHANGELOG.md", "CONTRIBUTING.md", "FORK.md", "FORK.zh-TW.md", "README.md", "README.zh-TW.md", "SECURITY.md"];
const PAGE_FOLDERS = [".gitlab", "demo", "docs", "src/commands", "src/skills", "templates"];
// The Chinese reference leaves out the English-only upstream reference (CONTRIBUTING.md), so only its top two heading levels are compared.
const PARTIAL_TRANSLATIONS = new Set(["docs/reference.zh-TW.md"]);

function walk(folder, keep) {
  const found = [];
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const rel = `${folder}/${entry.name}`;
    if (entry.isDirectory()) found.push(...walk(rel, keep));
    else if (keep(entry.name)) found.push(rel);
  }
  return found.sort();
}

const pages = [...ROOT_PAGES, ...PAGE_FOLDERS.flatMap((folder) => walk(folder, (name) => name.endsWith(".md")))];

/** Lines outside fenced code blocks, with their 1-based line numbers. */
function prose(rel) {
  const lines = [];
  let fenced = false;
  for (const [index, line] of read(rel).split(/\r?\n/).entries()) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced) lines.push({ line, number: index + 1 });
  }
  return lines;
}

const fences = (rel) => read(rel).split(/\r?\n/).filter((line) => /^\s*(```|~~~)/.test(line)).length;
const headings = (rel) => prose(rel).flatMap(({ line }) => {
  const match = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
  return match ? [{ level: match[1].length, text: match[2] }] : [];
});

// Heading ids as GitHub writes them, and as GitLab does (GitLab also folds a run of hyphens into one).
function anchors(rel) {
  const ids = new Set();
  const seen = new Map();
  for (const { text } of headings(rel)) {
    const base = text.toLowerCase().replace(/<[^>]+>/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "").replace(/\s/g, "-");
    for (const slug of new Set([base, base.replace(/-+/g, "-")])) {
      const count = seen.get(slug) ?? 0;
      seen.set(slug, count + 1);
      ids.add(count ? `${slug}-${count}` : slug);
    }
  }
  for (const { line } of prose(rel)) for (const match of line.matchAll(/<a\s+(?:name|id)="([^"]+)"/g)) ids.add(match[1]);
  return ids;
}

test("relative links and heading anchors in the docs resolve", () => {
  const broken = [];
  for (const page of pages) {
    for (const { line, number } of prose(page)) {
      const text = line.replace(/`[^`]*`/g, "");
      const targets = [...text.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g), ...text.matchAll(/(?:href|src)="([^"]+)"/g)].map((match) => match[1]);
      for (const target of targets) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
        const [path, fragment] = target.split("#");
        const file = path ? posix.normalize(posix.join(posix.dirname(page), decodeURIComponent(path))) : page;
        if (file.startsWith("..") || !existsSync(join(root, file))) broken.push(`${page}:${number}: no file for ${target}`);
        else if (fragment && file.endsWith(".md") && statSync(join(root, file)).isFile() && !anchors(file).has(decodeURIComponent(fragment).toLowerCase())) {
          broken.push(`${page}:${number}: no heading for ${target}`);
        }
      }
    }
  }
  assert.deepEqual(broken, []);
});

test("each translated page keeps the structure of its English page and they link to each other", () => {
  const translated = pages.filter((page) => page.endsWith(".zh-TW.md"));
  assert.notEqual(translated.length, 0);
  for (const zh of translated) {
    const en = zh.replace(/\.zh-TW\.md$/, ".md");
    assert.equal(existsSync(join(root, en)), true, `${zh} has no ${en}`);
    assert.equal(read(en).includes(`](${posix.basename(zh)})`), true, `${en} does not link to ${zh}`);
    assert.equal(read(zh).includes(`](${posix.basename(en)})`), true, `${zh} does not link to ${en}`);
    const levels = (page) => headings(page).map(({ level }) => level).filter((level) => !PARTIAL_TRANSLATIONS.has(zh) || level <= 2);
    assert.deepEqual(levels(zh), levels(en), `${zh} and ${en} have different headings`);
    if (!PARTIAL_TRANSLATIONS.has(zh)) assert.equal(fences(zh), fences(en), `${zh} and ${en} have a different number of code blocks`);
  }
});

function commandList(page, heading) {
  const lines = read(page).split(/\r?\n/);
  const start = lines.indexOf(heading);
  assert.notEqual(start, -1, `${page}: ${heading}`);
  const open = lines.findIndex((line, index) => index > start && line.startsWith("```"));
  const close = lines.findIndex((line, index) => index > open && line.startsWith("```"));
  return lines.slice(open + 1, close).filter((line) => line && !line.startsWith("#"));
}

test("the English and Chinese command references list the same commands", () => {
  const en = commandList("docs/reference.md", "## Command reference");
  assert.notEqual(en.length, 0);
  assert.deepEqual(commandList("docs/reference.zh-TW.md", "## 命令總覽"), en);
});

test("every CLI route is named in the English docs", () => {
  const routes = walk("src/cli", (name) => name.endsWith(".tsx") && !name.startsWith("_")).map((file) => file.slice("src/cli/".length, -".tsx".length).replaceAll("/", " "));
  assert.notEqual(routes.length, 0);
  const docs = ["README.md", "FORK.md", "docs/reference.md", "docs/migration.md"].map(read).join("\n");
  assert.deepEqual(routes.filter((route) => !docs.includes(`gbot ${route}`)), []);
});

test("install commands name the release file of the package version", () => {
  const { version } = JSON.parse(read("package.json"));
  const named = [];
  for (const page of pages) {
    if (page === "CHANGELOG.md" || page.startsWith("docs/verification/")) continue;
    for (const match of read(page).matchAll(/grok-bot-cli-(\d[\w.+-]*)\.tgz/g)) named.push({ page, version: match[1] });
  }
  assert.notEqual(named.length, 0);
  assert.deepEqual(named.filter((entry) => entry.version !== version), []);
});
