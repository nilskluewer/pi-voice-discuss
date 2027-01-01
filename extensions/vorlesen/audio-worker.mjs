// Standalone Node process. Do not rely on Pi's TypeScript loader here.
let mic, output;
let closed = false, muted = false, writing = false;
const queue = [];
let queuedBytes = 0;
const maxBytes = 120 * 24_000 * 2;
const block = 1_920; // 40 ms of mono PCM16 at 24 kHz. Bound the tail on interruption.

function stop(error) {
	if (closed) return;
	closed = true;
	if (error && process.connected) process.send({ error }, () => { if (process.connected) process.disconnect(); });
	mic?.close();
	output?.close();
}

function play() {
	if (closed || writing || !queue.length) return;
	const pcm = queue.shift();
	queuedBytes -= pcm.length;
	writing = true;
	output(pcm, err => {
		writing = false;
		if (err) stop("Audio playback failed. Check the selected output device.");
		else setImmediate(play);
	});
}

process.on("disconnect", () => stop());
process.on("message", data => {
	if (closed) return;
	if (data === "mute" || data === "unmute") muted = data === "mute";
	if (data === "clear") {
		queue.length = 0;
		queuedBytes = 0;
	}
	if (!Buffer.isBuffer(data)) return;
	if (queuedBytes + data.length > maxBytes) return stop("Audio playback fell too far behind.");
	for (let i = 0; i < data.length; i += block) queue.push(data.subarray(i, i + block));
	queuedBytes += data.length;
	play();
});

let device = "audio dependencies";
try {
	const [{ default: capture }, { default: playAudio }] = await Promise.all([import("@audio/mic"), import("@audio/speaker")]);
	// Never silently fall back to a silent device or a system recording command.
	const backend = process.argv[2] === "--test-null" ? "null" : "miniaudio";
	const format = { backend, channels: 1, bitDepth: 16, bufferSize: 40 };
	if (!closed && process.connected) {
		const route = backend === "null" ? {} : JSON.parse(process.argv[2] ?? "{}");
		device = "audio output";
		output = process.platform === "win32" && route.output
			? (await import("./windows-output.mjs")).windowsOutput(route.output)
			: playAudio({ ...format, sampleRate: 24_000, device: route.output });
		device = "microphone";
		mic = capture({ ...format, sampleRate: 16_000, backlog: 500, device: route.input });
		for await (const pcm of mic) {
			if (closed || !process.connected) break;
			// Pi can close the IPC pipe while a microphone write is in flight.
			// Handle the write error here instead of emitting an uncaught error.
			if (!muted && !process.send(Buffer.from(pcm), err => { if (err) stop(); })) {
				stop("Microphone stream stalled. Restart the discussion.");
				break;
			}
		}
		if (!closed) stop("Microphone disconnected. Check the selected input device.");
	}
} catch (error) {
	const hint = device === "microphone" ? "Check microphone access for desktop apps." : "Check the output device and reinstall with npm optional dependencies enabled.";
	stop(`Cannot open ${device}. ${hint} ${error.message}`);
}
