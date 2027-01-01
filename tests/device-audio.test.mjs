import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { listDevices, startDeviceAudio } from "../extensions/vorlesen/audio.ts";
import { DiscussionMenu } from "../extensions/vorlesen/discussion-menu.ts";
import { LivePlayback } from "../extensions/vorlesen/live-playback.ts";
import { runOverlayDiscussion } from "../extensions/vorlesen/overlay.ts";

test("the native platform add-ons load without opening any hardware", {
  skip: !["win32-x64", "linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"].includes(process.platform + "-" + process.arch),
}, () => {
  const local = createRequire(import.meta.url);
  for (const [name, method] of [["mic", "readAsync"], ["speaker", "writeAsync"]]) {
    const fromPackage = createRequire(local.resolve("@audio/" + name));
    const addon = fromPackage(`@audio/${name}-${process.platform}-${process.arch}`);
    if (process.platform !== "win32" || name !== "speaker") assert.equal(typeof addon.devices, "function");
    assert.equal(typeof addon.open, "function");
    assert.equal(typeof addon[method], "function");
    assert.equal(typeof addon.close, "function");
  }
});

test("the device scan returns selectable IDs without opening audio streams", async () => {
  const devices = await listDevices();
  for (const kind of ["input", "output"]) {
    assert(Array.isArray(devices[kind]));
    for (const d of devices[kind]) {
      assert.equal(typeof d.id, "string");
      assert.equal(typeof d.name, "string");
    }
  }
});

test("explicit Windows output never falls back to another device", {
  skip: process.platform !== "win32" || process.arch !== "x64",
}, async () => {
  const { windowsOutput } = await import("../extensions/vorlesen/windows-output.mjs");
  assert.throws(() => windowsOutput("missing"), /no longer available/);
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

function harness(devices = {}) {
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
    devices,
    onDevices: next => { state.saved = next; },
    onProfile: next => { state.profile = next; },
    listAudio: async () => ({
      input: [{ id: "mic1", name: "USB microphone", default: true }],
      output: [{ id: "out1", name: "Headset" }],
    }),
    startAudio: async (callbacks, options) => {
      state.options = options;
      state.audio = callbacks;
      return { close() { state.micClosed++; }, setMuted(m) { state.muted = m; } };
    },
    connect: async (profile, _reply, callbacks) => {
      state.active = profile;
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

test("discussion starts on defaults with a single footer, and device changes survive restart", async () => {
  const { state, result } = harness();
  const key = data => state.view.handleInput(data);
  const screen = () => state.view.render(100).join("\n");
  assert.doesNotMatch(screen(), /Enter Start|Check audio devices/);
  assert.match(screen(), /Mic: System default · Output: System default/);
  assert.match(screen(), /Esc Discard +i Choose input +o Choose output +v Voice/);
  assert.equal(state.options.input, undefined);
  const old = state.audio;
  key("i");
  await sleep(0);
  old.ready({ device: "Stale", aec: false });
  assert.match(screen(), /USB microphone/);
  key("down");
  key("confirm");
  await sleep(0);
  key("O");
  await sleep(0);
  key("up");
  key("confirm");
  await sleep(0);
  assert.match(screen(), /Mic: USB microphone · Output: Headset/);
  assert.equal(state.connects, 0);
  assert.equal(state.saved, undefined);
  state.audio.ready({ device: "USB microphone", aec: false });
  await sleep(0);
  assert.equal(state.connects, 1);
  assert.equal(state.saved.input.id, "mic1");
  assert.equal(state.saved.output.id, "out1");
  assert.match(screen(), /Enter Review +Esc Discard +m Mute +i Choose input +o Choose output +v Voice/);
  key("cancel");
  await result;
  const next = harness(state.saved);
  assert.equal(next.state.options.input.id, "mic1");
  assert.equal(next.state.options.output.id, "out1");
  next.state.view.handleInput("cancel");
  await next.result;
});

test("a missing saved device requires an explicit replacement, not a silent fallback", async () => {
  const { state, result } = harness({ input: { name: "USB", id: "missing" } });
  await sleep(0);
  state.audio.error("Unplugged");
  assert.match(state.view.render(72).join("\n"), /Unplugged/);
  state.view.handleInput("i");
  await sleep(0);
  assert.equal(state.connects, 0);
  state.view.handleInput("confirm");
  await sleep(0);
  assert.equal(state.options.input, undefined);
  state.audio.ready({ device: "System default", aec: false });
  await sleep(0);
  assert.equal(state.saved.input, undefined);
  state.view.handleInput("cancel");
  await result;
});

test("paging up in a short device picker always leaves a selectable row", async () => {
  for (const [count, expected] of [[1, 0], [2, 0], [3, 0], [4, 2], [5, 4]]) {
    const menu = new DiscussionMenu("Devices", () => {});
    const choice = menu.pick("Devices", Array.from({ length: count }, (_, i) => "Mic " + i));
    menu.move(-6);
    assert(menu.index >= 0 && menu.index < count);
    menu.confirm();
    assert.equal(await choice, expected);
  }
});

test("filtering voice choices preserves the original index and handles empty results", async () => {
  const menu = new DiscussionMenu("Voice", () => {});
  const items = Array.from({ length: 20 }, (_, i) => `Speaker ${i} · ${i === 17 ? "male · low" : "female · low"}`);
  const result = menu.pick("Voices", items);
  for (const key of "male lowx") menu.filterInput(key);
  assert.deepEqual(menu.items, []);
  menu.confirm();
  menu.filterInput("\x7f");
  assert.deepEqual(menu.items, [items[17]]);
  menu.confirm();
  assert.equal(await result, 17);
});

test("V sets language before connecting, then persists voice without interrupting the live connection", async () => {
  const { state, result } = harness();
  const press = async (...keys) => {
    for (const key of keys) {
      state.view.handleInput(key);
      await sleep(0);
    }
  };
  await press("v", "down", "confirm", "down", "confirm");
  assert.equal(state.profile.liveSpeech.language, "de-DE");
  state.audio.ready({ device: "Test", aec: false });
  await sleep(0);
  assert.equal(state.active.liveSpeech.language, "de-DE");
  await press("V");
  assert.match(state.view.render(100).join("\n"), /other changes next discussion/);
  state.audio.mic(Buffer.alloc(10));
  assert.equal(state.sent.length, 0);
  await press("confirm", "confirm", "down", "confirm");
  assert.notEqual(state.profile.liveVoices["gemini-live-1"], "Kore");
  assert.equal(state.active.liveVoices, undefined);
  assert.equal(state.connects, 1);
  await press("v", "down", "down", "confirm", "down", "confirm");
  assert.equal(state.profile.liveSpeech.speed, 0.8);
  assert.equal(state.connects, 1);
  await press("cancel");
  await result;
});

test("local tempo adjusts streamed duration without shifting pitch or leaking interrupted samples", () => {
  const tone = Buffer.alloc(48000);
  for (let i = 0; i < 24000; i++) tone.writeInt16LE(Math.round(10000 * Math.sin(i * 2 * Math.PI * 200 / 24000)), 2 * i);
  for (const speed of [0.8, 1, 1.25, 1.5]) {
    const chunks = [];
    const playback = new LivePlayback(b => chunks.push(b));
    for (let i = 0; i < tone.length; i += 960) playback.push(tone.subarray(i, i + 960), speed);
    assert(chunks.length > 1);
    playback.finish();
    const out = Buffer.concat(chunks);
    assert.equal(out.length, 48000 / speed);
    let crossings = 0;
    for (let i = 2; i < out.length; i += 2) {
      if (out.readInt16LE(i - 2) <= 0 && out.readInt16LE(i) > 0) crossings++;
    }
    assert(Math.abs(crossings * speed - 200) < 8, `frequency at ${speed}x: ${crossings * speed}`);
    const count = chunks.length;
    playback.push(tone.subarray(0, 100), 0.9);
    playback.clear();
    playback.finish();
    assert.equal(chunks.length, count);
  }
});

test("live switching keeps the same connection, mute and transcript, ignoring the old microphone", async () => {
  const { state, result, drain } = harness();
  const key = data => state.view.handleInput(data);
  const first = state.audio;
  first.ready({ device: "Test", aec: false });
  await sleep(0);
  state.live.transcript("user", "First");
  key("i");
  first.mic(Buffer.alloc(4));
  assert.equal(state.sent.length, 0);
  key("cancel");
  key("m");
  key("o");
  await sleep(0);
  key("down");
  key("confirm");
  await sleep(0);
  assert.equal(state.options.output.id, "out1");
  assert.equal(state.micClosed, 1);
  first.closed("Late shutdown");
  state.muted = false;
  state.audio.ready({ device: "Test", aec: false });
  await sleep(0);
  assert.equal(state.muted, true);
  assert.equal(state.connects, 1);
  assert.equal(state.closed, 0);
  assert.match(state.view.render(48).join("\n"), /m Unmute/);
  key("m");
  first.mic(Buffer.alloc(4));
  state.audio.mic(Buffer.alloc(4));
  assert.equal(state.sent.length, 1);
  state.live.transcript("user", " second");
  key("confirm");
  drain.resolve(true);
  await sleep(0);
  key("confirm");
  assert.match((await result).transcript, /First second/);
});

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
