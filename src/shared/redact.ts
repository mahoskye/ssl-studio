// Shared secret redaction for Output logs, error toasts, stderr streams,
// Problems copy actions, and Health Markdown reports (AGENTS.md public hygiene).

const REDACTED = "[REDACTED]";
const PEM_BEGIN_PREFIX = "-----BEGIN ";
const PEM_END_PREFIX = "-----END ";
const PEM_KEY_MARKER = "PRIVATE KEY-----";
const PEM_MAX_LABEL_CHARS = 48;
const PEM_MARKER_WINDOW = PEM_MAX_LABEL_CHARS + PEM_KEY_MARKER.length;
const PEM_HEADER_LABEL_RE = /^[A-Z0-9 ]*$/;
const PEM_BODY_LINE_RE = /^[A-Za-z0-9+/=]+$/;
const PEM_LOG_LEVEL_WORDS =
	"error|err|warn|warning|info|debug|fatal|trace|panic|exception|notice|stderr|stdout|fail|failed";
const PEM_LOG_LINE_PREFIX_RE = new RegExp(`^(?:(?:${PEM_LOG_LEVEL_WORDS}):|\\[(?:${PEM_LOG_LEVEL_WORDS})\\])`, "i");
// RFC-1421 / RFC-4880 armored headers (supports empty values like `Comment:`, empty-first-line RFC-822 folding like `DEK-Info:\n\t...`, tab LWSP, & excludes log-level prefixes; strictly O(N)).
const PEM_META_LINE_RE = new RegExp(`^(?!(?:${PEM_LOG_LEVEL_WORDS}):)[A-Za-z][A-Za-z0-9_-]*:(?:$|[^\\r\\n])`, "i");
const PEM_FOLDED_HEADER_RE = /^[ \t]+\S/;

const URL_USERINFO_RE = /([a-zA-Z][a-zA-Z0-9+.-]{0,20}:\/\/)([^/\s:@]{0,256}:)([^/\s@]{1,512})@/g;
const URL_TOKEN_USER_RE = /([a-zA-Z][a-zA-Z0-9+.-]{0,20}:\/\/)(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|glpat-[A-Za-z0-9_-]+)@/g;
// Single-pass LL(1) JSON string matcher: handles escaped quotes `\"` AND truncated trailing `\` at EOF/EOL cleanly with zero backtracking.
const JSON_SECRET_RE =
	/("(?:authorization|proxy-authorization|x-api-key|api[-_]?key|x-auth-token|x-access-token|access[-_]?token|refresh[-_]?token|client[-_]?secret|auth[-_]?token|token|bearer|password|passwd|pwd|secret|private[-_]?key|opencode[-_]?password|opencode[-_]?server[-_]?password|apiKey|accessToken|refreshToken|clientSecret|authToken|privateKey)"\s*:\s*")((?:\\(?:[^\r\n]|$|(?=[\r\n]))|[^"\\\r\n])+)("|$|(?=[\r\n]))/gi;
const AUTH_HEADER_RE =
	/((?:proxy-)?authorization["']?\s*[:=]\s*["']?(?:bearer|basic|token|apikey|api-key|digest)\s+["']?)([^\s'",;)}\]]+)/gi;
const SECRET_KV_RE =
	/(\b(?:x-api-key|api[-_]?key|x-auth-token|x-access-token|access[-_]?token|refresh[-_]?token|client[-_]?secret|opencode[-_]?password|opencode[-_]?server[-_]?password|openai_api_key|anthropic_api_key|github_token|gh_token|azure_openai_api_key)["']?\s*[:=]\s*["']?)([^\s'",;)}\]&]+)/gi;
const QUERY_SECRET_RE = /([?&](?:api[-_]?key|access[-_]?token|auth[-_]?token|token|password|passwd|pwd|secret|client[-_]?secret|sig|signature)=)([^&#\s"']+)/gi;
const PROVIDER_TOKEN_RE =
	/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]+)?)\b/g;

function encodeBase64Utf8(value: string): string | null {
	try {
		if (typeof Buffer !== "undefined") return Buffer.from(value, "utf8").toString("base64");
		if (typeof btoa === "function") return btoa(unescape(encodeURIComponent(value)));
	} catch {
		// Fall through if encoding is unavailable.
	}
	return null;
}

function replaceAllLiteral(text: string, needle: string, replacement: string): string {
	if (!needle || !text.includes(needle)) return text;
	return text.split(needle).join(replacement);
}

function replaceAllCaseInsensitive(text: string, needle: string, replacement: string): string {
	if (!needle || needle.length < 4 || text.length < needle.length) return text;
	const lowerText = text.toLowerCase();
	const lowerNeedle = needle.toLowerCase();
	if (lowerText.length !== text.length) {
		return lowerText.includes(lowerNeedle) ? lowerText.split(lowerNeedle).join(replacement) : text;
	}
	let idx = lowerText.indexOf(lowerNeedle, 0);
	if (idx < 0) return text;
	let out = "";
	let pos = 0;
	while (idx >= 0) {
		out += text.slice(pos, idx) + replacement;
		pos = idx + lowerNeedle.length;
		idx = lowerText.indexOf(lowerNeedle, pos);
	}
	return out + text.slice(pos);
}

function expandSecretNeedles(extraSecrets?: readonly string[]): string[] {
	if (!extraSecrets?.length) return [];
	const needles = new Set<string>();
	for (const raw of extraSecrets) {
		if (typeof raw !== "string" || raw.length < 4) continue;
		needles.add(raw);
		try {
			const encoded = encodeURIComponent(raw);
			if (encoded.length >= 4) needles.add(encoded);
		} catch {
			// Ignore unencodable surrogates.
		}
		for (const pair of [`:${raw}`, `opencode:${raw}`]) {
			const b64 = encodeBase64Utf8(pair);
			if (b64 && b64.length >= 6) needles.add(b64);
		}
	}
	// Replace longer needles first so encoded/Basic forms aren't partially masked before exact match.
	return [...needles].sort((a, b) => b.length - a.length);
}

/** Case-insensitively scrubs explicit runtime secrets (used after URL case-folding like `new URL().hostname`/`protocol`). */
export function redactExtraSecretsCaseInsensitive(text: string, extraSecrets?: readonly string[]): string {
	if (!text || !extraSecrets?.length) return text;
	let out = text;
	for (const needle of expandSecretNeedles(extraSecrets)) {
		out = replaceAllCaseInsensitive(out, needle, REDACTED);
	}
	return out;
}

/** Matches `prefix + <0..48 [A-Z0-9 ]> + PRIVATE KEY-----` at `idx` in strictly O(1) time (max 64 chars inspected). */
function matchPemTagAt(text: string, idx: number, prefix: string): { label: string; end: number } | null {
	if (!text.startsWith(prefix, idx)) return null;
	const labelStart = idx + prefix.length;
	const window = text.slice(labelStart, labelStart + PEM_MARKER_WINDOW);
	const relMarker = window.indexOf(PEM_KEY_MARKER);
	if (relMarker < 0 || relMarker > PEM_MAX_LABEL_CHARS) return null;
	const label = window.slice(0, relMarker);
	if (!PEM_HEADER_LABEL_RE.test(label)) return null;
	return { label, end: labelStart + relMarker + PEM_KEY_MARKER.length };
}

/** True when a line contains a valid `-----BEGIN ... PRIVATE KEY-----` header (strictly O(N)). */
export function isPemPrivateKeyBegin(line: string): boolean {
	if (!line.includes("PRIVATE KEY")) return false;
	let pos = 0;
	while (pos < line.length) {
		const beginIdx = line.indexOf(PEM_BEGIN_PREFIX, pos);
		if (beginIdx < 0) return false;
		if (matchPemTagAt(line, beginIdx, PEM_BEGIN_PREFIX)) return true;
		pos = beginIdx + PEM_BEGIN_PREFIX.length;
	}
	return false;
}

/** True when a line contains a valid `-----END ... PRIVATE KEY-----` footer (strictly O(N)). */
export function isPemPrivateKeyEnd(line: string): boolean {
	if (!line.includes("PRIVATE KEY")) return false;
	let pos = 0;
	while (pos < line.length) {
		const endIdx = line.indexOf(PEM_END_PREFIX, pos);
		if (endIdx < 0) return false;
		if (matchPemTagAt(line, endIdx, PEM_END_PREFIX)) return true;
		pos = endIdx + PEM_END_PREFIX.length;
	}
	return false;
}

function hasValidPemMarker(line: string): boolean {
	return isPemPrivateKeyBegin(line) || isPemPrivateKeyEnd(line);
}

export type PemStreamPhase = "none" | "header" | "meta-header" | "after-header-blank" | "body";

/**
 * Stateful line-by-line PEM private-key stream filter (strictly O(N)):
 * shares the same RFC-1421/RFC-822 phase invariant as `scrubPemPrivateKeys()`
 * (`header` -> `meta-header` -> `after-header-blank` -> `body`), supporting empty/folded
 * headers, multi-blank separators, single-line `BEGIN ... END ... BEGIN`, and mid-line `END`
 * markers without leaking key bytes or swallowing post-key error logs.
 */
export function filterStreamedPemLinePhase(
	line: string,
	phase: PemStreamPhase,
	allowBlankExit = true,
	isLineStart = true,
): { output: string | null; nextPhase: PemStreamPhase; consumedEnd: number } {
	const trimmed = line.trim();
	const hasMarker = line.includes("PRIVATE KEY") && hasValidPemMarker(line);
	if (phase === "none" && !hasMarker) {
		return { output: trimmed ? line : null, nextPhase: "none", consumedEnd: 0 };
	}
	if (phase !== "none" && !hasMarker) {
		if (!allowBlankExit) {
			// Mid-line continuation/tail of an already-started oversized line (`isLineStart === false`): never mutate phase.
			if (!isLineStart) return { output: null, nextPhase: phase, consumedEnd: 0 };
			// Column-0 oversized log-level line (`Error:`, `[ERROR]`, etc.) exits any open PEM phase cleanly.
			if (trimmed && PEM_LOG_LINE_PREFIX_RE.test(trimmed)) {
				return { output: line, nextPhase: "none", consumedEnd: 0 };
			}
			// Column-0 incomplete >16 KiB head: never exit PEM, but advance phase monotonically when Base64 or meta header is seen.
			if (trimmed && PEM_BODY_LINE_RE.test(trimmed)) {
				if (
					phase === "header" ||
					phase === "after-header-blank" ||
					(phase === "meta-header" && !PEM_META_LINE_RE.test(trimmed) && !PEM_FOLDED_HEADER_RE.test(line))
				) {
					return { output: null, nextPhase: "body", consumedEnd: 0 };
				}
			}
			if (phase === "header" && trimmed && PEM_META_LINE_RE.test(trimmed)) {
				return { output: null, nextPhase: "meta-header", consumedEnd: 0 };
			}
			return { output: null, nextPhase: phase, consumedEnd: 0 };
		}
		if (phase === "header") {
			if (!trimmed) return { output: null, nextPhase: "after-header-blank", consumedEnd: 0 };
			if (PEM_LOG_LINE_PREFIX_RE.test(trimmed)) return { output: line, nextPhase: "none", consumedEnd: 0 };
			if (PEM_META_LINE_RE.test(trimmed)) return { output: null, nextPhase: "meta-header", consumedEnd: 0 };
			return { output: null, nextPhase: "body", consumedEnd: 0 };
		}
		if (phase === "meta-header") {
			if (!trimmed) return { output: null, nextPhase: "after-header-blank", consumedEnd: 0 };
			if (PEM_LOG_LINE_PREFIX_RE.test(trimmed)) return { output: line, nextPhase: "none", consumedEnd: 0 };
			if (PEM_META_LINE_RE.test(trimmed) || PEM_FOLDED_HEADER_RE.test(line)) {
				return { output: null, nextPhase: "meta-header", consumedEnd: 0 };
			}
			return { output: null, nextPhase: "body", consumedEnd: 0 };
		}
		if (phase === "after-header-blank") {
			if (!trimmed) return { output: null, nextPhase: "after-header-blank", consumedEnd: 0 };
			if (PEM_BODY_LINE_RE.test(trimmed)) return { output: null, nextPhase: "body", consumedEnd: 0 };
			// Non-PEM log line after header blank line(s): exit PEM and emit the normal log line.
			return { output: line, nextPhase: "none", consumedEnd: 0 };
		}
		// phase === "body": log-level error line or blank line after body lines exits an unclosed PEM block.
		if (PEM_LOG_LINE_PREFIX_RE.test(trimmed)) return { output: line, nextPhase: "none", consumedEnd: 0 };
		return { output: null, nextPhase: trimmed ? "body" : "none", consumedEnd: 0 };
	}

	let curPhase: PemStreamPhase = phase;
	let out = "";
	let pos = 0;
	let consumedEnd = 0;
	let openEmitted = phase !== "none";
	let nextBegin = line.indexOf(PEM_BEGIN_PREFIX, 0);
	let nextEnd = line.indexOf(PEM_END_PREFIX, 0);
	while (pos < line.length) {
		if (nextBegin >= 0 && nextBegin < pos) nextBegin = line.indexOf(PEM_BEGIN_PREFIX, pos);
		if (nextEnd >= 0 && nextEnd < pos) nextEnd = line.indexOf(PEM_END_PREFIX, pos);
		if (nextBegin < 0 && nextEnd < 0) {
			if (curPhase === "none") out += line.slice(pos);
			break;
		}
		const pickBegin = nextBegin >= 0 && (nextEnd < 0 || nextBegin <= nextEnd);
		const idx = pickBegin ? nextBegin : nextEnd;
		const prefix = pickBegin ? PEM_BEGIN_PREFIX : PEM_END_PREFIX;
		const tag = matchPemTagAt(line, idx, prefix);
		if (!tag) {
			if (curPhase === "none") out += line.slice(pos, idx + prefix.length);
			pos = idx + prefix.length;
			continue;
		}
		if (pickBegin) {
			if (curPhase === "none") out += line.slice(pos, idx);
			if (!openEmitted) {
				out += "[REDACTED PRIVATE KEY]";
				openEmitted = true;
			}
			curPhase = "header";
			pos = tag.end;
			consumedEnd = tag.end;
		} else {
			if (curPhase === "none") out += line.slice(pos, idx);
			curPhase = "none";
			openEmitted = false;
			pos = tag.end;
			consumedEnd = tag.end;
		}
	}
	return { output: out.trim() ? out : null, nextPhase: curPhase, consumedEnd };
}

/**
 * Stateful line-by-line PEM private-key stream filter (strictly O(N)):
 * handles multi-line blocks, `BEGIN ... END ... BEGIN` on a single line, and
 * raw key body prefixes before a mid-line `END` marker without leaking key bytes.
 */
export function filterStreamedPemLine(
	line: string,
	currentlyInPem: boolean,
	allowBlankExit = true,
): { output: string | null; nextInPem: boolean } {
	const res = filterStreamedPemLinePhase(line, currentlyInPem ? "body" : "none", allowBlankExit);
	return { output: res.output, nextInPem: res.nextPhase !== "none" };
}

/**
 * Strictly linear-time O(N) PEM private key scrubber (zero regex backtracking):
 * pre-indexes valid `END ... PRIVATE KEY-----` positions in a single pass, removes
 * complete blocks, and redacts truncated/unclosed PEM key bodies monotonically.
 */
export function scrubPemPrivateKeys(text: string): string {
	if (!text.includes("PRIVATE KEY")) return text;

	// Single O(N) pre-index of all valid END markers by label so BEGIN->END matching is amortized O(1).
	const endIndex = new Map<string, { offsets: number[]; cursor: number }>();
	if (text.includes(PEM_END_PREFIX)) {
		let p = 0;
		while (p < text.length) {
			const idx = text.indexOf(PEM_END_PREFIX, p);
			if (idx < 0) break;
			const tag = matchPemTagAt(text, idx, PEM_END_PREFIX);
			if (tag) {
				let bucket = endIndex.get(tag.label);
				if (!bucket) {
					bucket = { offsets: [], cursor: 0 };
					endIndex.set(tag.label, bucket);
				}
				bucket.offsets.push(idx);
				p = tag.end;
			} else {
				p = idx + PEM_END_PREFIX.length;
			}
		}
	}

	const findNextEnd = (label: string, from: number): number => {
		const bucket = endIndex.get(label);
		if (!bucket) return -1;
		while (bucket.cursor < bucket.offsets.length && bucket.offsets[bucket.cursor]! < from) {
			bucket.cursor++;
		}
		return bucket.cursor < bucket.offsets.length ? bucket.offsets[bucket.cursor]! : -1;
	};

	let out = "";
	let pos = 0;
	let cachedNl = -2;
	let nextMidBegin = 0;
	while (pos < text.length) {
		const beginIdx = text.indexOf(PEM_BEGIN_PREFIX, pos);
		if (beginIdx < 0) {
			out += text.slice(pos);
			break;
		}
		const tag = matchPemTagAt(text, beginIdx, PEM_BEGIN_PREFIX);
		if (!tag) {
			out += text.slice(pos, beginIdx + PEM_BEGIN_PREFIX.length);
			pos = beginIdx + PEM_BEGIN_PREFIX.length;
			continue;
		}
		let headerEnd = tag.end;
		const endMarkerLen = PEM_END_PREFIX.length + tag.label.length + PEM_KEY_MARKER.length;
		const endIdx = findNextEnd(tag.label, headerEnd);
		out += text.slice(pos, beginIdx);
		out += "[REDACTED PRIVATE KEY]";
		if (endIdx >= 0) {
			pos = endIdx + endMarkerLen;
			continue;
		}
		// Unclosed/truncated PEM block: advance monotonically across any adjacent BEGIN headers,
		// RFC-1421 meta headers (including the mandatory blank line before Base64), and Base64 body lines.
		let k = headerEnd;
		let sawBody = false;
		let sawMeta = false;
		unclosedScan: while (k < text.length) {
			if (text.startsWith(PEM_BEGIN_PREFIX, k)) {
				const adj = matchPemTagAt(text, k, PEM_BEGIN_PREFIX);
				if (adj) {
					if (findNextEnd(adj.label, adj.end) >= 0) break;
					headerEnd = adj.end;
					sawBody = false;
					sawMeta = false;
					k = adj.end;
					continue;
				}
			}
			if (cachedNl !== -1 && cachedNl < k) cachedNl = text.indexOf("\n", k);
			const nl = cachedNl;
			const segEnd = nl < 0 ? text.length : nl;
			if (nextMidBegin >= 0 && nextMidBegin < k) nextMidBegin = text.indexOf(PEM_BEGIN_PREFIX, k);
			while (nextMidBegin >= 0 && nextMidBegin < segEnd) {
				const midTag = matchPemTagAt(text, nextMidBegin, PEM_BEGIN_PREFIX);
				if (midTag) {
					const rawPrefix = text.slice(k, nextMidBegin);
					const prefixText = rawPrefix.trim();
					if (
						k === headerEnd ||
						!prefixText ||
						PEM_BODY_LINE_RE.test(prefixText) ||
						(!sawBody && PEM_META_LINE_RE.test(prefixText)) ||
						(!sawBody && sawMeta && !PEM_LOG_LINE_PREFIX_RE.test(prefixText) && PEM_FOLDED_HEADER_RE.test(rawPrefix))
					) {
						k = nextMidBegin;
						continue unclosedScan;
					}
					break unclosedScan;
				}
				nextMidBegin = text.indexOf(PEM_BEGIN_PREFIX, nextMidBegin + PEM_BEGIN_PREFIX.length);
			}
			const rawLine = text.slice(k, segEnd).replace(/\r$/, "");
			const seg = rawLine.trim();
			if (!seg) {
				if (k === headerEnd && nl >= 0) {
					k = nl + 1;
					continue;
				}
				// RFC-1421 encrypted PEM places a blank line between Proc-Type/DEK-Info headers and the Base64 body.
				if (!sawBody && nl >= 0) {
					let peek = nl + 1;
					while (peek < text.length) {
						const pNl = text.indexOf("\n", peek);
						const pEnd = pNl < 0 ? text.length : pNl;
						const pSeg = text.slice(peek, pEnd).replace(/\r$/, "").trim();
						if (!pSeg) {
							if (pNl < 0) break unclosedScan;
							peek = pNl + 1;
							continue;
						}
						if (PEM_BODY_LINE_RE.test(pSeg)) {
							sawBody = true;
							sawMeta = false;
							k = peek;
							continue unclosedScan;
						}
						if (text.startsWith(PEM_BEGIN_PREFIX, peek) && matchPemTagAt(text, peek, PEM_BEGIN_PREFIX) !== null) {
							k = peek;
							continue unclosedScan;
						}
						// Handle Base64 key material glued directly to a second `-----BEGIN ... PRIVATE KEY-----` on the first post-blank line.
						if (pSeg.includes(PEM_BEGIN_PREFIX) && pSeg.includes("PRIVATE KEY")) {
							let scan = peek;
							while (scan < pEnd) {
								const midIdx = text.indexOf(PEM_BEGIN_PREFIX, scan);
								if (midIdx < 0 || midIdx >= pEnd) break;
								if (matchPemTagAt(text, midIdx, PEM_BEGIN_PREFIX) !== null) {
									const gluedPrefix = text.slice(peek, midIdx).trim();
									if (!gluedPrefix || PEM_BODY_LINE_RE.test(gluedPrefix)) {
										k = midIdx;
										continue unclosedScan;
									}
									break;
								}
								scan = midIdx + PEM_BEGIN_PREFIX.length;
							}
						}
						break unclosedScan;
					}
				}
				break;
			}
			if (k === headerEnd) {
				k = nl < 0 ? text.length : nl + 1;
				continue;
			}
			if (PEM_LOG_LINE_PREFIX_RE.test(seg)) {
				break;
			}
			if (!sawBody && (PEM_META_LINE_RE.test(seg) || (sawMeta && PEM_FOLDED_HEADER_RE.test(rawLine)))) {
				sawMeta = true;
				k = nl < 0 ? text.length : nl + 1;
				continue;
			}
			if (PEM_BODY_LINE_RE.test(seg)) {
				sawBody = true;
				sawMeta = false;
				k = nl < 0 ? text.length : nl + 1;
				continue;
			}
			break;
		}
		// Preserve the line break before any surviving post-PEM line so batch output never glues onto `[REDACTED PRIVATE KEY]`.
		if (k > headerEnd && k < text.length && text[k - 1] === "\n") {
			pos = k - 1 > headerEnd && text[k - 2] === "\r" ? k - 2 : k - 1;
		} else {
			pos = k;
		}
	}
	return out;
}

/**
 * Scrubs URL credentials, HTTP authorization headers, JSON secret fields, secret query parameters,
 * provider API tokens/JWTs, PEM keys, and any explicit runtime secrets from diagnostic/log/clipboard
 * strings. Strictly linear-time O(N) and idempotent.
 */
export function redactSecrets(text: string, extraSecrets?: readonly string[]): string {
	if (!text) return text;
	let out = text;

	if (extraSecrets?.length) {
		for (const needle of expandSecretNeedles(extraSecrets)) {
			out = replaceAllLiteral(out, needle, REDACTED);
		}
	}

	if (out.includes("PRIVATE KEY")) {
		out = scrubPemPrivateKeys(out);
	}

	if (out.includes("://") && out.includes("@")) {
		out = out.replace(URL_USERINFO_RE, (m, scheme: string, user: string, pass: string) =>
			pass === REDACTED ? m : `${scheme}${user}${REDACTED}@`,
		);
		out = out.replace(URL_TOKEN_USER_RE, `$1${REDACTED}@`);
	}
	if (out.includes('"') && out.includes(":")) {
		out = out.replace(JSON_SECRET_RE, (m, prefix: string, val: string, suffix: string) =>
			val === REDACTED ? m : `${prefix}${REDACTED}${suffix}`,
		);
	}
	if (out.includes(":") || out.includes("=")) {
		out = out.replace(AUTH_HEADER_RE, (m, prefix: string, val: string) =>
			val === REDACTED || val.startsWith("[REDACTED") ? m : `${prefix}${REDACTED}`,
		);
		out = out.replace(SECRET_KV_RE, (m, prefix: string, val: string) =>
			val === REDACTED || val.startsWith("[REDACTED") ? m : `${prefix}${REDACTED}`,
		);
	}
	if (out.includes("=")) {
		out = out.replace(QUERY_SECRET_RE, (m, prefix: string, val: string) =>
			val === REDACTED || val.startsWith("[REDACTED") ? m : `${prefix}${REDACTED}`,
		);
	}
	out = out.replace(PROVIDER_TOKEN_RE, REDACTED);

	return out;
}
