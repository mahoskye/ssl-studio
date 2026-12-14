// Pure HTTP(S) external URL validator shared by Reference panel and Markdown/reply link handlers.
// Zero DOM or Node imports so unit tests run directly across all OSes.

const URL_CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;
const HTTP_AUTHORITY_RE = /^https?:\/\/([^/?#\s]+)/i;

/**
 * Validates and normalizes an external `http://` or `https://` URL before navigation:
 * - Requires a bounded string free of ASCII/C1 control characters BEFORE WHATWG `URL` parsing
 *   so tab/CR/LF/C0 stripping cannot smuggle `java\tscript:` or embedded line breaks.
 * - Requires an explicit `http://` or `https://` authority without backslashes or embedded
 *   userinfo credentials (`@` in authority, `username`, or `password`).
 * - Returns the normalized `parsed.href`, or `null` when unsafe or malformed.
 */
export function parseSafeHttpUrl(url: unknown, maxLen = 4096): string | null {
	const limit = Number.isFinite(maxLen) ? Math.floor(maxLen) : 4096;
	if (limit <= 0) return null;
	if (typeof url !== "string") return null;
	if (url.length === 0 || url.length > limit) return null;
	if (URL_CONTROL_CHAR_RE.test(url)) return null;
	const trimmed = url.trim();
	if (!trimmed) return null;
	const match = HTTP_AUTHORITY_RE.exec(trimmed);
	if (!match) return null;
	const rawAuthority = match[1]!;
	if (rawAuthority.includes("@") || rawAuthority.includes("\\")) return null;
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
		if (!parsed.hostname || parsed.hostname === "." || parsed.hostname === "..") return null;
		if (parsed.username || parsed.password) return null;
		if (parsed.href.length > limit) return null;
		return parsed.href;
	} catch {
		return null;
	}
}
