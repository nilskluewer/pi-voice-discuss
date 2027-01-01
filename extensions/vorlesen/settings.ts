import type { Routing } from "./audio.ts";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

export const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
export const configPath = join(agentDir, "pi-voice-discuss.json");
const legacyConfigPath = join(agentDir, "pi-read-aloud.json");
export const models = ["gemini-3.8-flash-lite-tts", "gemini-3.8-flash-tts"] as const;
export const apiLiveModels = ["gemini-live-1", "gemini-4-live", "gemini-3.8-live"] as const;
export const cloudLiveModel = "gemini-3.8-live";
export const voices = ["Sulafat", "Kore", "Charon", "Aoede", "Puck", "Zephyr"] as const;
export const livePresets = {
	Achernar: "Soft",
	Achird: "Friendly",
	Algenib: "Gravelly",
	Algieba: "Smooth",
	Alnilam: "Firm",
	Aoede: "Breezy",
	Autonoe: "Bright",
	Callirrhoe: "Easy-going",
	Charon: "Informative",
	Despina: "Smooth",
	Enceladus: "Breathy",
	Erinome: "Clear",
	Fenrir: "Excitable",
	Gacrux: "Mature",
	Iapetus: "Clear",
	Kore: "Firm",
	Laomedeia: "Upbeat",
	Leda: "Youthful",
	Orus: "Firm",
	Puck: "Upbeat",
	Pulcherrima: "Forward",
	Rasalgethi: "Informative",
	Sadachbia: "Lively",
	Sadaltager: "Knowledgeable",
	Schedar: "Even",
	Sulafat: "Warm",
	Umbriel: "Easy-going",
	Vindemiatrix: "Gentle",
	Zephyr: "Bright",
	Zubenelgenubi: "Casual",
} as const;

export const locations = ["eu", "us", "global"] as const;
export type CloudLocation = (typeof locations)[number];
export type Provider = "api" | "cloud";
type LiveModel = (typeof apiLiveModels)[number];
// Live language tables differ from read-aloud TTS and from each other.
// https://ai.google.dev/gemini-api/docs/live-guide#supported-languages
// https://docs.cloud.google.com/gemini/platform/models/live-api/configure-language-voice
export const apiLanguages = "de-DE en-US en-GB de en en-AU en-IN en-NG en-SG af ak sq am ar hy as az eu be bn bs bg my ca ceb zh-Hans zh-Hant hr cs da nl et fo fil fi fr gl ka el gu ha he hi hu is id ga it ja kn kk km rw ko ku ky lo lv lt mk ms ml mt mi mr mn ne no nb or om ps fa pl pt-BR pt-PT pa qu ro rm ru sr sd si sk sl so st es sw sv tg ta te th tn tr tk uk ur uz vi cy fy wo yo zu".split(" ");
export const cloudLanguages = "de-DE en-US en-IN ar-EG bn-BD nl-NL fr-FR hi-IN id-ID it-IT ja-JP ko-KR mr-IN pl-PL pt-BR ro-RO ru-RU es-US ta-IN te-IN th-TH tr-TR uk-UA vi-VN af sq am hy az eu be bg my ca ceb cmn hr cs da et fil fi gl ka el gu ht he hu is jv kn kok lo la lv lt lb mk mai mg ms ml mn ne nb nn or ps fa pa sr sd si sk sl sw sv ur".split(" ");
export const liveRates = [1, 0.8, 0.9, 1.1, 1.2, 1.25, 1.5];
export const silenceOptions = [300, 500, 750, 1000, 1500, 2000];
export const paddingOptions = [20, 100, 200, 300, 500];
export const speechStyles = ["Warm", "Calm", "Upbeat", "Matter-of-fact", "Expressive"] as const;
export type LiveSpeech = {
	language?: string;
	transcriptionLanguage?: string;
	style?: (typeof speechStyles)[number];
	paddingMs?: number;
	speed?: number;
	silenceMs?: number;
	startSensitivity?: "LOW" | "HIGH";
	endSensitivity?: "LOW" | "HIGH";
};
type VoiceSettings = {
	liveSpeech?: LiveSpeech;
	model: (typeof models)[number];
	voice: (typeof voices)[number];
	liveVoices?: Partial<Record<LiveModel, string>>;
};
export type ApiProfile = VoiceSettings & { auth: "shared" | "env" | "file"; liveModel?: (typeof apiLiveModels)[number] };
export type CloudAuth = { method: "adc" } | { method: "impersonation"; email: string } | { method: "service-account"; path: string };
export type CloudProfile = VoiceSettings & { auth: CloudAuth; project: string; location: CloudLocation };
export type LiveProfile = ApiProfile | CloudProfile;

export function liveModel(profile: LiveProfile) {
	return "project" in profile ? cloudLiveModel : profile.liveModel ?? apiLiveModels[0];
}

export function liveVoice(profile: LiveProfile) {
	return profile.liveVoices?.[liveModel(profile)] ?? profile.voice;
}

export function validVoiceId(value: unknown): value is string {
	return typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value);
}

export type Settings = { version: 1; provider: Provider; speed: number; devices?: Routing; api?: ApiProfile; cloud?: CloudProfile };

export function projectId(value: unknown): string {
	if (typeof value !== "string" || !/^(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|\d{6,20})$/.test(value)) {
		throw new Error("Enter a valid Google Cloud project ID or project number.");
	}
	return value;
}

export function serviceAccountEmail(value: unknown): string {
	if (typeof value !== "string" || !/^[a-z0-9][a-z0-9._-]*@[a-z0-9.-]+\.gserviceaccount\.com$/i.test(value)) {
		throw new Error("Enter a service account email ending in .gserviceaccount.com.");
	}
	return value;
}

export function credentialPath(value: unknown): string {
	if (typeof value !== "string" || !isAbsolute(value) || /[\0\r\n]/.test(value)) {
		throw new Error("Enter an absolute path to the service account JSON file.");
	}
	return value;
}

function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a settings object.");
	return value as Record<string, unknown>;
}

function option<const T extends readonly string[]>(value: unknown, values: T): T[number] {
	if (typeof value !== "string" || !values.includes(value)) throw new Error("Unsupported settings value.");
	return value as T[number];
}

function voiceSettings(profile: Record<string, unknown>, languages: string[]): VoiceSettings {
	const result: VoiceSettings = { model: option(profile.model, models), voice: option(profile.voice, voices) };
	if (profile.liveSpeech !== undefined) {
		const data = object(profile.liveSpeech);
		const speech: LiveSpeech = {};
		if (data.language !== undefined) speech.language = option(data.language, languages);
		if (data.transcriptionLanguage !== undefined) speech.transcriptionLanguage = option(data.transcriptionLanguage, languages);
		if (data.style !== undefined) speech.style = option(data.style, speechStyles);
		for (const key of ["startSensitivity", "endSensitivity"] as const) {
			if (data[key] !== undefined) speech[key] = option(data[key], ["LOW", "HIGH"]);
		}
		const ranges = { speed: liveRates, silenceMs: silenceOptions, paddingMs: paddingOptions };
		for (const key of ["speed", "silenceMs", "paddingMs"] as const) {
			const value = data[key];
			if (value === undefined) continue;
			if (typeof value !== "number" || !ranges[key].includes(value)) {
				throw new Error("Unsupported Live speech setting.");
			}
			speech[key] = value;
		}
		result.liveSpeech = speech;
	}
	if (profile.liveVoices !== undefined) {
		const saved = object(profile.liveVoices);
		result.liveVoices = {};
		for (const [key, voice] of Object.entries(saved)) {
			const model = option(key, apiLiveModels);
			if (!validVoiceId(voice) || (model === cloudLiveModel && !Object.hasOwn(livePresets, voice))) {
				throw new Error("Unsupported Live voice.");
			}
			result.liveVoices[model] = voice;
		}
	}
	return result;
}

export function parseSettings(value: unknown): Settings {
	const data = object(value);
	const { speed } = data;
	if (data.version !== 1 || typeof speed !== "number" || !Number.isFinite(speed) || speed < 0.75 || speed > 2.5) {
		throw new Error("Unsupported settings version or speed.");
	}
	const provider = option(data.provider, ["api", "cloud"]);
	const settings: Settings = { version: 1, provider, speed };
	if (data.devices !== undefined) {
		const devices = object(data.devices);
		for (const kind of ["input", "output"] as const) {
			if (devices[kind] === undefined) continue;
			const { id, name } = object(devices[kind]);
			if (typeof id !== "string" || !id || typeof name !== "string" || !name || /[\x00-\x1f]/.test(id + name)) {
				throw new Error("Invalid audio device.");
			}
			(settings.devices ??= {})[kind] = { id, name };
		}
	}
	if (data.api !== undefined) {
		const api = object(data.api);
		settings.api = { ...voiceSettings(api, apiLanguages), auth: option(api.auth, ["shared", "env", "file"]) };
		if (api.liveModel !== undefined) settings.api.liveModel = option(api.liveModel, apiLiveModels);
	}
	if (data.cloud !== undefined) {
		const cloud = object(data.cloud);
		if (cloud.liveModel !== undefined) option(cloud.liveModel, [cloudLiveModel]);
		const auth = object(cloud.auth);
		const method = option(auth.method, ["adc", "impersonation", "service-account"]);
		settings.cloud = {
			...voiceSettings(cloud, cloudLanguages),
			project: projectId(cloud.project),
			location: option(cloud.location, locations),
			auth: method === "impersonation" ? { method, email: serviceAccountEmail(auth.email) }
				: method === "service-account" ? { method, path: credentialPath(auth.path) } : { method },
		};
	}
	if (!settings[provider]) throw new Error("The selected provider is not configured.");
	return settings;
}

export async function loadSettings(path = configPath): Promise<Settings | undefined> {
	try {
		return parseSettings(JSON.parse(await readFile(path, "utf8")));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			return path === configPath ? loadSettings(legacyConfigPath) : undefined;
		}
		throw new Error(`Could not read ${path}. Fix or move the file before setting up Pi Voice Discuss.`);
	}
}

export async function saveSettings(settings: Settings, path = configPath) {
	const data = JSON.stringify(parseSettings(settings), null, 2) + "\n";
	await mkdir(dirname(path), { recursive: true });
	const temp = `${path}.${randomUUID()}.tmp`;
	try {
		await writeFile(temp, data, { mode: 0o600, flag: "wx" });
		await rename(temp, path);
	} finally {
		await rm(temp, { force: true }).catch(() => {});
	}
}
