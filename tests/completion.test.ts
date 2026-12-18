/**
 * Tests for the snippet autocomplete wrapper (extensions/subagent-mini/completion.ts),
 * exercised against pi's real CombinedAutocompleteProvider so slash-command,
 * @file and argument completions keep working through the wrapper.
 * Run: npm test
 */
import test from "node:test";
import assert from "node:assert/strict";
import { CombinedAutocompleteProvider } from "@earendil-works/pi-tui";
import { wrapSnippetAutocomplete } from "../extensions/subagent-mini/completion.ts";
import type { RunInfo } from "../extensions/subagent-mini/runs.ts";
import { SNIPPET_PREFIX_RE } from "../extensions/subagent-mini/snippets.ts";

const signal = new AbortController().signal;

const runs: RunInfo[] = [
	{
		id: "20261215-100000-review-aaaa",
		template: "review",
		createdAt: "2026-12-15T10:00:00.000Z",
		cwd: "D:/proj",
		dir: "d",
		hasResult: true,
	},
];

function makeProvider() {
	const base = new CombinedAutocompleteProvider(
		[
			{ name: "sub", description: "Run subagent" },
			{ name: "sub-review", description: "Review changes" },
			{
				name: "sub-result",
				description: "Results",
				getArgumentCompletions: (prefix: string) =>
					["review", "plan"]
						.filter((value) => value.startsWith(prefix))
						.map((value) => ({ value, label: value })),
			},
		],
		"D:/proj",
		null,
	);
	return wrapSnippetAutocomplete(base, {
		templates: [
			{ name: "review", description: "Review changes" },
			{ name: "plan", description: "Plan work" },
		],
		listRuns: async () => runs,
	});
}

test("SNIPPET_PREFIX_RE: matches partial snippets only", () => {
	for (const text of ["{{", "{{s", "{{su", "{{sub", "{{sub:", "{{sub:rev", "{{sub:my-template"]) {
		assert.equal(SNIPPET_PREFIX_RE.test(text), true, `should match: ${text}`);
	}
	for (const text of ["/sub-review", "hello", "{", "{{x", "{{sub:review}}", "{{sub:review}} tail"]) {
		assert.equal(SNIPPET_PREFIX_RE.test(text), false, `should not match: ${text}`);
	}
});

test("regression: /sub-review completion keeps the leading slash", async () => {
	const provider = makeProvider();
	const lines = ["/sub-review"];
	const suggestions = await provider.getSuggestions(lines, 0, "/sub-review".length, { signal });
	assert.ok(suggestions, "slash command completion must be returned");
	assert.equal(suggestions.prefix, "/sub-review");
	const item = suggestions.items.find((candidate) => candidate.value === "sub-review");
	assert.ok(item, "completion item is the bare command name, as the base provider expects");
	assert.deepEqual(suggestions.items.map((candidate) => candidate.value), ["sub-review"]);

	const applied = provider.applyCompletion(lines, 0, "/sub-review".length, item, suggestions.prefix);
	assert.deepEqual(applied.lines, ["/sub-review "]);
	assert.equal(applied.cursorCol, "/sub-review ".length);
});

test("partial slash command completion works through the wrapper", async () => {
	const provider = makeProvider();
	const line = "/sub-r";
	const suggestions = await provider.getSuggestions([line], 0, line.length, { signal });
	assert.ok(suggestions);
	assert.equal(suggestions.prefix, "/sub-r");
	const item = suggestions.items.find((candidate) => candidate.value === "sub-review");
	assert.ok(item);
	const applied = provider.applyCompletion([line], 0, line.length, item, suggestions.prefix);
	assert.deepEqual(applied.lines, ["/sub-review "]);
});

test("typed /sub-review is never rewritten without its slash (exact reported bug)", async () => {
	const provider = makeProvider();
	const typed = "/sub-review";
	const suggestions = await provider.getSuggestions([typed], 0, typed.length, { signal });
	assert.ok(suggestions);
	const item = suggestions.items[0]!;
	const applied = provider.applyCompletion([typed], 0, typed.length, item, suggestions.prefix);
	assert.equal(applied.lines[0]!.startsWith("/"), true, `completed line must start with "/": ${JSON.stringify(applied.lines[0])}`);
	assert.equal(applied.lines[0]!.includes("sub-review"), true);
});

test("command argument completion still delegates to the base provider", async () => {
	const provider = makeProvider();
	const line = "/sub-result re";
	const suggestions = await provider.getSuggestions([line], 0, line.length, { signal });
	assert.ok(suggestions);
	assert.equal(suggestions.prefix, "re");
	assert.deepEqual(suggestions.items.map((item) => item.value), ["review"]);
	const applied = provider.applyCompletion([line], 0, line.length, suggestions.items[0]!, suggestions.prefix);
	assert.deepEqual(applied.lines, ["/sub-result review"]);
});

test("snippet completion: offers {{sub}} and templates, replaces the snippet prefix", async () => {
	const provider = makeProvider();
	const line = "Please fix {{sub:rev";
	const suggestions = await provider.getSuggestions([line], 0, line.length, { signal });
	assert.ok(suggestions);
	assert.equal(suggestions.prefix, "{{sub:rev");
	assert.deepEqual(suggestions.items.map((item) => item.value), ["{{sub:review}}"]);
	assert.match(suggestions.items[0]!.description ?? "", /latest review result.*20261215-100000-review-aaaa/);

	const applied = provider.applyCompletion([line], 0, line.length, suggestions.items[0]!, suggestions.prefix);
	assert.deepEqual(applied.lines, ["Please fix {{sub:review}}"]);
	assert.equal(applied.cursorCol, "Please fix {{sub:review}}".length);
});

test("snippet completion: {{sub partial lists {{sub}} and all templates", async () => {
	const provider = makeProvider();
	const line = "{{sub";
	const suggestions = await provider.getSuggestions([line], 0, line.length, { signal });
	assert.ok(suggestions);
	assert.equal(suggestions.prefix, "{{sub");
	assert.deepEqual(suggestions.items.map((item) => item.value), ["{{sub}}", "{{sub:review}}", "{{sub:plan}}"]);
	assert.match(suggestions.items[1]!.description ?? "", /latest review result/);
	assert.match(suggestions.items[2]!.description ?? "", /no result yet/);
	const applied = provider.applyCompletion([line], 0, line.length, suggestions.items[0]!, suggestions.prefix);
	assert.deepEqual(applied.lines, ["{{sub}}"]);
});

test("snippet completion: unknown template returns null (and its applyCompletion still delegates safely)", async () => {
	const provider = makeProvider();
	const line = "{{sub:missing";
	assert.equal(await provider.getSuggestions([line], 0, line.length, { signal }), null);
	const applied = provider.applyCompletion([line], 0, line.length, { value: "{{sub:missing}}", label: "x" }, "{{sub:missing");
	assert.deepEqual(applied.lines, ["{{sub:missing}}"]);
});

test("shouldTriggerFileCompletion: false inside a snippet, delegated otherwise", () => {
	const provider = makeProvider();
	assert.equal(provider.shouldTriggerFileCompletion?.(["{{sub"], 0, 5), false);
	assert.equal(provider.shouldTriggerFileCompletion?.(["hello"], 0, 5), true);
	assert.equal(provider.shouldTriggerFileCompletion?.(["/sub"], 0, 4), false, "base provider: no file completion for slash commands");
});
