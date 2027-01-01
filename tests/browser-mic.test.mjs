import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// Load the shipped browser script with controllable media permissions. No
// browser, microphone or request to Google is needed for these race tests.
function microphonePage() {
  const html = readFileSync(new URL("../extensions/vorlesen/discussion.html", import.meta.url), "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const element = { firstChild: { style: {} } };
  const document = { getElementById: () => element };
  const devices = { enumerateDevices: async () => [], getUserMedia: null };
  const page = new Function("document", "navigator", script +
    "\nreturn { openMic, stopMic, end, current: () => stream };")(document, { mediaDevices: devices });
  return { page, devices };
}

function fakeStream() {
  const track = { readyState: "live", stop() { this.readyState = "ended"; } };
  return { track, getTracks: () => [track], getAudioTracks: () => [track] };
}

test("a delayed mic switch cannot reopen recording after discard or review", async () => {
  for (const stop of ["end", "stopMic"]) {
    const { page, devices } = microphonePage();
    const current = fakeStream();
    devices.getUserMedia = async () => current;
    await page.openMic();
    const next = fakeStream();
    const pending = Promise.withResolvers();
    devices.getUserMedia = () => pending.promise;
    const switching = page.openMic();
    page[stop]();
    pending.resolve(next);
    await switching;
    assert.equal(page.current(), undefined);
    assert.equal(current.track.readyState, "ended");
    assert.equal(next.track.readyState, "ended");
  }
});

test("the newest microphone request wins even if enumeration fails", async () => {
  const { page, devices } = microphonePage();
  devices.enumerateDevices = async () => { throw new Error("Unavailable"); };
  const first = fakeStream(), second = fakeStream();
  const pending = Promise.withResolvers();
  devices.getUserMedia = () => pending.promise;
  const stale = page.openMic();
  devices.getUserMedia = async () => second;
  await page.openMic();
  pending.resolve(first);
  await stale;
  assert.equal(page.current(), second);
  assert.equal(first.track.readyState, "ended");
  assert.equal(second.track.readyState, "live");
  page.end();
  assert.equal(second.track.readyState, "ended");
});
