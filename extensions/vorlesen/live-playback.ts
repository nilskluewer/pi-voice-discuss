import { Stretch } from "@soundtouchjs/core";

// Gemini returns mono PCM16LE at 24 kHz. Change only local playback tempo,
// never the voice's pitch, microphone samples or Gemini session parameters.
export class LivePlayback {
	private stretch?: Stretch;
	private remaining = 0;
	private readonly send: (pcm: Buffer) => void;

	constructor(send: (pcm: Buffer) => void) {
		this.send = send;
	}

	push(pcm: Buffer, speed = 1) {
		if (this.stretch && this.stretch.tempo !== speed) this.finish();
		if (speed === 1) return this.send(pcm);
		if (!this.stretch) {
			this.stretch = new Stretch({ sampleRate: 24000, createBuffers: true });
			this.stretch.tempo = speed;
		}
		const frames = Math.floor(pcm.length / 2);
		this.remaining += frames / speed;
		// SoundTouch expects interleaved stereo frames.
		const stereo = new Float32Array(frames * 2);
		for (let i = 0; i < frames; i++) stereo[i * 2] = stereo[i * 2 + 1] = pcm.readInt16LE(i * 2) / 32768;
		this.stretch.inputBuffer!.putSamples(stereo);
		this.drain(this.stretch);
	}

	private drain(stretch: Stretch) {
		stretch.process();
		const out = stretch.outputBuffer!;
		const frames = Math.min(out.frameCount, Math.round(this.remaining));
		if (frames <= 0) return;
		const stereo = new Float32Array(frames * 2);
		out.extract(stereo, 0, frames);
		out.receive(frames);
		this.remaining -= frames;
		const pcm = Buffer.allocUnsafe(frames * 2);
		for (let i = 0; i < frames; i++) {
			pcm.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(stereo[i * 2]! * 32768))), i * 2);
		}
		this.send(pcm);
	}

	finish() {
		if (!this.stretch) return;
		// Complete the last overlap window but don't play the zero padding.
		this.stretch.inputBuffer!.putSamples(new Float32Array(this.stretch.inputChunkSize * 4));
		this.drain(this.stretch);
		this.clear();
	}

	clear() {
		this.stretch = undefined;
		this.remaining = 0;
	}
}
