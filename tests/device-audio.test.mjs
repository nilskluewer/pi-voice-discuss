import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { startDeviceAudio } from "../extensions/vorlesen/audio.ts";
import { runOverlayDiscussion } from "../extensions/vorlesen/overlay.ts";

test("the native platform add-ons load without opening any hardware", {
  skip: !["win32-x64", "linux-x64", "linux-arm64"].includes(process.platform + "-" + process.arch),
}, () => {
  const local = createRequire(import.meta.url);
  for (const [name, method] of [["mic", "readAsync"], ["speaker", "writeAsync"]]) {
    const fromPackage = createRequire(local.resolve("@audio/" + name));
    const addon = fromPackage(`@audio/${name}-${process.platform}-${process.arch}`);
    assert.equal(typeof addon.open, "function");
    assert.equal(typeof addon[method], "function");
    assert.equal(typeof addon.close, "function");
  }
});

test("the real audio child transports PCM, mutes, interrupts and exits on review", { timeout: 10000 }, async t => {
  let worker, ready;
  const chunks = [], errors = [];
  const audio = startDeviceAudio({
    ready: info => { ready = info; },
    mic: pcm => { chunks.push(pcm); },
    error: message => errors.push(message),
    closed: message => errors.push(message),
  }, (url, args, opts) => {
    assert.equal(opts.env.GEMINI_API_KEY, undefined);
    assert.deepEqual(args, []);
    worker = fork(url, ["--test-null"], opts);
    return worker;
  });
  t.after(() => audio.close());
  // The null device emits silence. It must not start a Live session on its own.
  const [silence] = await once(worker, "message");
  assert(Buffer.isBuffer(silence));
  assert.equal(ready, undefined);
  assert.deepEqual(chunks, []);
  const signal = Buffer.alloc(1280);
  signal.writeInt16LE(1, 200);
  worker.emit("message", signal);
  assert.equal(ready.aec, false);
  assert.deepEqual(chunks, []); // Drop the local microphone check.
  await t.waitFor(() => assert(chunks.length > 0 || errors.length > 0), { timeout: 6000 });
  assert.deepEqual(errors, []);
  assert(Buffer.isBuffer(chunks[0]));
  assert.equal(chunks[0].length, 16000 * 2 * 0.04);
  audio.setMuted(true);
  const count = chunks.length;
  audio.sendAudio(Buffer.alloc(24000 * 2));
  audio.clear();
  audio.sendAudio(Buffer.alloc(2000));
  audio.flush();
  await sleep(130);
  assert.equal(chunks.length, count);
  audio.setMuted(false);
  await t.waitFor(() => assert(chunks.length > count));
  const exit = once(worker, "exit");
  audio.close();
  audio.close();
  assert.equal((await exit)[0], 0);
  assert.deepEqual(errors, []);
});

function harness() {
  const state = { connects: 0, closed: 0, micClosed: 0, sent: [] };
  const drain = Promise.withResolvers();
  const controller = new AbortController();
  const ctx = { ui: { custom: factory => new Promise(resolve => {
    state.view = factory({ requestRender() {}, terminal: { rows: 20 } }, { fg: (_, s) => s }, {
      matches: (key, action) => action === "tui.select." + key,
    }, resolve);
  }) } };
  const result = runOverlayDiscussion(ctx, {
    profile: { model: "gemini-3.8-flash-tts", voice: "Kore", auth: "env" },
    reply: "Pi reply",
    signal: controller.signal,
    startAudio: async callbacks => {
      state.audio = callbacks;
      return { close() { state.micClosed++; } };
    },
    connect: async (_profile, _reply, callbacks) => {
      state.live = callbacks;
      state.connects++;
      callbacks.ready();
      return {
        close() { state.closed++; },
        sendAudio(pcm) { state.sent.push(pcm); },
        finishInput() { return drain.promise; },
      };
    },
  });
  return { state, result, controller, drain };
}

test("no context goes to Live if microphone startup fails or is cancelled", async () => {
  for (const mode of ["error", "escape", "shutdown"]) {
    const { state, result, controller } = harness();
    await sleep(0);
    assert.equal(state.connects, 0);
    if (mode === "error") {
      state.audio.error("Microphone unavailable");
      assert.match(state.view.render(70).join("\n"), /Microphone unavailable/);
      state.view.handleInput("confirm");
    } else if (mode === "escape") state.view.handleInput("cancel");
    else controller.abort();
    state.audio.ready({ device: "Late microphone", aec: false });
    assert.equal((await result).transcript, undefined);
    assert.equal(state.connects, 0);
    assert.equal(state.micClosed, 1);
  }
});

test("Esc, shutdown, disconnection and silent input never submit a discussion", async () => {
  for (const mode of ["escape", "shutdown", "review", "disconnect", "silent"]) {
    const { state, result, controller, drain } = harness();
    state.audio.ready({ device: "Test", aec: false });
    await sleep(0);
    assert.equal(state.connects, 1);
    state.live.transcript("model", "Change it?");
    if (mode !== "silent") state.live.transcript("user", "Yes.");
    state.view.handleInput("confirm");
    state.audio.mic(Buffer.alloc(1280));
    assert.deepEqual(state.sent, []);
    if (mode === "shutdown") controller.abort();
    if (mode === "escape") state.view.handleInput("cancel");
    if (mode === "disconnect") state.live.closed("Disconnected");
    drain.resolve(true);
    await sleep(0);
    if (mode === "review") state.view.handleInput("cancel");
    if (mode === "disconnect") state.view.handleInput("confirm");
    assert.equal((await result).transcript, undefined);
    assert.equal(state.micClosed, 1);
    assert.equal(state.closed, 1);
  }
});
