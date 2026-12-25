import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import {
  addGroupMember,
  createAgent,
  createGroup,
  defaultCandidateRoots,
  deleteAgent,
  listRecords,
  removeGroupMember,
  setGroupMembers,
  updateAgent,
} from "../src/core/store.js";

function withRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), "gbot-"));
  return Promise.resolve()
    .then(() => fn(root))
    .finally(() => rmSync(root, { recursive: true, force: true }));
}

test("agent root discovery ignores removed sand env aliases", () => {
  const previousAgentsDir = process.env.GROK_BOT_AGENTS_DIR;
  const previousSandAgentsDir = process.env.SAND_AGENTS_DIR;
  const previousSandDataRoot = process.env.SAND_DATA_ROOT;
  try {
    process.env.GROK_BOT_AGENTS_DIR = "/canonical";
    process.env.SAND_AGENTS_DIR = "/removed-agents";
    process.env.SAND_DATA_ROOT = "/removed-data";
    const candidates = defaultCandidateRoots();
    assert.equal(candidates[0], "/canonical");
    assert.equal(candidates.includes("/removed-agents"), false);
    assert.equal(candidates.some((path) => path.startsWith("/removed-data")), false);
  } finally {
    if (previousAgentsDir === undefined) delete process.env.GROK_BOT_AGENTS_DIR;
    else process.env.GROK_BOT_AGENTS_DIR = previousAgentsDir;
    if (previousSandAgentsDir === undefined) delete process.env.SAND_AGENTS_DIR;
    else process.env.SAND_AGENTS_DIR = previousSandAgentsDir;
    if (previousSandDataRoot === undefined) delete process.env.SAND_DATA_ROOT;
    else process.env.SAND_DATA_ROOT = previousSandDataRoot;
  }
});

test("create list delete bots", async () => {
  await withRoot((root) => {
    const a = createAgent(root, { name: "Oncall", description: "pages" });
    assert.equal(a.name, "Oncall");
    assert.equal(listRecords(root).length, 1);
    deleteAgent(root, "Oncall");
    assert.equal(listRecords(root).length, 0);
  });
});

test("blank references never delete or update the only untitled bot", async () => {
  await withRoot((root) => {
    const bot = createAgent(root, { name: "Oncall" });
    createAgent(root, { name: "Pager", title: "Night shift" });
    assert.throws(() => deleteAgent(root, "   "), /name or id is required/);
    assert.throws(() => updateAgent(root, "\t", { name: "Wrong" }), /name or id is required/);
    assert.deepEqual(listRecords(root).find((row) => row.id === bot.id), bot);
  });
});

test("group add remove set", async () => {
  await withRoot((root) => {
    createAgent(root, { name: "Alpha" });
    createAgent(root, { name: "Beta" });
    createAgent(root, { name: "Gamma" });
    const g = createGroup(root, { name: "Launch", memberIds: ["Alpha", "Beta"] });
    assert.equal(g.isGroup, true);
    assert.equal(g.memberIds.length, 2);
    assert.equal(addGroupMember(root, "Launch", "Gamma").memberIds.length, 3);
    assert.equal(removeGroupMember(root, "Launch", "Beta").memberIds.length, 2);
    assert.equal(setGroupMembers(root, "Launch", ["Alpha"]).memberIds.length, 1);
  });
});

test("rejects nested and empty groups", async () => {
  await withRoot((root) => {
    createAgent(root, { name: "Alpha" });
    createGroup(root, { name: "Launch", memberIds: ["Alpha"] });
    assert.throws(() => createGroup(root, { name: "Nope", memberIds: [] }), /at least one/);
    assert.throws(() => addGroupMember(root, "Launch", "Launch"), /Nested groups/);
  });
});

test("update merges profile, clears title, changes description, toggles settings, rejects blank name", async () => {
  await withRoot((root) => {
    const a = createAgent(root, {
      name: "Oncall",
      description: "pages",
      title: "pager",
      avatarShape: "blob",
      avatarColor: "red",
    });
    assert.equal(a.notifyOnAgentUpdates, true);
    assert.equal(a.hiddenFromSidebar, false);
    assert.equal(a.avatarShape, "blob");
    assert.equal(a.avatarColor, "red");

    const merged = updateAgent(root, a.id, { description: "night pages" });
    assert.equal(merged.name, "Oncall");
    assert.equal(merged.description, "night pages");
    assert.equal(merged.title, "pager");
    assert.equal(merged.avatarShape, "blob");
    assert.equal(merged.avatarColor, "red");

    const cleared = updateAgent(root, a.id, { title: "" });
    assert.equal(cleared.title, "");
    assert.equal(cleared.description, "night pages");

    const renamed = updateAgent(root, a.id, { name: "Pagerduty" });
    assert.equal(renamed.name, "Pagerduty");
    assert.equal(renamed.description, "night pages");

    const notifyOff = updateAgent(root, a.id, { notifyOnAgentUpdates: false });
    assert.equal(notifyOff.notifyOnAgentUpdates, false);
    assert.equal(notifyOff.hiddenFromSidebar, false);

    const hidden = updateAgent(root, a.id, { hiddenFromSidebar: true });
    assert.equal(hidden.hiddenFromSidebar, true);
    assert.equal(hidden.notifyOnAgentUpdates, false);

    const listed = listRecords(root)[0];
    assert.equal(listed.avatarShape, "blob");
    assert.equal(listed.notifyOnAgentUpdates, false);
    assert.equal(listed.hiddenFromSidebar, true);

    assert.throws(() => updateAgent(root, a.id, { name: "   " }), /blank/);
    assert.throws(() => updateAgent(root, a.id, { avatarShape: "triangle" }), /avatar shape/);
  });
});

test("update settings merge preserves extra keys", async () => {
  await withRoot((root) => {
    const a = createAgent(root, { name: "Oncall" });
    const settingsPath = join(a.path, "settings.json");
    writeFileSync(settingsPath, JSON.stringify({ notifyOnAgentUpdates: true, prLinkStyle: "short" }, null, 2) + "\n");
    updateAgent(root, a.id, { hiddenFromSidebar: true });
    const raw = JSON.parse(readFileSync(settingsPath, "utf8"));
    assert.equal(raw.notifyOnAgentUpdates, true);
    assert.equal(raw.hiddenFromSidebar, true);
    assert.equal(raw.prLinkStyle, "short");
  });
});

test("editing a profile keeps fields owned by the app and untouched whitespace", async () => {
  await withRoot((root) => {
    const first = createAgent(root, { name: "First" });
    const profilePath = join(first.path, "profile.json");
    const read = (path) => JSON.parse(readFileSync(path, "utf8"));
    const profile = { ...read(profilePath), appData: { flag: true }, description: "  keep spacing\n" };
    writeFileSync(profilePath, JSON.stringify(profile));
    updateAgent(root, first.id, { title: "New title" });
    assert.deepEqual(read(profilePath), { ...profile, title: "New title" });
  });
});

test("changing membership keeps group fields owned by the app", async () => {
  await withRoot((root) => {
    const first = createAgent(root, { name: "First" });
    const second = createAgent(root, { name: "Second" });
    const group = createGroup(root, { name: "Group", memberIds: [first.id] });
    const groupPath = join(group.path, "group.json");
    const read = (path) => JSON.parse(readFileSync(path, "utf8"));
    const room = { ...read(groupPath), appData: ["keep"] };
    writeFileSync(groupPath, JSON.stringify(room));
    addGroupMember(root, group.id, second.id);
    assert.deepEqual(read(groupPath), { ...room, memberIds: [first.id, second.id] });
    deleteAgent(root, first.id);
    assert.deepEqual(read(groupPath), { ...room, memberIds: [second.id] });
  });
});

test("a settings edit refuses damaged data before writing any profile changes", async () => {
  await withRoot((root) => {
    const bot = createAgent(root, { name: "Keep" });
    const path = join(bot.path, "settings.json");
    for (const original of ['{"custom":', '[]', 'null']) {
      writeFileSync(path, original);
      assert.throws(() => updateAgent(root, bot.id, { name: "Changed", hiddenFromSidebar: true }), /settings\.json/);
      assert.equal(readFileSync(path, "utf8"), original);
      assert.equal(listRecords(root)[0].name, "Keep");
    }
  });
});
