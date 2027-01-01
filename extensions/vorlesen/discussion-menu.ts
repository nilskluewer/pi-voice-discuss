import { apiLanguages, cloudLanguages, liveModel, liveRates, liveVoice, paddingOptions, silenceOptions, speechStyles, type LiveProfile, type LiveSpeech } from "./settings.ts";
import { chooseLiveVoice } from "./voices.ts";

// Keep nested selections in the discussion's existing overlay. An async catalog
// response must never reopen the picker after Esc, disposal or a disconnect.
export class DiscussionMenu {
	title: string;
	items: string[] = [];
	index = 0;
	notice?: string;
	private choices: string[] = [];
	private indices: number[] = [];
	private filter = "";
	private settle?: (index: number | undefined) => void;
	private cancelled = false;
	private readonly redraw: () => void;

	constructor(title: string, redraw: () => void) {
		this.title = title;
		this.redraw = redraw;
	}

	pick(title: string, items: string[], index = 0, notice?: string): Promise<number | undefined> {
		if (this.cancelled) return Promise.resolve(undefined);
		this.title = title;
		this.choices = items;
		this.filter = "";
		this.indices = items.map((_, i) => i);
		this.items = items;
		this.index = Math.max(0, index);
		this.notice = notice ?? (items.length >= 10 ? "Type to filter · PgUp/PgDn to scroll" : undefined);
		this.redraw();
		return new Promise(resolve => { this.settle = resolve; });
	}

	filterInput(data: string) {
		if (!this.settle || this.choices.length < 10) return;
		if (data === "\x7f" || data === "\b") this.filter = this.filter.slice(0, -1);
		else if (/^[\p{L}\p{N} ._-]$/u.test(data) && this.filter.length < 50) this.filter += data;
		else return;
		const words = this.filter.trim().toLowerCase().split(/\s+/);
		this.indices = this.choices.flatMap((label, i) => {
			const tokens = label.toLowerCase().split(/[^\p{L}\p{N}._-]+/u);
			return words.every(word => tokens.some(token => token.startsWith(word))) ? [i] : [];
		});
		this.items = this.indices.map(i => this.choices[i]!);
		this.index = 0;
		this.notice = this.filter ? `Filter: ${this.filter} · ${this.items.length} matches` : "Type to filter · PgUp/PgDn to scroll";
		this.redraw();
	}

	move(delta: number) {
		if (!this.items.length) return;
		const size = this.items.length;
		this.index = ((this.index + delta) % size + size) % size;
		this.redraw();
	}

	confirm() {
		if (!this.items.length) return;
		this.settle?.(this.indices[this.index]);
		this.settle = undefined;
		this.items = [];
		this.notice = undefined;
		this.index = 0;
		this.redraw();
	}

	cancel() {
		this.cancelled = true;
		this.settle?.(undefined);
		this.settle = undefined;
	}
}

const languages = new Intl.DisplayNames("en", { type: "language" });
const languageName = (code: string) => `${languages.of(code)} · ${code}`;
const sensitivity = (value?: string) => value === "LOW" ? "Low" : value === "HIGH" ? "High" : "Default";

export async function chooseSpeech(
	menu: Pick<DiscussionMenu, "pick">, profile: LiveProfile, context: "settings" | "starting" | "live",
): Promise<LiveProfile | undefined> {
	const speech: LiveSpeech = { ...profile.liveSpeech };
	const labels = {
		voice: `Voice: ${liveVoice(profile)}`,
		language: `Language: ${speech.language ? languageName(speech.language) : "Automatic"}`,
		speed: `Playback speed: ${speech.speed ?? 1}×`,
		silenceMs: `Wait after speech: ${speech.silenceMs ? `${speech.silenceMs} ms` : "Default"}`,
		startSensitivity: `Speech start sensitivity: ${sensitivity(speech.startSensitivity)}`,
		endSensitivity: `Speech end sensitivity: ${sensitivity(speech.endSensitivity)}`,
		paddingMs: `Speech look-back: ${speech.paddingMs ? `${speech.paddingMs} ms` : "Default"}`,
		transcriptionLanguage: `Transcription hint: ${speech.transcriptionLanguage ? languageName(speech.transcriptionLanguage) : "Automatic"}`,
		style: `Tone (prompt): ${speech.style ?? "Default"}`,
	};
	const keys = (Object.keys(labels) as Array<keyof typeof labels>).filter(key => context !== "settings" || key !== "voice");
	const row = await menu.pick("Voice settings", keys.map(key => labels[key]), 0,
		context === "live" ? "Mic paused · Speed now, other changes next discussion" : "Changes apply when audio starts");
	if (row === undefined) return;
	const key = keys[row]!;
	if (key === "voice") {
		const voice = await chooseLiveVoice({ select: async (title, items) => {
			const index = await menu.pick(title, items);
			return index === undefined ? undefined : items[index];
		} }, profile);
		if (!voice) return;
		return { ...profile, liveVoices: { ...profile.liveVoices, [liveModel(profile)]: voice } };
	}
	if (key === "language" || key === "transcriptionLanguage") {
		const codes = "project" in profile ? cloudLanguages : apiLanguages;
		const options = ["Automatic", ...codes.map(languageName)];
		const index = await menu.pick(key === "language" ? "Reply language" : "Transcription language hint", options, codes.indexOf(speech[key] ?? "") + 1);
		if (index === undefined) return;
		speech[key] = codes[index - 1];
	} else if (key === "speed") {
		const index = await menu.pick("Local playback speed", liveRates.map(rate => `${rate}×`), liveRates.indexOf(speech.speed ?? 1), "Preserves pitch · Does not affect read-aloud");
		if (index === undefined) return;
		speech.speed = liveRates[index];
	} else if (key === "silenceMs" || key === "paddingMs") {
		const options = key === "silenceMs" ? silenceOptions : paddingOptions;
		const index = await menu.pick(key === "silenceMs" ? "Wait after speech" : "Speech look-back",
			["Default", ...options.map(ms => `${ms} ms`)], options.indexOf(speech[key] ?? 0) + 1,
			key === "silenceMs" ? "Longer waits allow pauses. Try 750–1000 ms." : "Includes audio before speech detection to keep first syllables");
		if (index === undefined) return;
		speech[key] = options[index - 1];
	} else if (key === "style") {
		const options = ["Default", ...speechStyles];
		const index = await menu.pick("Tone (prompt)", options, options.indexOf(speech.style ?? "Default"), "A style request, not a guaranteed voice effect");
		if (index === undefined) return;
		speech.style = speechStyles[index - 1];
	} else {
		const values = [undefined, "LOW", "HIGH"] as const;
		const index = await menu.pick(key === "startSensitivity" ? "Speech start" : "Speech end", values.map(sensitivity), values.indexOf(speech[key]), key === "startSensitivity" ? "Low ignores more background noise" : "Low is less likely to cut you off");
		if (index === undefined) return;
		speech[key] = values[index];
	}
	return { ...profile, liveSpeech: speech };
}
