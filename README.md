# Pi Voice Discuss

[![npm version](https://img.shields.io/npm/v/@nilskluewer/pi-voice-discuss?style=for-the-badge)](https://www.npmjs.com/package/@nilskluewer/pi-voice-discuss)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg?style=for-the-badge)](https://opensource.org/licenses/MIT)

Talk through a [Pi](https://pi.dev) reply with Gemini Live in the Pi terminal. Run `/discuss` to hear a short summary, ask questions and decide what to change. **Enter** stops the microphone for review. **Enter** again adds the conversation to Pi as one user message. **Esc** discards it.

Pi Voice Discuss was previously **Pi Read Aloud**. It still reads replies aloud, now sentence by sentence while Pi is writing.

## Install

```sh
pi install npm:@nilskluewer/pi-voice-discuss
```

**Upgrading from Pi Read Aloud?** First run `pi remove npm:@nilskluewer/pi-read-aloud` if you installed the old npm package. If you installed from the old GitHub repository, remove that install before switching to [pi-voice-discuss](https://github.com/nilskluewer/pi-voice-discuss). Move any standalone `vorlesen` extension out of Pi's extensions directory. Your existing `~/.pi/agent/pi-read-aloud.json` and `vorlesen.key` still work.

Requires Node.js 22.19+ and an interactive Pi terminal with `agent_settled` support. Discussions start with the system defaults unless you have chosen other devices. Pi saves the selected microphone and output by ID after a successful audio check, including across restarts. Choosing **System default** clears that override. This does not change OS defaults or read-aloud playback.

- **Windows x64** · Allow microphone access for desktop apps in Windows settings. Use x64 Node.js and install npm optional dependencies. Headphones are recommended to prevent feedback.
- **macOS** · With both devices set to **System default**, the Swift helper compiles on first use with Apple Command Line Tools and supports echo cancellation. Selecting a specific device uses the Node audio helper instead. Use headphones to avoid feedback.
- **Linux x64 / arm64** · Requires a working local audio device and the platform packages installed by npm. Under WSL the Linux side needs working audio input and output.

On Windows and Linux (and on macOS when a specific device is selected), Pi runs audio drivers in a separate Node process (`@audio/mic`, `@audio/speaker`, and WinMM for named Windows outputs). This helper waits for a non-silent microphone buffer before connecting to Gemini. If the local check stays open, unmute and say hello, then wait for **Listening** before asking a question. The check itself stays local. If no signal arrives within 20 seconds, Pi shows an error.

## Start a discussion

1. Run `/discuss-settings` and choose a provider, credentials and voice. To change providers, select **Switch provider** at the top. The **Voice discussion** and **Read aloud** sections have independent model and voice settings. You don't need to turn on read-aloud to discuss a reply.
2. Run `/discuss` or `/besprechen`, or press **Ctrl+Shift+V**. This starts the microphone check immediately. When audio is ready, Pi connects and shares the discussion context with your provider. No additional confirmation is required.
3. **I** chooses microphone input, **O** chooses speaker output, and **V** opens voice settings. Use **↑/↓** or **Page Up/Down**, **Enter** to select, **Esc** to go back. Microphone transmission pauses inside these menus. A device change briefly interrupts audio but keeps the conversation. If a saved device is missing, choose a replacement explicitly. **M** or **Space** mutes the mic. **↑/↓** scrolls the transcript. On macOS **H** toggles headphone mode when echo cancellation is available.
4. Press **Enter** to stop the microphone and review the transcript. The extension waits up to 2.5 seconds for final input transcription. Check the last words carefully, especially if you see a warning.
5. Press **Enter** again to send both speakers’ turns under `[Voice discussion]`. Pi queues this as a follow-up if busy. **Esc** cancels, including while waiting for the last words. Without transcribed user speech nothing is sent to Pi.

### Voice controls

Use **V** in a discussion, or **Discussion voice** and **Speech controls** in `/discuss-settings` before connecting. Speech settings are saved per provider, independently of read-aloud. Once connected, playback speed changes locally for incoming audio. Other edits apply to the **next discussion**: [Gemini's WebSocket API](https://aistudio.google.com/api-reference/live/bidi-generate-content) sets the configuration at connection time. Pi doesn't restart your call or resend its context to apply them.

| Control | Effect |
| --- | --- |
| Voice | Pick a standard preset, or browse the extended voice library on supported models. |
| Language | Automatic follows the discussion. A specific locale sets speech conditioning and asks Gemini to reply in that language. |
| Playback speed | 0.8×–1.5×. Pi changes the tempo of incoming audio locally with SoundTouch, preserving pitch. This doesn't make Gemini generate faster. |
| Wait after speech | How long to wait before treating a pause as the end of your turn. If Gemini cuts you off, try **1000 ms**. Longer waits also delay replies. |
| Start / end sensitivity | Low start sensitivity triggers less often on noise. Low end sensitivity makes it less likely that a pause ends your turn. |
| Speech look-back | Include audio from just before speech detection to avoid clipping first syllables. |
| Transcription hint | Help recognize your speech independently of the reply language. Keep Automatic if you switch languages. |
| Tone | A style request in the system prompt, not a guaranteed acoustic effect. |

Automatic settings leave the corresponding optional fields out of the request. See Google's [Live capabilities and language tables](https://ai.google.dev/gemini-api/docs/live-guide), [WebSocket fields](https://ai.google.dev/api/live), [Cloud voice and language guide](https://docs.cloud.google.com/gemini/platform/models/live-api/configure-language-voice) and [Cloud guidance on pacing](https://docs.cloud.google.com/gemini/platform/models/live-api/best-practices).

## Providers and models

| Provider | Gemini Live discussion models | Credentials |
| --- | --- | --- |
| [Gemini Developer API](https://ai.google.dev/gemini-api/docs/live-api/get-started-websocket) | `gemini-live-1` (default), `gemini-4-live`, `gemini-3.8-live` | Run `/login` → **Google**, then select **Shared Gemini key** in `/discuss-settings`. No Cloud project setup in Pi is needed. |
| [Google Cloud (Vertex AI)](https://docs.cloud.google.com/gemini/platform/models/gemini/3-8-live) | `gemini-3.8-live` | Choose a project ID or number, a location (`eu`, `us`, `global`) and a Cloud authentication method. |

**Discussion voice:** Each provider remembers a separate voice for each Live model. Until you pick one, your existing voice is preserved. All models offer 30 standard presets. On `gemini-live-1` and `gemini-4-live`, choose **Browse Gemini voice library** to load the extended catalog by accent, including German and English. In long lists, type to filter (for example `German` or `female low`) and use Backspace to edit. This requests voice metadata only. **Preview voice** uses the read-aloud voice, not the Live voice.

**Shared Gemini key:** `GEMINI_API_KEY` takes precedence, followed by an existing Web Search `gemini.key` entry and then Pi’s `google.key` in `~/.pi/agent/auth.json`. Use a literal API key or supply it via the environment; command references are not executed. **Check Gemini API key** tests model catalog access without sending audio or chat. The result stays in the settings row. A successful check does not verify Live or TTS quota. Existing environment-only and legacy file profiles stay pinned until you change Authentication. Keep `auth.json` private.

For Google Cloud, choose Application Default Credentials (for example, `gcloud auth application-default login`), service account impersonation via ADC, or an absolute path to a service account JSON key file. The `eu` and `us` options use their respective multi-region endpoints.

Settings are saved to `~/.pi/agent/pi-voice-discuss.json`. Pi reads the legacy `pi-read-aloud.json` if the new file is absent. Both store credential references, not key contents. Each provider keeps its own profile. The extension never switches providers automatically on authentication, quota or model errors. Availability and charges depend on your project and tier. The running estimate uses uncached list prices, not your actual bill.

### What gets shared

A discussion sends microphone audio and recent session context to the selected provider. Context includes the latest reply (up to 12,000 characters), recent user and assistant turns, summaries and tool names with failure indicators (up to 24,000 characters in total). Tool arguments and raw results are excluded. Text in messages and summaries can still mention paths, commands or sensitive data. Filtering known credentials is best effort. Only share sessions suitable for the selected provider. The overlay uses a snapshot of the last completed reply and its history. If Pi is still working, the unfinished turn and any later replies stay out of the discussion. Start a new discussion to include a newer reply. Discussions stop after 10 minutes. A disconnect or timeout never sends the transcript automatically. Discarding does not undo data already sent to Google.

## Streaming read-aloud

| Command | Effect |
| --- | --- |
| `/read-aloud` or `/vorlesen` | Open the same settings as `/discuss-settings`, including a voice preview. |
| `/read-aloud toggle` or `/vorlesen toggle` | Toggle speech for this session. Enabling it while idle also reads the last finished reply. |
| `/read-aloud 1.25` | Set playback speed (0.75×–2.5×). |
| `/vorlesen tempo` | Show the current speed. |

Both providers support `gemini-3.8-flash-lite-tts` and `gemini-3.8-flash-tts`. Voices: Sulafat, Kore, Charon, Aoede, Puck and Zephyr. Playback uses Windows PowerShell or macOS `afplay`, with best-effort Spotify pause and resume.

Speech starts off in every session. When enabled, it sends cleaned reply chunks to the selected provider as Pi writes, omitting fenced code and link URLs. Developer API TTS requests set `store: false`. Starting another turn stops playback. Changing the active profile turns speech off. Read-aloud and previews stay quiet during a discussion and transcript review. If the extension detects possible credentials, it can delay read-aloud until the reply finishes so it can filter across chunks.

## Development

Run `npm ci --omit=peer` and `npm test`. With Pi installed globally, `npm run smoke` packs and installs the extension in a temporary directory and checks all five commands over Pi RPC. Tests use mock providers and local WebSockets. A real voice session requires microphone access and provider credentials.
