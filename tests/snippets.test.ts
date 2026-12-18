/**
 * Tests for the shared snippet grammar (extensions/subagent-mini/snippets.ts).
 * Run: npm test
 */
import test from "node:test";
import assert from "node:assert/strict";
import { SNIPPET_PREFIX_RE, SNIPPET_RE } from "../extensions/subagent-mini/snippets.ts";

test("SNIPPET_RE: the three snippet forms, with capture groups", () => {
	const text = "a {{sub}} b {{sub:review}} c {{sub:review:20261215-1015}} d {{sub:my-template-1}}";
	const matches = [...text.matchAll(SNIPPET_RE)];
	assert.equal(matches.length, 4);
	assert.deepEqual(matches[0]!.slice(0, 3), ["{{sub}}", undefined, undefined]);
	assert.deepEqual(matches[1]!.slice(0, 3), ["{{sub:review}}", "review", undefined]);
	assert.deepEqual(matches[2]!.slice(0, 3), ["{{sub:review:20261215-1015}}", "review", "20261215-1015"]);
	assert.equal(matches[3]![1], "my-template-1");
});

test("SNIPPET_RE: ignores non-snippet braces", () => {
	const matches = [..."{{not-sub}} {{cwd}} {{ sub }} {{sub:}}".matchAll(SNIPPET_RE)];
	assert.deepEqual(
		matches.map((match) => match[0]),
		[],
	);
});

test("SNIPPET_PREFIX_RE: every partial prefix matches, completed or broken forms do not", () => {
	for (const text of ["{{", "{{s", "{{su", "{{sub", "{{sub:", "{{sub:r", "{{sub:review:", "{{sub:review:2", "{{sub:review:2026"]) {
		assert.equal(SNIPPET_PREFIX_RE.test(text), true, `should match: ${text}`);
	}
	for (const text of ["{{sub:review}}", "{{sub:review:2026}}", "{{su b", "{sub", "{{x", "", "tail text"]) {
		assert.equal(SNIPPET_PREFIX_RE.test(text), false, `should not match: ${text}`);
	}
});
