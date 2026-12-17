/**
 * pi-subagent-mini — extension data.
 *
 * Config file: <agentDir>/subagent-mini.json (read on every call, so edits apply
 * without /reload). Only the last model chosen in the picker is stored; a
 * missing file or missing key simply means "nothing remembered".
 *
 * Run files live under <agentDir>/subagent-mini/runs/<runId>/.
 */
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevelName = (typeof THINKING_LEVELS)[number];

export interface SubagentModel {
	provider: string;
	id: string;
	thinking?: ThinkingLevelName;
}

export interface SubagentConfig {
	lastModel?: SubagentModel;
}

export function isThinkingLevel(value: unknown): value is ThinkingLevelName {
	return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
}

export function normalizeModel(value: unknown): SubagentModel | undefined {
	if (!value || typeof value !== "object") return undefined;
	const raw = value as Record<string, unknown>;
	if (typeof raw.provider !== "string" || raw.provider.trim() === "") return undefined;
	if (typeof raw.id !== "string" || raw.id.trim() === "") return undefined;
	const thinking = isThinkingLevel(raw.thinking) ? raw.thinking : undefined;
	return {
		provider: raw.provider.trim(),
		id: raw.id.trim(),
		...(thinking ? { thinking } : {}),
	};
}

export function configPath(dir = getAgentDir()): string {
	return join(dir, "subagent-mini.json");
}

export function dataDir(dir = getAgentDir()): string {
	return join(dir, "subagent-mini");
}

export function runsDir(dir = getAgentDir()): string {
	return join(dataDir(dir), "runs");
}

export async function readConfig(dir = getAgentDir()): Promise<SubagentConfig> {
	try {
		const raw = JSON.parse(await readFile(configPath(dir), "utf8")) as { lastModel?: unknown };
		const lastModel = normalizeModel(raw?.lastModel);
		return lastModel ? { lastModel } : {};
	} catch {
		return {};
	}
}

/** Merge the chosen model into the config, preserving keys the user added by hand. */
export async function saveLastModel(model: SubagentModel, dir = getAgentDir()): Promise<void> {
	const path = configPath(dir);
	let existing: Record<string, unknown> = {};
	try {
		const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) existing = parsed as Record<string, unknown>;
	} catch {
		existing = {};
	}
	const normalized = normalizeModel(model);
	if (!normalized) return;
	await mkdir(dir, { recursive: true });
	await writeFile(path, JSON.stringify({ ...existing, lastModel: normalized }, null, "\t") + "\n", "utf8");
}

export function modelSpec(model: Pick<SubagentModel, "provider" | "id">): string {
	return `${model.provider}/${model.id}`;
}

/** True when two models point at the same provider/model pair (thinking ignored). */
export function sameModel(a: Pick<SubagentModel, "provider" | "id"> | undefined, b: Pick<SubagentModel, "provider" | "id"> | undefined): boolean {
	return !!a && !!b && a.provider === b.provider && a.id === b.id;
}
