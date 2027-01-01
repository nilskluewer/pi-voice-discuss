const RE_PEM = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/gi;
const RE_KNOWN_TOKENS = /\b(?:glpat-[\w.-]{10,}|gh[pousr]_[\w]{10,}|AIza[\w-]{20,}|sk-[\w-]{16,}|ya29\.[\w.-]{20,}|xox[baprs]-[\w-]{10,}|eyJ[\w-]{16,}\.eyJ[\w-]{16,}\.[\w-]{10,})/g;
// Match quoted keys and values before Markdown cleanup removes underscores.
const RE_CRED_KV = /\b(?:bearer\s+|(?:api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|token|password|passwd|secret|client_secret|private_key)["']?\s*[:=]\s*)(?:"(?:\\[\s\S]|[^"\\])*(?:"|$)|'(?:\\[\s\S]|[^'\\])*(?:'|$)|[^\s"',;}\]]+)/gi;
const RE_DATA_URI_B64 = /data:[^;\s]+;base64,[A-Za-z0-9+/=]{40,}/g;
const RE_B64_BLOB = /(?<![A-Za-z0-9+/=/-])[A-Za-z0-9+_=]{140,}(?![A-Za-z0-9+/=])/g;

export function redactSecrets(text: string): string {
	if (!text) return "";
	return text
		.replace(RE_PEM, "[REDACTED_PRIVATE_KEY]")
		.replace(RE_CRED_KV, "[REDACTED_CREDENTIAL]")
		.replace(RE_KNOWN_TOKENS, "[REDACTED_TOKEN]")
		.replace(RE_DATA_URI_B64, "[DATA_URI_OMITTED]")
		.replace(RE_B64_BLOB, "[BASE64_OMITTED]");
}
