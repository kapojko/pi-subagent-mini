/**
 * The {{sub…}} snippet grammar — the single source of truth.
 *
 * A complete snippet is {{sub}}, {{sub:<template>}} or
 * {{sub:<template>:<runIdPrefix>}}. The autocomplete layer needs the same
 * grammar in its "partially typed" form ({{, {{s, {{su, {{sub, {{sub:rev… —
 * without the closing "}}", anchored at the cursor). Both regexes below are
 * built from the same keyword and segment character class, so extending the
 * grammar is a change in this one file.
 */

/** The literal keyword every snippet starts with. */
const KEYWORD = "sub";

/** Characters allowed in the <template> and <runIdPrefix> segments. */
const SEGMENT_CHARS = "A-Za-z0-9_-";

/** Complete snippets anywhere in a text: {{sub}}, {{sub:review}}, {{sub:review:20261215-1015}} */
export const SNIPPET_RE = new RegExp(
	String.raw`\{\{${KEYWORD}(?::([${SEGMENT_CHARS}]+))?(?::([${SEGMENT_CHARS}]+))?\}\}`,
	"g",
);

/**
 * A partially typed snippet at the very end of a text (the cursor position):
 * {{, {{s, {{su, {{sub, {{sub:, {{sub:rev… Built from the same KEYWORD and
 * SEGMENT_CHARS: every prefix of the keyword is optional, and the last level
 * may extend into ":<partial segment>".
 */
export const SNIPPET_PREFIX_RE = buildPrefixRegex(KEYWORD, SEGMENT_CHARS);

function escapeChar(char: string): string {
	return char.replace(/[$()*+.?[\\\]^{|}]/g, "\\$&");
}

function buildPrefixRegex(keyword: string, segmentChars: string): RegExp {
	const segmentOpt = `[${segmentChars}]*`;
	let source = String.raw`\{\{`;
	for (const char of keyword) source += `(?:${escapeChar(char)}`;
	// Up to two optional segments, mirroring the full grammar's [:template[:idPrefix]].
	source += `(?:${String.raw`:`}${segmentOpt})?`;
	source += `(?:${String.raw`:`}${segmentOpt})?`;
	for (let i = 0; i < keyword.length; i += 1) source += ")?";
	return new RegExp(`${source}$`);
}
