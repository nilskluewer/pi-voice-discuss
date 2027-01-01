import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { listDevices, startNativeAudio, type Devices, type Routing } from "./audio.ts";
import { pcmRmsLevel, type NativeAudio } from "./audio-macos.ts";
import { chooseSpeech, DiscussionMenu } from "./discussion-menu.ts";
import { LivePlayback } from "./live-playback.ts";
import { formatTranscript, type TranscriptTurn } from "./discussion.ts";
import { connectLive, type DiscussionMaterial, type LiveConnection } from "./live.ts";
import { liveModel, type LiveProfile } from "./settings.ts";

const maxDurationMs = 10 * 60_000;
const speakingHoldMs = 450;

export interface OverlayDiscussionOptions {
	profile: LiveProfile;
	reply: DiscussionMaterial;
	connect?: typeof connectLive;
	startAudio?: typeof startNativeAudio;
	listAudio?: typeof listDevices;
	devices?: Routing;
	onDevices?: (devices: Routing) => void;
	onProfile?: (profile: LiveProfile) => void;
	signal?: AbortSignal;
}

export interface OverlayDiscussionResult {
	transcript?: string;
	seconds: number;
	usd: number;
	error?: string;
}

function isKey(data: string, char: string): boolean {
	if (data === char || data === char.toUpperCase()) return true;
	const code = char.charCodeAt(0);
	// Kitty keyboard protocol CSI u forms for unmodified letter/space (e.g. \x1b[109u or \x1b[109;1u)
	return data === `\x1b[${code}u` || data === `\x1b[${code};1u`;
}

function cleanText(text: string): string {
	return text.replace(/[\r\t]+/g, " ").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

function fitPlain(text: string, maxCols: number): string {
	if (maxCols <= 0) return "";
	const chars = Array.from(cleanText(text).replace(/[\n\x80-\x9f]/g, " "));
	if (chars.length <= maxCols) return chars.join("");
	if (maxCols === 1) return "…";
	return chars.slice(0, maxCols - 1).join("") + "…";
}

export function wrapPlain(text: string, maxCols: number): string[] {
	if (maxCols <= 1) return [fitPlain(text, Math.max(1, maxCols))];
	const result: string[] = [];
	for (const paragraph of cleanText(text).split("\n")) {
		const words = paragraph.trim().split(/\s+/).filter(Boolean);
		if (words.length === 0) continue;
		let line = "";
		for (const word of words) {
			const wordChars = Array.from(word);
			if (!line) {
				if (wordChars.length <= maxCols) {
					line = word;
				} else {
					for (let i = 0; i < wordChars.length; i += maxCols) {
						const slice = wordChars.slice(i, i + maxCols).join("");
						if (i + maxCols < wordChars.length) result.push(slice);
						else line = slice;
					}
				}
			} else if (Array.from(line).length + 1 + wordChars.length <= maxCols) {
				line += " " + word;
			} else {
				result.push(line);
				if (wordChars.length <= maxCols) {
					line = word;
				} else {
					line = "";
					for (let i = 0; i < wordChars.length; i += maxCols) {
						const slice = wordChars.slice(i, i + maxCols).join("");
						if (i + maxCols < wordChars.length) result.push(slice);
						else line = slice;
					}
				}
			}
		}
		if (line) result.push(line);
	}
	return result.length > 0 ? result : [""];
}

const waveChars = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"] as const;
const waveWidth = 16;

export function waveMeter(samples: readonly number[], muted: boolean): string {
	if (muted) return "─".repeat(samples.length);
	return samples.map(value => {
		const curved = value <= 0 ? 0 : Math.pow(Math.min(1, value), 0.65);
		const index = Math.min(waveChars.length - 1, Math.round(curved * (waveChars.length - 1)));
		return waveChars[index]!;
	}).join("");
}

function formatDuration(seconds: number): string {
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export async function runOverlayDiscussion(
	ctx: ExtensionContext,
	{ profile, reply, signal, connect = connectLive, startAudio = startNativeAudio, listAudio = listDevices, devices = {}, onDevices, onProfile }: OverlayDiscussionOptions,
): Promise<OverlayDiscussionResult> {
	return ctx.ui.custom<OverlayDiscussionResult>(
		(tui, theme, keybindings, done) => {
			let phase: "unavailable" | "starting" | "connecting" | "live" | "draining" | "review" | "error" = "starting";
			const route: Routing = { ...devices };
			let saved = devices;
			let deviceError: string | undefined;
			let picker: DiscussionMenu | undefined;
			let notice: string | undefined;
			let noticeUntil = 0;
			let generation = 0;
			let errorText: string | undefined;
			let acknowledged = false;
			let deviceName = route.input?.name ?? "System default";
			let aecActive = false;
			let aecSupported = false;
			let headphones = false;
			let muted = false;
			const wave = new Array<number>(waveWidth).fill(0);
			let usd = 0;
			let startedAt = 0;
			let speakingUntil = 0;
			let closed = false;
			let scrollOffset = 0; // 0 = follow bottom
			const turns: TranscriptTurn[] = [];
			let audio: NativeAudio | undefined;
			let live: LiveConnection | undefined;
			const playback = new LivePlayback(pcm => audio?.sendAudio(pcm));
			let tick: NodeJS.Timeout | undefined;
			let limit: NodeJS.Timeout | undefined;
			let signalReady: (() => void) | undefined;

			const recordTranscript = (role: "user" | "model", text: string) => {
				if (!text) return;
				const speaker: TranscriptTurn["role"] = role === "user" ? "user" : "assistant";
				const last = turns.at(-1);
				if (last?.role === speaker) {
					last.text += text;
				} else if (text.trim()) {
					turns.push({ role: speaker, text: text.trimStart() });
				}
			};

			const redraw = () => {
				if (!closed) tui.requestRender();
			};

			const stopAudio = () => {
				generation++;
				playback.clear();
				signalReady?.();
				audio?.close();
				audio = undefined;
			};

			const stop = () => {
				stopAudio();
				picker?.cancel();
				picker = undefined;
				clearInterval(tick);
				clearTimeout(limit);
				live?.close();
				live = undefined;
			};

			const dispose = () => {
				if (closed) return;
				closed = true;
				signal?.removeEventListener("abort", cancel);
				stop();
			};

			const cancel = () => finish(false);
			const finish = (deliver: boolean, error?: string) => {
				if (closed) return;
				dispose();
				const seconds = startedAt ? Math.round((Date.now() - startedAt) / 1000) : 0;
				const transcript = deliver && turns.some(turn => turn.role === "user")
					? formatTranscript(turns) || undefined
					: undefined;
				done({ transcript, seconds, usd, error });
			};

			const fail = (message: string) => {
				if (closed || phase === "error") return;
				phase = "error";
				errorText = message;
				stop();
				redraw();
			};

			const review = async () => {
				if (!live || closed || phase !== "live") return;
				phase = "draining";
				stopAudio();
				redraw();
				acknowledged = await live.finishInput();
				if (closed || errorText) return;
				live.close();
				live = undefined;
				if (!turns.some(turn => turn.role === "user")) {
					finish(false, "No transcribed user speech. Nothing sent to Pi.");
					return;
				}
				phase = "review";
				scrollOffset = 0;
				clearInterval(tick);
				redraw();
			};

			signal?.addEventListener("abort", cancel, { once: true });
			tick = setInterval(() => {
				if (!closed && (startedAt > 0 || speakingUntil > 0)) redraw();
			}, 250);

			const closePicker = (restart = false) => {
				picker?.cancel();
				picker = undefined;
				if (restart || phase === "starting") void start();
				redraw();
			};

			const choose = async (kind: keyof Devices | "voice") => {
				// Don't let an old microphone connect while the initial selection is open.
				if (phase === "starting") stopAudio();
				const menu = new DiscussionMenu(kind === "input" ? "Choose input" : kind === "output" ? "Choose output" : "Voice settings", redraw);
				picker = menu;
				redraw();
				if (kind === "voice") {
					try {
						const next = await chooseSpeech(menu, profile, live ? "live" : "starting");
						if (picker !== menu) return;
						if (next) {
							const speedChanged = next.liveSpeech?.speed !== profile.liveSpeech?.speed;
							profile = next;
							onProfile?.(next);
							notice = speedChanged ? `Playback speed: ${next.liveSpeech?.speed ?? 1}×` : live ? "Applies next discussion" : "Voice settings updated";
						}
					} catch (error) {
						if (picker !== menu) return;
						notice = error instanceof Error ? error.message : "Could not load voices.";
					}
					noticeUntil = Date.now() + 4000;
					closePicker();
					return;
				}

				const items = [{ name: "System default", id: "", default: false }];
				let scanNotice: string | undefined;
				try {
					const devices = await listAudio();
					for (const item of devices[kind]) items.push({ ...item, default: !!item.default });
					if (items.length === 1) scanNotice = "No named devices found";
				} catch {
					scanNotice = "Device scan failed";
				}
				if (picker !== menu) return;
				const index = await menu.pick(menu.title, items.map(d => d.name + (d.default ? " (default)" : "")),
					items.findIndex(d => d.id === route[kind]?.id), scanNotice);
				if (picker !== menu || index === undefined) return;
				const selected = items[index]!;
				const changed = (route[kind]?.id ?? "") !== selected.id;
				route[kind] = selected.id ? { id: selected.id, name: selected.name } : undefined;
				closePicker(changed || phase === "unavailable");
			};

			const start = async () => {
				stopAudio();
				const current = generation;
				const stale = () => closed || generation !== current;
				phase = "starting";
				deviceError = undefined;
				const unavailable = (message: string) => {
					if (stale()) return;
					if (phase === "connecting") return fail(message);
					stopAudio();
					phase = "unavailable";
					deviceError = message;
					redraw();
				};
				deviceName = route.input?.name ?? "System default";
				aecSupported = aecActive = false;
				wave.fill(0);
				redraw();
				const audioReady = new Promise<void>(resolve => { signalReady = resolve; });
				try {
					const nativeAudio = await startAudio({
						ready: info => {
							if (stale()) return;
							signalReady?.();
							deviceName = info.device;
							aecActive = info.aec;
							if (info.aec) aecSupported = true;
							if (phase === "starting") phase = "connecting";
							redraw();
						},
						mic: pcm => {
							if (stale() || picker || phase !== "live") return;
							const half = Math.floor(pcm.length / 4) * 2;
							const slices = muted ? [0, 0] : [
								pcmRmsLevel(pcm.subarray(0, half)),
								pcmRmsLevel(pcm.subarray(half)),
							];
							for (const sample of slices) {
								wave.shift();
								wave.push(sample);
							}
							if (!muted) live?.sendAudio(pcm);
							redraw();
						},
						error: unavailable,
						closed: error => unavailable(error || "Audio helper stopped."),
					}, { headphones, ...route });
					if (stale()) {
						nativeAudio.close();
						return;
					}
					audio = nativeAudio;
					// No session material leaves Pi until both local audio devices are ready.
					const micTimer = setTimeout(() => unavailable("No microphone signal. Check mute, permissions and the selected devices."), 20_000);
					await audioReady;
					clearTimeout(micTimer);
					if (stale()) return;
					if (route.input?.id !== saved.input?.id || route.output?.id !== saved.output?.id) {
						saved = { ...route };
						onDevices?.(saved);
					}
					if (muted) audio.setMuted(true);
					if (live) {
						phase = "live";
						redraw();
						return;
					}
					const connection = await connect(profile, reply, {
						ready: () => {
							if (closed || errorText) return;
							phase = "live";
							startedAt = Date.now();
							limit = setTimeout(() => fail("The 10-minute limit was reached."), maxDurationMs);
							redraw();
						},
						audio: pcm => {
							if (closed || phase !== "live") return;
							speakingUntil = Date.now() + speakingHoldMs;
							playback.push(pcm, profile.liveSpeech?.speed);
							redraw();
						},
						turnComplete: () => {
							if (closed) return;
							playback.finish();
							audio?.flush();
						},
						interrupted: () => {
							if (closed) return;
							speakingUntil = 0;
							playback.clear();
							audio?.clear();
							redraw();
						},
						transcript: (role, text) => {
							if (closed || phase === "review") return;
							recordTranscript(role, text);
							redraw();
						},
						cost: value => {
							if (closed) return;
							usd += value;
							redraw();
						},
						closed: error => {
							if (closed) return;
							fail(error || "Gemini Live disconnected.");
						},
					});
					if (closed || errorText) {
						connection.close();
						return;
					}
					live = connection;
				} catch (error) {
					unavailable(error instanceof Error ? error.message : "Could not start voice discussion.");
				}
			};

			if (signal?.aborted) queueMicrotask(cancel);
			else void start();

			return {
				dispose,
				render(width: number): string[] {
					const boxWidth = Math.max(32, width);
					const inner = boxWidth - 4; // "│ " + content + " │"
					const border = (s: string) => theme.fg("border", s);

					const elapsed = startedAt ? formatDuration(Math.floor((Date.now() - startedAt) / 1000)) : "0:00";
					const metaPlain = ` ${elapsed} · ~$${usd.toFixed(3)} `;
					const metaLen = Array.from(metaPlain).length;
					const titleFit = fitPlain(` Pi Voice Discuss · ${"project" in profile ? "Cloud" : "Developer API"} · ${liveModel(profile)} `, Math.max(1, boxWidth - 3 - metaLen));
					const ruleLen = Math.max(0, boxWidth - 3 - Array.from(titleFit).length - metaLen);
					const topLine = border("╭─")
						+ theme.fg("accent", titleFit)
						+ border("─".repeat(ruleLen))
						+ theme.fg("dim", metaPlain)
						+ border("╮");

					const row = (plainLen: number, styled: string) => {
						const pad = Math.max(0, inner - plainLen);
						return border("│ ") + styled + " ".repeat(pad) + border(" │");
					};
					const divider = border("├" + "─".repeat(boxWidth - 2) + "┤");
					const bottomLine = border("╰" + "─".repeat(boxWidth - 2) + "╯");

					// Status row
					const speaking = phase === "live" && Date.now() < speakingUntil;
					const statusLabel = picker ? picker.title
						: phase === "unavailable" ? "Audio unavailable"
						: phase === "draining" ? "Finishing transcript…"
						: phase === "review" ? (acknowledged ? "Check transcript" : "Check last words")
						: phase === "starting" ? "Starting audio…"
						: phase === "connecting" ? "Connecting to Gemini Live…"
							: phase === "error" ? "Error"
								: muted ? "Muted"
									: speaking ? "Speaking"
										: "Listening";
					const dot = phase === "error" ? "▲"
						: phase === "live" ? (muted ? "◯" : speaking ? "◉" : "●")
							: "◌";
					const statusColor = phase === "error" ? "error"
						: phase === "live" ? (muted ? "warning" : speaking ? "accent" : "success")
							: "dim";

					const meterPlain = picker || phase === "unavailable" ? "" : waveMeter(wave, muted || phase !== "live");
					const leftStatusPlain = fitPlain(`${dot} ${statusLabel}`, Math.max(8, inner - meterPlain.length - 1));
					const gap1 = Math.max(1, inner - Array.from(leftStatusPlain).length - meterPlain.length);
					const waveActive = !muted && phase === "live" && wave.some(v => v > 0.02);
					const statusRow = row(
						Array.from(leftStatusPlain).length + gap1 + meterPlain.length,
						theme.fg(statusColor, leftStatusPlain) + " ".repeat(gap1) + theme.fg(waveActive ? "accent" : "dim", meterPlain),
					);

					const modeLabel = aecActive ? "Speakers (AEC)" : "Headphones recommended";
					const ctxLabel = typeof reply !== "string" && reply.turnCount
						? ` · Context: ${reply.turnCount} ${reply.turnCount === 1 ? "turn" : "turns"} (${((reply.chars ?? reply.latest.length) / 1000).toFixed(1)}k)`
						: "";
					const outputName = route.output?.name ?? (inner < 46 ? "OS" : "System default");
					const prefix = inner < 46 ? "In: " : "Mic: ";
					const separator = inner < 46 ? " · Out: " : " · Output: ";
					const available = inner - separator.length - prefix.length;
					const micWidth = Math.max(Math.floor(available / 2), available - Array.from(outputName).length);
					const mic = fitPlain(deviceName, micWidth);
					const deviceLine = `${prefix}${mic}${separator}${fitPlain(outputName, available - Array.from(mic).length)}`;
					let deviceInfo = deviceLine;
					for (const suffix of [` · ${modeLabel}`, ctxLabel]) {
						if (Array.from(deviceInfo + suffix).length <= inner) deviceInfo += suffix;
					}
					const infoPlain = fitPlain(picker ? (picker.notice ?? (live ? "Mic paused during selection" : "Select an option"))
						: notice && Date.now() < noticeUntil && phase === "live" ? notice
						: phase === "review"
						? (acknowledged ? "Microphone off. Check the transcript before sending." : "Last words may be missing. Check before sending.")
						: phase === "error" ? "Microphone off." : deviceInfo, inner);
					const infoRow = row(Array.from(infoPlain).length, theme.fg("dim", infoPlain));

					// Transcript area
					const transcriptLines: Array<{ plainLen: number; styled: string }> = [];
					if (picker) {
						const items = picker.items.length ? picker.items : [picker.notice ? "No matches · Backspace to edit" : "Loading…"];
						items.forEach((item, index) => {
							const selected = index === picker?.index;
							const label = fitPlain(`${selected ? "›" : " "} ${index + 1}. ${item}`, inner);
							transcriptLines.push({ plainLen: Array.from(label).length, styled: theme.fg(selected ? "accent" : "muted", label) });
						});
					} else if (deviceError || errorText) {
						for (const l of wrapPlain(deviceError ?? errorText!, inner)) {
							const f = fitPlain(l, inner);
							transcriptLines.push({ plainLen: Array.from(f).length, styled: theme.fg("error", f) });
						}
					} else if (turns.length === 0) {
						const hint = phase === "live"
							? "Listening… speak naturally, or press Enter to review."
							: phase === "starting" && (process.platform !== "darwin" || route.input || route.output)
								? "Checking microphone locally. If this stays open, unmute and say hello. Wait for Listening before asking your question."
								: "Opening audio devices and connecting to Gemini Live…";
						for (const l of wrapPlain(hint, inner)) {
							const f = fitPlain(l, inner);
							transcriptLines.push({ plainLen: Array.from(f).length, styled: theme.fg("muted", f) });
						}
					} else {
						for (let idx = 0; idx < turns.length; idx++) {
							const turn = turns[idx]!;
							const label = `${turn.role}:`;
							transcriptLines.push({
								plainLen: label.length,
								styled: theme.fg(turn.role === "user" ? "accent" : "muted", label),
							});
							for (const l of wrapPlain(turn.text, Math.max(8, inner - 2))) {
								const indented = fitPlain(`  ${l}`, inner);
								transcriptLines.push({
									plainLen: Array.from(indented).length,
									styled: indented,
								});
							}
							if (idx < turns.length - 1) {
								transcriptLines.push({ plainLen: 0, styled: "" });
							}
						}
					}

					// Pi clips overlays to maxHeight. Keep the controls visible on short terminals.
					const bodyHeight = Math.max(1, Math.min(12, Math.floor((tui.terminal?.rows ?? 26) * 0.75) - 7));
					const maxScroll = Math.max(0, transcriptLines.length - bodyHeight);
					if (!picker && scrollOffset > maxScroll) scrollOffset = maxScroll;
					const endIdx = picker ? Math.min(transcriptLines.length, Math.max(bodyHeight, picker.index + 1))
						: Math.max(0, transcriptLines.length - scrollOffset);
					const startIdx = Math.max(0, endIdx - bodyHeight);
					const visible = transcriptLines.slice(startIdx, endIdx);
					const bodyRows: string[] = [];
					for (const item of visible) bodyRows.push(row(item.plainLen, item.styled));
					while (bodyRows.length < bodyHeight) bodyRows.push(row(0, ""));

					// Footer hint row
					const mute = muted ? "Unmute" : "Mute";
					const aec = aecSupported ? `  h AEC: ${aecActive ? "on" : "off"}` : "";
					const choices = "i Choose input  o Choose output  v Voice";
					const full = `Enter Review  Esc Discard  m ${mute}  ${choices}${aec}`;
					const compact = `Enter Review  Esc Discard  m ${mute}  i In  o Out  v Voice${aec}`;
					const short = `↵ Review Esc m ${mute} i In o Out v Voice${aecSupported ? " h AEC" : ""}`;
					const minimal = `↵ Esc m ${mute} i In o Out v Voice${aecSupported ? " h" : ""}`;
					const footerText = picker ? "↑/↓ Move   Enter Select   Esc Back"
						: phase === "error" ? "Enter / Esc Close"
						: phase === "review" ? "Enter Send to Pi   Esc Discard"
						: phase === "starting" || phase === "unavailable" ? (inner >= 53 ? `Esc Discard  ${choices}` : "Esc Discard  i In  o Out  v Voice")
						: phase !== "live" ? "Esc Discard"
						: [full, compact, short].find(text => text.length <= inner) ?? minimal;
					const footerPlain = fitPlain(footerText, inner);
					const footerRow = row(Array.from(footerPlain).length, theme.fg("dim", footerPlain));
					return [topLine, statusRow, infoRow, divider, ...bodyRows, divider, footerRow, bottomLine];
				},

				handleInput(data: string): void {
					if (closed) return;
					if (picker) {
						if (keybindings.matches(data, "tui.select.cancel")) closePicker();
						else if (keybindings.matches(data, "tui.select.up")) picker.move(-1);
						else if (keybindings.matches(data, "tui.select.down")) picker.move(1);
						else if (keybindings.matches(data, "tui.select.pageUp")) picker.move(-6);
						else if (keybindings.matches(data, "tui.select.pageDown")) picker.move(6);
						else if (keybindings.matches(data, "tui.select.confirm")) picker.confirm();
						else picker.filterInput(data);
						return;
					}
					if (phase === "starting" || phase === "unavailable" || phase === "live") {
						if (isKey(data, "v")) return void choose("voice");
						if (isKey(data, "i")) return void choose("input");
						if (isKey(data, "o")) return void choose("output");
					}
					if (keybindings.matches(data, "tui.select.confirm")) {
						if (phase === "review") finish(true);
						else if (phase === "unavailable") finish(false, deviceError);
						else if (phase === "error") finish(false, errorText);
						else if (phase === "live") void review().catch(() => fail("Could not finalize the transcript."));
						return;
					}
					if (keybindings.matches(data, "tui.select.cancel")) {
						finish(false, errorText);
						return;
					}
					if (keybindings.matches(data, "tui.select.up")) {
						scrollOffset += 1;
						redraw();
						return;
					}
					if (keybindings.matches(data, "tui.select.down")) {
						scrollOffset = Math.max(0, scrollOffset - 1);
						redraw();
						return;
					}
					if (keybindings.matches(data, "tui.select.pageUp")) {
						scrollOffset += 6;
						redraw();
						return;
					}
					if (keybindings.matches(data, "tui.select.pageDown")) {
						scrollOffset = Math.max(0, scrollOffset - 6);
						redraw();
						return;
					}
					if (phase === "live" && (isKey(data, "m") || isKey(data, " "))) {
						muted = !muted;
						if (muted) wave.fill(0);
						audio?.setMuted(muted);
						redraw();
						return;
					}
					if (phase === "live" && aecSupported && isKey(data, "h")) {
						headphones = !headphones;
						audio?.setHeadphones(headphones);
						redraw();
					}
				},

				invalidate(): void {},
			};
		},
		{
			overlay: true,
			overlayOptions: {
				anchor: "center",
				width: "78%",
				minWidth: 48,
				maxHeight: "75%",
			},
			blocked: { kind: "question", message: "Voice discussion" },
		},
	);
}
