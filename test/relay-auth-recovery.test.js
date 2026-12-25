import assert from "node:assert/strict";
import test from "./helpers/win32-test.js";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openRelayEngine } from "../src/core/relay/engine.js";
import { openRelayState } from "../src/core/relay/state.js";
import { createIntake } from "../src/core/relay/intake.js";
import { createRecordFactory, op } from "../src/core/relay/records.js";
import { fakeAppServer } from "./helpers/codex-server.js";

async function fixture(t) {
  const dir = await mkdtemp("/tmp/relay-auth-recovery-");
  let now = 1000,
    auth = null,
    reads = 0,
    engine;
  const baseline = { id: "baseline", kind: "note", text: "old" };
  let page = [baseline];
  const sends = [],
    items = [];
  const fake = await fakeAppServer({
    initialize: (_, ok) => ok({}),
    "thread/resume": (p, ok) =>
      ok({ thread: { id: p.threadId, cwd: "/tmp", status: { type: "idle" } } }),
    "thread/turns/list": (_, ok) =>
      ok({
        data: items.length ? [{ id: "turn", status: "completed" }] : [],
        nextCursor: null,
      }),
    "thread/items/list": (_, ok) =>
      ok({
        data: items.map((item) => ({ turnId: "turn", item })),
        nextCursor: null,
      }),
    "turn/start": (p, ok) => {
      items.push(
        { id: "user", type: "userMessage", clientId: p.clientUserMessageId },
        {
          id: "answer",
          type: "agentMessage",
          phase: "final_answer",
          text: "final",
        },
      );
      ok({ turn: { id: "turn", status: "inProgress" } });
    },
  });
  const gateway = {
    resolve: async (id) => ({ id }),
    tail: async (id) => {
      if (id === "target") reads++;
      if (auth)
        throw Object.assign(new Error("authentication rejected"), {
          status: auth,
        });
      return { entries: id === "target" ? page : [baseline] };
    },
    send: async (id, text, extra) => {
      sends.push({ id, text, ...extra });
      return { delivery: "unknown" };
    },
  };
  const clock = () => now,
    options = {
      stateDir: dir,
      profile: "auth-fixture",
      env: { CODEX_HOME: fake.home },
      gateway,
      clock,
    };
  engine = await openRelayEngine(options);
  t.after(async () => {
    await engine?.close();
    await fake.close();
    await rm(dir, { recursive: true, force: true });
  });
  const unknown = await engine.sendToGrok({
    grokTarget: "uncertain-target",
    codexThreadId: "source",
    message: "uncertain",
    requestId: "uncertain",
  });
  await engine.startBinding({ grokTarget: "target", codexThreadId: "linked" });
  return {
    get engine() {
      return engine;
    },
    get reads() {
      return reads;
    },
    sends,
    fake,
    unknown,
    baseline,
    set time(value) {
      now = value;
    },
    set auth(value) {
      auth = value;
    },
    set page(value) {
      page = value;
    },
    async restart({ legacyPause, forceBeforeDeadline = false } = {}) {
      await engine.close();
      if (legacyPause || forceBeforeDeadline) {
        const state = await openRelayState({ dir, profile: "auth-fixture" });
        if (legacyPause)
          await state.commit([
            op("targets", {
              ...state.read().targets.target,
              state: "paused",
              reason: legacyPause,
            }),
          ]);
        if (forceBeforeDeadline) {
          const intake = createIntake({
            state,
            gateway,
            clock,
            newRecord: createRecordFactory({ env: {}, clock }).newRecord,
            stoppedBindings: new Set(),
          });
          await intake.poll("target", true);
        }
        await state.close();
      }
      engine = await openRelayEngine(options);
    },
  };
}

test("legacy invalid-coverage pause retries from the saved cursor and waits for valid request IDs", async (t) => {
  const f = await fixture(t);
  // Older workers saved this pause with no retry deadline for an unreadable reply.
  await f.restart({ legacyPause: "invalid-coverage" });
  const held = { id: "held", kind: "send-message" };
  f.page = [f.baseline, held];
  const reads = f.reads;
  await f.engine.tick();
  assert.equal(f.reads, reads + 1);
  const target = () => f.engine.status().targets.find((r) => r.id === "target");
  assert.equal(target().state, "paused");
  assert.equal(target().reason, "invalid-coverage");
  assert.equal(target().cursor, "baseline");
  const deadline = target().nextPoll;
  assert.ok(deadline > 1000);
  f.page = [
    f.baseline,
    { ...held, requestId: "r1", text: "Restored" },
    { id: "later", kind: "send-message", requestId: "r2", text: "Later" },
  ];
  f.time = deadline - 1;
  await f.restart({ forceBeforeDeadline: true });
  await f.engine.tick();
  assert.equal(f.reads, reads + 1);
  assert.equal(f.engine.status().receipts.filter((r) => r.kind === "codex").length, 0);
  f.time = deadline;
  await f.engine.tick();
  await f.engine.tick();
  assert.equal(target().state, "running");
  assert.equal(target().cursor, "later");
  const starts = f.fake.received.filter((r) => r.method === "turn/start");
  assert.deepEqual(starts.map((r) => r.params.input[0].text.split("\n").at(-1)), ["Restored", "Later"]);
});

test("relinking rechecks a legacy invalid-coverage pause before starting the binding", async (t) => {
  const f = await fixture(t);
  await f.restart({ legacyPause: "invalid-coverage" });
  await f.engine.stopBinding({ bindingId: f.engine.status().bindings[0].id });
  f.page = [f.baseline, { id: "checkpoint", kind: "event" }];
  const link = await f.engine.startBinding({ grokTarget: "target", codexThreadId: "linked" });
  assert.equal(link.createdCursor, "checkpoint");
});

test("capped missing-ID retries keep their deadline without consuming profile revisions", async (t) => {
  const f = await fixture(t);
  const held = { id: "held", kind: "send-message", text: "Restored" };
  f.page = [f.baseline, held];
  const target = () => f.engine.status().targets.find((r) => r.id === "target");
  let now = 1000;
  for (const delay of [1000, 2000, 4000, 8000, 16000, 30000]) {
    f.time = now;
    await f.engine.tick();
    now += delay;
    assert.equal(target().nextPoll, now);
  }
  const db = new DatabaseSync(join(f.engine.stateDir, "relay.sqlite"), { readOnly: true });
  try {
    const head = db.prepare("SELECT revision FROM agent_state_head WHERE id = 1");
    const before = head.get().revision;
    const reads = f.reads;
    for (let i = 1; i <= 10; i++) {
      f.time = now;
      await f.engine.tick();
      now += 30000;
      assert.equal(target().failures, 6 + i);
      assert.equal(target().nextPoll, now);
      assert.equal(target().cursor, "baseline");
      f.time = now - 1;
      await f.engine.tick();
      assert.equal(f.reads, reads + i);
    }
    assert.equal(head.get().revision, before);
    // Reopen a snapshot taken before shutdown, as after a worker crash.
    const copy = await mkdtemp(join(f.engine.stateDir, "snapshot-"));
    db.prepare("VACUUM INTO ?").run(join(copy, "relay.sqlite"));
    const reopened = await openRelayState({ dir: copy, profile: "auth-fixture" });
    try {
      assert.deepEqual(reopened.read().targets.target, target());
    } finally {
      await reopened.close();
    }
  } finally {
    db.close();
  }
  f.page = [f.baseline, { ...held, requestId: "restored" }];
  const reads = f.reads;
  await f.restart({ forceBeforeDeadline: true });
  await f.engine.tick();
  assert.equal(f.reads, reads);
  await f.engine.startBinding({ grokTarget: "healthy", codexThreadId: "other" });
  assert.equal(target().nextPoll, now);
  f.time = now;
  await f.engine.tick();
  await f.engine.tick();
  assert.equal(target().cursor, "held");
  assert.equal(target().nextPoll, 0);
  assert.equal(f.fake.received.filter((r) => r.method === "turn/start").length, 1);
});

for (const status of [401, 403])
  for (const legacy of [false, true])
    test(
      `auth ${status} recovers ${legacy ? "persisted paused" : "backoff"} target on deadline without duplicate intake or uncertain resend`,
      { timeout: 10000 },
      async (t) => {
        const f = await fixture(t);
        f.auth = status;
        await f.engine.tick();
        let target = f.engine
          .status()
          .targets.find((target) => target.id === "target");
        if (!legacy) assert.equal(target.state, "backoff");
        assert.equal(target.reason, "auth");
        assert.equal(target.cursor, "baseline");
        assert.equal(target.nextPoll, 2000);
        f.time = 1999;
        let reads = f.reads;
        await f.restart({ legacyPause: legacy ? "auth" : null, forceBeforeDeadline: true });
        await f.engine.tick();
        assert.equal(f.reads, reads);
        for (let failure = 1; failure <= 6; failure++) {
          f.time = target.nextPoll;
          const attemptedAt = target.nextPoll;
          await f.engine.tick();
          target = f.engine
            .status()
            .targets.find((target) => target.id === "target");
          assert.equal(target.state, "backoff");
          assert.equal(target.reason, "auth");
          assert.equal(target.cursor, "baseline");
          assert.equal(
            target.nextPoll - attemptedAt,
            Math.min(30000, 1000 * 2 ** failure),
          );
          reads = f.reads;
          f.time = target.nextPoll - 1;
          await f.engine.tick();
          assert.equal(f.reads, reads);
        }
        f.auth = null;
        f.page = [
          f.baseline,
          {
            id: "fresh",
            kind: "send-message",
            requestId: "new-request",
            text: "new message after auth restore",
          },
        ];
        f.time = target.nextPoll;
        await f.engine.tick();
        assert.equal(
          f.engine.status().targets.find((target) => target.id === "target")
            .state,
          "running",
        );
        assert.equal(
          f.engine.status().targets.find((target) => target.id === "target")
            .cursor,
          "fresh",
        );
        assert.equal(
          f.engine.status().targets.find((target) => target.id === "target")
            .reason,
          null,
        );
        await f.engine.tick();
        await f.restart();
        await f.engine.tick();
        assert.equal(
          f.fake.received.filter((x) => x.method === "turn/start").length,
          1,
        );
        assert.equal(
          f.engine
            .status()
            .receipts.find((x) => x.exchangeId === f.unknown.exchangeId)
            .delivery,
          "unknown",
        );
        assert.equal(
          f.sends.filter((x) => x.clientNonce === f.unknown.clientId).length,
          1,
        );
      },
    );
for (const status of [401, 403])
  test(
    `auth ${status} restore with missing cursor pauses as gap and never resets coverage`,
    { timeout: 10000 },
    async (t) => {
      const f = await fixture(t);
      f.auth = status;
      await f.engine.tick();
      f.time = f.engine
        .status()
        .targets.find((target) => target.id === "target").nextPoll;
      f.auth = null;
      f.page = [
        {
          id: "uncovered",
          kind: "send-message",
          requestId: "gap-request",
          text: "must not replay",
        },
      ];
      await f.engine.tick();
      const target = f.engine
        .status()
        .targets.find((target) => target.id === "target");
      assert.equal(target.state, "paused");
      assert.equal(target.reason, "gap");
      assert.equal(target.cursor, "baseline");
      assert.equal(target.observedCursor, "uncovered");
      const reads = f.reads;
      f.page = [
        f.baseline,
        {
          id: "later",
          kind: "send-message",
          requestId: "later-request",
          text: "still paused",
        },
      ];
      f.time += 60000;
      await f.restart();
      await f.engine.tick();
      assert.equal(f.reads, reads);
      assert.equal(
        f.fake.received.filter((x) => x.method === "turn/start").length,
        0,
      );
      assert.equal(
        f.sends.filter((x) => x.clientNonce === f.unknown.clientId).length,
        1,
      );
    },
  );
