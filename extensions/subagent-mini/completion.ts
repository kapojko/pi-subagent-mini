/**
 * Snippet autocomplete wrapper.
 *
 * Wraps Pi's autocomplete provider to suggest {{sub}} / {{sub:<template>}}
 * while the user is typing a snippet. Every other completion — slash commands,
 * @file paths, command arguments — must be delegated to the wrapped provider
 * untouched. In particular pi's slash-command completion returns
 * `{ prefix: "/sub-review", item.value: "sub-review" }` and expects the base
 * provider's applyCompletion to put the "/" back; handling that item here
 * would strip the slash and submit "sub-review" as plain text.
 */
import type { AutocompleteItem, AutocompleteProvider, AutocompleteSuggestions } from "@earendil-works/pi-tui";
import { pickRun, type RunInfo } from "./runs.ts";

export interface SnippetCompletionOptions {
	templates: ReadonlyArray<{ name: string; description: string }>;
	listRuns: () => Promise<RunInfo[]>;
}

/** Matches a partially typed snippet at the end of the text before the cursor: {{, {{s, {{su, {{sub, {{sub:rev… */
export const SNIPPET_PREFIX_RE = /\{\{(?:s(?:u(?:b(?::[A-Za-z0-9_-]*)?)?)?)?$/;

function isSnippetCompletion(prefix: string): boolean {
	return prefix.startsWith("{{");
}

export function wrapSnippetAutocomplete(current: AutocompleteProvider, options: SnippetCompletionOptions): AutocompleteProvider {
	return {
		triggerCharacters: ["{"],
		async getSuggestions(lines, line, col, opts): Promise<AutocompleteSuggestions | null> {
			const before = (lines[line] ?? "").slice(0, col);
			const match = SNIPPET_PREFIX_RE.exec(before);
			if (!match) return current.getSuggestions(lines, line, col, opts);

			const prefix = match[0];
			const lowerPrefix = prefix.toLowerCase();
			const runs = await options.listRuns();
			const candidates: AutocompleteItem[] = [];

			const latestAny = pickRun(runs);
			candidates.push({
				value: "{{sub}}",
				label: "{{sub}}",
				description: latestAny
					? `latest result (${latestAny.template} · ${latestAny.id})`
					: "latest result of any template",
			});
			for (const template of options.templates) {
				const latest = pickRun(runs, template.name);
				candidates.push({
					value: `{{sub:${template.name}}}`,
					label: `{{sub:${template.name}}}`,
					description: latest
						? `latest ${template.name} result (${latest.id})`
						: `${template.description} — no result yet`,
				});
			}

			const items = candidates.filter((item) => item.value.toLowerCase().startsWith(lowerPrefix));
			if (items.length === 0) return null;
			return { items, prefix };
		},
		applyCompletion(lines, line, col, item, prefix) {
			if (!isSnippetCompletion(prefix)) return current.applyCompletion(lines, line, col, item, prefix);
			const before = (lines[line] ?? "").slice(0, col);
			if (!before.endsWith(prefix)) return current.applyCompletion(lines, line, col, item, prefix);
			const nextLine = before.slice(0, col - prefix.length) + item.value + (lines[line] ?? "").slice(col);
			const next = [...lines];
			next[line] = nextLine;
			return { lines: next, cursorLine: line, cursorCol: col - prefix.length + item.value.length };
		},
		shouldTriggerFileCompletion(lines, line, col) {
			const before = (lines[line] ?? "").slice(0, col);
			if (SNIPPET_PREFIX_RE.test(before)) return false;
			return current.shouldTriggerFileCompletion?.(lines, line, col) ?? true;
		},
	};
}
