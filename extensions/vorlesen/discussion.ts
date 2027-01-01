export interface TranscriptTurn {
	role: "user" | "assistant";
	text: string;
}

export function formatTranscript(turns: ReadonlyArray<TranscriptTurn>): string {
	return turns
		.map(turn => ({ role: turn.role, text: turn.text.trim() }))
		.filter(turn => turn.text.length > 0)
		.map(turn => `${turn.role}: ${turn.text}`)
		.join("\n");
}
