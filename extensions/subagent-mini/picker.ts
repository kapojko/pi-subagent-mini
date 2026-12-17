/**
 * Model picker mirroring Pi's native /model selector: fuzzy search over
 * available models, provider/model plus context window and price in the row,
 * the previously used subagent model preselected. A second small picker asks
 * for the thinking level when the chosen model supports reasoning.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { fuzzyFilter, Input, matchesKey, SelectList, truncateToWidth, type SelectItem, type SelectListTheme } from "@earendil-works/pi-tui";
import { modelSpec, sameModel, THINKING_LEVELS, type SubagentModel, type ThinkingLevelName } from "./config.ts";

export interface ModelLike {
	provider: string;
	id: string;
	name?: string;
	reasoning?: boolean;
	contextWindow?: number;
	cost?: { input?: number; output?: number };
}

export interface ModelChoice {
	value: string;
	provider: string;
	id: string;
	name: string;
	reasoning: boolean;
	contextWindow: number;
	cost: { input: number; output: number };
}

export interface ModelPickResult {
	provider: string;
	id: string;
	reasoning: boolean;
}

export function formatContextWindow(tokens: number): string {
	if (!Number.isFinite(tokens) || tokens <= 0) return "?";
	if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(1))}M`;
	return `${Math.round(tokens / 1000)}k`;
}

export function formatCost(value: number): string {
	if (!Number.isFinite(value) || value < 0) return "?";
	if (value === 0) return "$0";
	if (value < 0.01) return `$${Number(value.toFixed(4))}`;
	if (value < 1) return `$${Number(value.toFixed(2))}`;
	return `$${Number(value.toFixed(2))}`;
}

/** Deduplicate, turn models into picker rows, and move the last-used model to the top. */
export function choicesFromModels(models: readonly ModelLike[], last?: Pick<SubagentModel, "provider" | "id">): ModelChoice[] {
	const seen = new Set<string>();
	const choices: ModelChoice[] = [];
	for (const model of models) {
		if (typeof model.provider !== "string" || typeof model.id !== "string") continue;
		const value = `${model.provider}/${model.id}`;
		if (seen.has(value)) continue;
		seen.add(value);
		choices.push({
			value,
			provider: model.provider,
			id: model.id,
			name: model.name ?? model.id,
			reasoning: model.reasoning === true,
			contextWindow: typeof model.contextWindow === "number" ? model.contextWindow : 0,
			cost: {
				input: typeof model.cost?.input === "number" ? model.cost.input : 0,
				output: typeof model.cost?.output === "number" ? model.cost.output : 0,
			},
		});
	}
	choices.sort((a, b) => {
		const aLast = sameModel(a, last) ? 0 : 1;
		const bLast = sameModel(b, last) ? 0 : 1;
		if (aLast !== bLast) return aLast - bLast;
		return a.provider.localeCompare(b.provider) || a.id.localeCompare(b.id);
	});
	return choices;
}

export function choiceDescription(choice: ModelChoice, tags: { last?: boolean; current?: boolean } = {}): string {
	const parts: string[] = [];
	if (choice.name && choice.name !== choice.id) parts.push(choice.name);
	parts.push(`ctx ${formatContextWindow(choice.contextWindow)}`);
	parts.push(`in ${formatCost(choice.cost.input)} / out ${formatCost(choice.cost.output)} per Mtok`);
	if (choice.reasoning) parts.push("reasoning");
	if (tags.current) parts.push("current");
	if (tags.last) parts.push("last used");
	return parts.join(" · ");
}

export function choicesFromContext(ctx: Pick<ExtensionContext, "scopedModels" | "modelRegistry">): ModelChoice[] {
	const scoped = ctx.scopedModels ?? [];
	const models: ModelLike[] =
		scoped.length > 0
			? scoped.map((entry) => entry.model as ModelLike)
			: (ctx.modelRegistry.getAvailable() as ModelLike[]);
	return choicesFromModels(models);
}

interface PickListOptions {
	title: string;
	items: SelectItem[];
	initialIndex: number;
	searchable: boolean;
	searchText?: (item: SelectItem) => string;
}

async function pickList(ctx: ExtensionContext, options: PickListOptions): Promise<string | null> {
	if (ctx.mode !== "tui") return null;
	if (options.items.length === 0) return null;

	return ctx.ui.custom<string | null>(
		(tui, theme, keybindings, done): { focused: boolean; render(width: number): string[]; handleInput(data: string): void; invalidate(): void } => {
			const listTheme: SelectListTheme = {
				selectedPrefix: (text) => theme.fg("accent", text),
				selectedText: (text) => theme.fg("accent", text),
				description: (text) => theme.fg("muted", text),
				scrollInfo: (text) => theme.fg("dim", text),
				noMatch: (text) => theme.fg("warning", text),
			};

			const allItems = options.items;
			let filtered: SelectItem[] = allItems;
			let query = "";
			let focused = false;
			const search = options.searchable
				? new Input({ placeholder: "Search models…", placeholderStyle: (text) => theme.fg("dim", text) })
				: undefined;
			let list: SelectList;

			const buildList = (resetSelection: boolean) => {
				const previous = resetSelection ? undefined : list?.getSelectedItem()?.value;
				list = new SelectList(filtered, Math.min(Math.max(filtered.length, 1), 12), listTheme);
				if (filtered.length > 0) {
					let index: number;
					if (previous !== undefined) {
						const found = filtered.findIndex((item) => item.value === previous);
						index = found >= 0 ? found : 0;
					} else if (resetSelection || query !== "") {
						index = 0;
					} else {
						index = Math.min(options.initialIndex, filtered.length - 1);
					}
					list.setSelectedIndex(index);
				}
				list.onSelect = (item) => done(item.value);
				list.onCancel = () => done(null);
			};
			buildList(false);

			const component = {
				get focused() {
					return focused;
				},
				set focused(value: boolean) {
					focused = value;
					if (search) search.focused = value;
				},
				render(width: number): string[] {
					const lines: string[] = [];
					lines.push(theme.fg("accent", theme.bold(options.title)));
					if (search) lines.push(...search.render(width));
					if (filtered.length === 0) lines.push(theme.fg("warning", "No matches"));
					else lines.push(...list.render(width));
					lines.push(theme.fg("dim", options.searchable ? "type to filter · ↑↓ navigate · enter select · esc cancel" : "↑↓ navigate · enter select · esc cancel"));
					return lines.map((line) => truncateToWidth(line, width));
				},
				handleInput(data: string): void {
					if (keybindings.matches(data, "tui.select.cancel")) {
						done(null);
						return;
					}
					if (keybindings.matches(data, "tui.select.confirm")) {
						const item = list.getSelectedItem();
						if (item) done(item.value);
						return;
					}
					if (
						keybindings.matches(data, "tui.select.up") ||
						keybindings.matches(data, "tui.select.down") ||
						matchesKey(data, "pageUp") ||
						matchesKey(data, "pageDown") ||
						matchesKey(data, "home") ||
						matchesKey(data, "end")
					) {
						list.handleInput(data);
						tui.requestRender();
						return;
					}
					if (!search) return;
					search.handleInput(data);
					const nextQuery = search.getValue().trim();
					if (nextQuery !== query) {
						query = nextQuery;
						filtered =
							query === ""
								? allItems
								: fuzzyFilter(allItems, query, (item) =>
										options.searchText ? options.searchText(item) : `${item.label} ${item.description ?? ""}`,
									);
						buildList(true);
					}
					tui.requestRender();
				},
				invalidate(): void {
					if (search) search.invalidate();
					list.invalidate();
				},
			};
			return component;
		},
		{ blocked: { kind: "question", message: options.title } },
	);
}

export async function pickModel(ctx: ExtensionContext, last?: SubagentModel): Promise<ModelPickResult | null> {
	const choices = choicesFromContext(ctx);
	if (choices.length === 0) {
		ctx.ui.notify("pi-subagent-mini: no models with usable authentication", "error");
		return null;
	}
	const lastSpec = last ? modelSpec(last) : undefined;
	const currentSpec = ctx.model ? modelSpec(ctx.model) : undefined;
	const ordered = choicesFromModels(choices, last);
	const items: SelectItem[] = ordered.map((choice) => ({
		value: choice.value,
		label: choice.value,
		description: choiceDescription(choice, { last: choice.value === lastSpec, current: choice.value === currentSpec }),
	}));
	let initialIndex = ordered.findIndex((choice) => choice.value === lastSpec);
	if (initialIndex < 0) initialIndex = ordered.findIndex((choice) => choice.value === currentSpec);
	if (initialIndex < 0) initialIndex = 0;
	const searchText = (item: SelectItem) => {
		const choice = ordered.find((candidate) => candidate.value === item.value);
		return choice ? `${choice.value} ${choice.name} ${choice.provider}` : item.label;
	};
	const selected = await pickList(ctx, {
		title: "Select model for subagent",
		items,
		initialIndex,
		searchable: true,
		searchText,
	});
	if (!selected) return null;
	const choice = ordered.find((candidate) => candidate.value === selected);
	if (!choice) return null;
	return { provider: choice.provider, id: choice.id, reasoning: choice.reasoning };
}

export async function pickThinking(
	ctx: ExtensionContext,
	model: { provider: string; id: string },
	last?: SubagentModel,
	fallback?: ThinkingLevelName,
): Promise<ThinkingLevelName | null> {
	const initial: ThinkingLevelName =
		last && sameModel(last, model) && last.thinking ? last.thinking : fallback ?? "off";
	const items: SelectItem[] = THINKING_LEVELS.map((level) => ({
		value: level,
		label: level,
		description:
			level === initial
				? "last used"
				: level === "off"
					? "no extended thinking"
					: undefined,
	}));
	const initialIndex = Math.max(
		0,
		THINKING_LEVELS.indexOf(initial),
	);
	const selected = await pickList(ctx, {
		title: `Thinking level for ${model.provider}/${model.id}`,
		items,
		initialIndex,
		searchable: false,
	});
	if (!selected) return null;
	return (THINKING_LEVELS as readonly string[]).includes(selected) ? (selected as ThinkingLevelName) : null;
}
