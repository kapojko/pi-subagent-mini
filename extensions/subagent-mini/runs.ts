/**
 * Subagent runs: one directory per templated run under
 * <agentDir>/subagent-mini/runs/<runId>/ containing
 *
 *   meta.json    launch metadata (template, time, model, session, cwd)
 *   session.md   shortened-session digest handed to the child
 *   prompt.md    rendered prompt sent to the child (for reference)
 *   result.md    written by the child extension when the child run settles
 *
 * Results are attached to main-session prompts through snippets:
 *   {{sub}}                    newest result of any template
 *   {{sub:review}}             newest result of template "review"
 *   {{sub:review:<idPrefix>}}  result of a specific run (id prefix match)
 */
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SNIPPET_RE } from "./snippets.ts";

export const META_FILE = "meta.json";
export const DIGEST_FILE = "session.md";
export const PROMPT_FILE = "prompt.md";
export const RESULT_FILE = "result.md";

export interface RunModel {
	provider: string;
	id: string;
	thinking?: string;
}

export interface RunMeta {
	id: string;
	template: string;
	createdAt: string;
	cwd: string;
	sessionId?: string;
	sessionFile?: string;
	model?: RunModel;
}

export interface RunInfo extends RunMeta {
	dir: string;
	hasResult: boolean;
}

export interface RunFiles {
	dir: string;
	metaPath: string;
	digestPath: string;
	promptPath: string;
	resultPath: string;
}

export function formatRunId(date: Date, template: string, suffix: string): string {
	const pad = (value: number) => String(value).padStart(2, "0");
	const stamp =
		`${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
		`-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
	const safeTemplate = template.replace(/[^a-zA-Z0-9_-]+/g, "_");
	const safeSuffix = suffix.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "0000";
	return `${stamp}-${safeTemplate}-${safeSuffix}`;
}

export function newRunId(template: string, date = new Date()): string {
	return formatRunId(date, template, randomBytes(2).toString("hex"));
}

export function runDir(runsRoot: string, id: string): string {
	return join(runsRoot, id);
}

export async function createRun(runsRoot: string, meta: RunMeta): Promise<RunFiles> {
	const dir = runDir(runsRoot, meta.id);
	await mkdir(dir, { recursive: true });
	const files: RunFiles = {
		dir,
		metaPath: join(dir, META_FILE),
		digestPath: join(dir, DIGEST_FILE),
		promptPath: join(dir, PROMPT_FILE),
		resultPath: join(dir, RESULT_FILE),
	};
	await writeFile(files.metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");
	return files;
}

export async function writeRunFile(path: string, text: string): Promise<void> {
	await writeFileAtomic(path, text);
}

/**
 * Write content so concurrent readers never observe a half-written file:
 * write a temp file in the same directory, then rename over the target.
 * Windows cannot rename over an existing file, so there the target is removed
 * first — a microsecond window in which readers see "not found" (handled as a
 * missing result) rather than truncated content.
 */
export async function writeFileAtomic(path: string, content: string): Promise<void> {
	const tmpPath = `${path}.${randomBytes(4).toString("hex")}.tmp`;
	await writeFile(tmpPath, content, "utf8");
	try {
		if (process.platform === "win32") await rm(path, { force: true });
		await rename(tmpPath, path);
	} catch (error) {
		await rm(tmpPath, { force: true });
		throw error;
	}
}

function isRunMeta(value: unknown): value is RunMeta {
	if (!value || typeof value !== "object") return false;
	const meta = value as Record<string, unknown>;
	return (
		typeof meta.id === "string" &&
		meta.id !== "" &&
		typeof meta.template === "string" &&
		meta.template !== "" &&
		typeof meta.createdAt === "string" &&
		typeof meta.cwd === "string"
	);
}

export async function readRunMeta(dir: string): Promise<RunMeta | undefined> {
	try {
		const parsed: unknown = JSON.parse(await readFile(join(dir, META_FILE), "utf8"));
		return isRunMeta(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

async function fileHasContent(path: string): Promise<boolean> {
	try {
		const info = await stat(path);
		return info.isFile() && info.size > 0;
	} catch {
		return false;
	}
}

/** All runs, newest first (by run id, which starts with a timestamp). */
export async function listRuns(runsRoot: string): Promise<RunInfo[]> {
	let entries: string[];
	try {
		entries = await readdir(runsRoot);
	} catch {
		return [];
	}
	const runs: RunInfo[] = [];
	for (const entry of entries) {
		const dir = join(runsRoot, entry);
		const meta = await readRunMeta(dir);
		if (!meta) continue;
		runs.push({ ...meta, dir, hasResult: await fileHasContent(join(dir, RESULT_FILE)) });
	}
	runs.sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
	return runs;
}

export function pickRun(runs: readonly RunInfo[], template?: string, idPrefix?: string): RunInfo | undefined {
	return runs.find(
		(run) =>
			run.hasResult &&
			(template === undefined || run.template === template) &&
			(idPrefix === undefined || run.id.startsWith(idPrefix)),
	);
}

export async function readRunResult(run: Pick<RunInfo, "dir">): Promise<string> {
	return (await readFile(join(run.dir, RESULT_FILE), "utf8")).trim();
}

export function formatResultBlock(run: Pick<RunInfo, "id" | "template" | "createdAt">, content: string): string {
	return `<subagent-result template="${run.template}" run="${run.id}" at="${run.createdAt}">\n${content.trim()}\n</subagent-result>`;
}

export interface SnippetExpansion {
	text: string;
	errors: string[];
	used: RunInfo[];
}

/**
 * Replace every {{sub...}} snippet with the matching result block. A snippet
 * with no matching finished run is left untouched and reported in `errors`.
 */
export async function expandSnippets(
	text: string,
	runs: readonly RunInfo[],
	readResult: (run: RunInfo) => Promise<string>,
): Promise<SnippetExpansion> {
	const errors: string[] = [];
	const used: RunInfo[] = [];
	const replacements = new Map<string, string>();

	const matches = [...text.matchAll(SNIPPET_RE)];
	if (matches.length === 0) return { text, errors, used };

	for (const match of matches) {
		const raw = match[0];
		if (replacements.has(raw) || errors.some((error) => error.startsWith(`no result for ${raw}`))) continue;
		const template = match[1];
		const idPrefix = match[2];
		const run = pickRun(runs, template, idPrefix);
		if (!run) {
			const scope = template ? `template "${template}"` : "any template";
			const specific = idPrefix ? ` (run id starting with "${idPrefix}")` : "";
			errors.push(`no result for ${raw}: no finished run matches ${scope}${specific}`);
			continue;
		}
		try {
			const content = await readResult(run);
			if (content.trim() === "") {
				errors.push(`no result for ${raw}: run ${run.id} wrote an empty result`);
				continue;
			}
			replacements.set(raw, formatResultBlock(run, content));
			used.push(run);
		} catch {
			errors.push(`no result for ${raw}: could not read run ${run.id}`);
		}
	}

	let expanded = text;
	for (const [raw, block] of replacements) expanded = expanded.split(raw).join(block);
	return { text: expanded, errors, used };
}
