import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { execFile, fork } from "node:child_process";
import { basename } from "node:path";
import { startMacAudio, type AudioHandlers, type NativeAudio } from "./audio-macos.ts";
import { sanitizedEnv } from "./player.ts";

export interface AudioDevice { id: string; name: string; default?: boolean }
export type Devices = Record<"input" | "output", AudioDevice[]>;
export type Routing = Partial<Record<keyof Devices, AudioDevice>>;
const node = /^node(?:\.exe)?$/i.test(basename(process.execPath)) ? process.execPath : "node";

export async function listDevices(): Promise<Devices> {
	const script = fileURLToPath(new URL("./audio-devices.mjs", import.meta.url));
	const { stdout } = await promisify(execFile)(node, [script], {
		env: sanitizedEnv(), windowsHide: true, timeout: 5000,
	});
	return JSON.parse(stdout);
}

export async function startNativeAudio(handlers: AudioHandlers, options: Routing & { headphones?: boolean } = {}): Promise<NativeAudio> {
	if (process.platform === "darwin" && !options.input && !options.output) return startMacAudio(handlers, options);
	return startDeviceAudio(handlers, fork, options);
}

// Keep native device initialization, blocking drivers and their failure modes out
// of Pi. Only PCM and audio controls cross this pipe, never the chat or API key.
export function startDeviceAudio(handlers: AudioHandlers, spawnWorker = fork, route: Routing = {}): NativeAudio {
	const args = route.input || route.output ? [JSON.stringify({ input: route.input?.id, output: route.output?.id })] : [];
	const child = spawnWorker(new URL("./audio-worker.mjs", import.meta.url), args, {
		execPath: node,
		execArgv: [],
		env: sanitizedEnv(),
		serialization: "advanced",
		stdio: ["ignore", "ignore", "ignore", "ipc"],
	});
	let closed = false;
	let muted = false;
	let ready = false;
	const close = () => {
		if (closed) return;
		closed = true;
		if (child.connected) child.disconnect();
		const timeout = setTimeout(() => child.kill(), 500);
		timeout.unref();
		child.once("exit", () => clearTimeout(timeout));
	};
	const failed = (message: string) => {
		if (closed) return;
		close();
		handlers.error(message);
	};
	child.once("error", err => failed(`Could not run the audio helper: ${err.message}`));
	child.once("exit", () => {
		if (closed) return;
		closed = true;
		handlers.closed("Audio helper stopped. Check your default microphone and speakers.");
	});
	child.on("message", (data: Buffer | { error: string }) => {
		if (closed) return;
		if (Buffer.isBuffer(data)) {
			if (muted) return;
			if (!ready) {
				// Some drivers supply endless zeroes when no input device is available.
				// Do not connect or forward the local microphone check to Gemini.
				if (!data.some(byte => byte !== 0)) return;
				ready = true;
				handlers.ready({ device: route.input?.name ?? "System default", aec: false });
				return;
			}
			handlers.mic(data);
		} else failed(data.error);
	});
	const send = (data: Buffer | string) => {
		if (!closed && child.connected) child.send(data, err => {
			if (err) failed("Could not communicate with the audio helper.");
		});
	};
	return {
		sendAudio: send,
		clear: () => send("clear"),
		// The output is continuously drained. There is no separate end-of-turn buffer.
		flush() {},
		setMuted: value => { muted = value; send(value ? "mute" : "unmute"); },
		setHeadphones() {}, // Echo cancellation controls are only exposed when supported.
		close,
	};
}
