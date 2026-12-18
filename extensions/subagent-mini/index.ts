/**
 * pi-subagent-mini — run subagents in a split terminal pane.
 *
 * /sub [prompt]              pick a model, then launch the same pi (pi or
 *                            pi-bolt) in a split pane at the session cwd, with
 *                            the chosen model and an optional first prompt.
 *                            Like templated runs, a bare /sub gets a run
 *                            directory (template "sub") and a result file, so
 *                            its outcome is retrievable via {{sub}} and
 *                            /sub-result.
 * /sub-<template> [focus]    one command per subagent-prompts/<template>.md
 *                            file (v1 ships /sub-review). Writes a
 *                            shortened-session digest + rendered prompt into a
 *                            run directory and launches the child with that
 *                            prompt, the template's tool allowlist and a
 *                            result path.
 * /sub-result [filter]       list finished runs; insert a result block into
 *                            the editor so you can add your own prompt around it.
 *
 * Results attach to any prompt through snippets expanded by the input hook:
 *   {{sub}}  {{sub:review}}  {{sub:review:<runIdPrefix>}}
 * The extension never touches the system prompt or the tool set of the main
 * session.
 *
 * Child side: launched with --subagent-child plus --subagent-prompt <file>
 * (sent as the first user message) and --subagent-result <file> (registered
 * flags below). When a run settles, the child reads its own session projection
 * and writes the final assistant text to the result file. Nested /sub* commands
 * are refused.
 *
 * Config: <agentDir>/subagent-mini.json (last selected model + thinking level).
 */
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_DIR_NAME, getAgentDir, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { wrapSnippetAutocomplete } from "./completion.ts";
import { modelSpec, readConfig, runsDir, saveLastModel, type SubagentConfig, type SubagentModel } from "./config.ts";
import { buildDigest, finalAnswerText, type DigestMessage } from "./digest.ts";
import { pickModel, pickThinking } from "./picker.ts";
import {
	createRun,
	expandSnippets,
	formatResultBlock,
	listRuns,
	newRunId,
	readRunMeta,
	readRunResult,
	RESULT_FILE,
	writeFileAtomic,
	writeRunFile,
	type RunInfo,
	type RunMeta,
} from "./runs.ts";
import { buildLaunchPlan, executeLaunch, getPiInvocation, type LaunchResult } from "./terminal.ts";
import { commandNameFor, discoverTemplates, renderTemplate, resolveShellTools, type SubagentTemplate } from "./templates.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ENTRY_PATH = fileURLToPath(import.meta.url);
const CHILD_FLAG = "subagent-child";
const PROMPT_FLAG = "subagent-prompt";
const RESULT_FLAG = "subagent-result";
const STATUS_KEY = "sub";
const STATUS_TEXT = "🤖 sub";
/** Template recorded for bare /sub runs, so {{sub}} and /sub-result can fetch their results. */
const BARE_TEMPLATE = "sub";

/**
 * Template directory: this repository's subagent-prompts/ (or a directory
 * next to the extension file). Deliberately not named prompts/: that is a pi
 * package conventional resource directory, and pi would additionally load the
 * same files as native prompt templates ($1-style arguments) and register a
 * broken duplicate command.
 */
function templateDir(): string {
	const candidates = [join(HERE, "..", "..", "subagent-prompts"), join(HERE, "subagent-prompts")];
	return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]!;
}

function normalizeForCompare(path: string): string {
	const resolved = resolve(path);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function emit(ctx: ExtensionContext, message: string, type: "info" | "warning" | "error" = "info"): void {
	if (ctx.hasUI) ctx.ui.notify(message, type);
	else if (type === "error") console.error(message);
	else console.log(message);
}

export default async function (pi: ExtensionAPI) {
	// Child-side flags: parent marks the child and passes prompt/result file paths.
	// Files instead of a prompt argument keep the command line short and immune to
	// Windows Terminal / tmux quoting rules, and the boolean child flag still
	// marks a session launched without a prompt or result file as a subagent child.
	pi.registerFlag(CHILD_FLAG, {
		description: "pi-subagent-mini: mark this session as a subagent child",
		type: "boolean",
		default: false,
	});
	pi.registerFlag(PROMPT_FLAG, {
		description: "pi-subagent-mini: send the contents of this file as the first user message",
		type: "string",
	});
	pi.registerFlag(RESULT_FLAG, {
		description: "pi-subagent-mini: write the final assistant answer to this file when the run settles",
		type: "string",
	});

	const templates = await discoverTemplates(templateDir());
	let childMode = false;
	let childResultPath: string | undefined;

	/** Same pi that is running now; the child must be able to load this extension and see the same agent dir. */
	function childArgsBase(): string[] {
		const args: string[] = [];
		const agentDir = getAgentDir();
		const defaultAgentDir = join(homedir(), CONFIG_DIR_NAME, "agent");
		if (normalizeForCompare(agentDir) !== normalizeForCompare(defaultAgentDir)) {
			args.push("--agent-dir", agentDir);
		}

		const ownCommand = pi.getCommands().find(
			(command) => command.source === "extension" && normalizeForCompare(command.sourceInfo.path) === normalizeForCompare(ENTRY_PATH),
		);
		const needExplicitLoad = ownCommand ? ownCommand.sourceInfo.scope === "temporary" : true;
		if (needExplicitLoad && existsSync(ENTRY_PATH)) args.push("-e", ENTRY_PATH);
		return args;
	}

	interface LaunchOptions {
		model: SubagentModel;
		promptFile?: string;
		tools?: string[];
		resultPath?: string;
		sessionName?: string;
	}

	function buildRunMeta(ctx: ExtensionCommandContext, template: string, model: SubagentModel, id: string, createdAt: string): RunMeta {
		return {
			id,
			template,
			createdAt,
			cwd: ctx.cwd,
			...(ctx.sessionManager.getSessionId() ? { sessionId: ctx.sessionManager.getSessionId() } : {}),
			...(ctx.sessionManager.getSessionFile() ? { sessionFile: ctx.sessionManager.getSessionFile() as string } : {}),
			model: { provider: model.provider, id: model.id, ...(model.thinking ? { thinking: model.thinking } : {}) },
		};
	}

	async function launchSubagent(ctx: ExtensionCommandContext, options: LaunchOptions): Promise<LaunchResult> {
		const args = childArgsBase();
		args.push(`--${CHILD_FLAG}`);
		args.push("--model", modelSpec(options.model));
		if (options.model.thinking) args.push("--thinking", options.model.thinking);
		if (options.tools && options.tools.length > 0) args.push("--tools", options.tools.join(","));
		if (options.resultPath) args.push(`--${RESULT_FLAG}`, options.resultPath);
		if (options.promptFile) args.push(`--${PROMPT_FLAG}`, options.promptFile);
		if (options.sessionName) args.push("--name", options.sessionName);

		const invocation = getPiInvocation(args);
		const plan = buildLaunchPlan({
			cwd: ctx.cwd,
			command: invocation.command,
			args: invocation.args,
			platform: process.platform,
			env: process.env,
		});
		if (process.env.PI_SUBAGENT_DRY_RUN === "1") {
			return { ok: true, message: `dry run: ${plan.display}` };
		}
		return executeLaunch(plan);
	}

	async function chooseModel(ctx: ExtensionCommandContext, config: SubagentConfig): Promise<SubagentModel | undefined> {
		if (ctx.mode !== "tui") {
			if (config.lastModel) return config.lastModel;
			ctx.ui.notify("pi-subagent-mini: the model picker needs interactive mode and no model is remembered yet — run /sub once in TUI", "error");
			return undefined;
		}
		const picked = await pickModel(ctx, config.lastModel);
		if (!picked) return undefined;

		let thinking: SubagentModel["thinking"];
		if (picked.reasoning) {
			const fallback = ctx.thinkingLevel;
			const level = await pickThinking(ctx, picked, config.lastModel, fallback);
			if (level === null) return undefined;
			thinking = level;
		}
		const model: SubagentModel = { provider: picked.provider, id: picked.id, ...(thinking ? { thinking } : {}) };
		await saveLastModel(model, getAgentDir());
		return model;
	}

	async function runTemplate(ctx: ExtensionCommandContext, template: SubagentTemplate, args: string): Promise<void> {
		const agentDir = getAgentDir();
		const config = await readConfig(agentDir);
		const model = await chooseModel(ctx, config);
		if (!model) return;

		const id = newRunId(template.name);
		const createdAt = new Date().toISOString();
		const run = await createRun(runsDir(agentDir), buildRunMeta(ctx, template.name, model, id, createdAt));

		const projection = ctx.sessionManager.buildSessionProjection();
		const digest = buildDigest(projection.messages as unknown as DigestMessage[], {
			sessionId: ctx.sessionManager.getSessionId(),
			sessionName: ctx.sessionManager.getSessionName(),
			sessionFile: ctx.sessionManager.getSessionFile() ?? undefined,
			cwd: ctx.cwd,
			generatedAt: createdAt,
		});
		await writeRunFile(run.digestPath, digest);

		const prompt = renderTemplate(template, {
			session_file: run.digestPath,
			result_file: run.resultPath,
			cwd: ctx.cwd,
			args: args.trim(),
		});
		await writeRunFile(run.promptPath, prompt);

		const result = await launchSubagent(ctx, {
			model,
			tools: template.tools ? resolveShellTools(template.tools, pi.getActiveTools()) : undefined,

			promptFile: run.promptPath,
			resultPath: run.resultPath,
			sessionName: `subagent:${template.name}`,
		});
		const head = `pi-subagent-mini: ${template.name} run ${id} (${modelSpec(model)}${model.thinking ? `:${model.thinking}` : ""}) — ${result.message}`;
		emit(ctx, `${head}\n  digest: ${run.digestPath}\n  result: ${run.resultPath}`, result.ok ? "info" : "warning");
	}

	// ── Child side ──────────────────────────────────────────────────────
	pi.on("session_start", async (_event, ctx) => {
		const resultFlag = pi.getFlag(RESULT_FLAG);
		const promptFlag = pi.getFlag(PROMPT_FLAG);
		const isChildFlag = pi.getFlag(CHILD_FLAG) === true;
		childResultPath = typeof resultFlag === "string" && resultFlag.trim() !== "" ? resultFlag.trim() : undefined;
		childMode = isChildFlag || childResultPath !== undefined || (typeof promptFlag === "string" && promptFlag.trim() !== "");

		if (childMode) {
			const meta = childResultPath ? await readRunMeta(dirname(childResultPath)) : undefined;
			ctx.ui.setStatus(STATUS_KEY, meta ? `${STATUS_TEXT}:${meta.template}` : STATUS_TEXT);
			if (typeof promptFlag === "string" && promptFlag.trim() !== "") {
				try {
					const prompt = (await readFile(promptFlag.trim(), "utf8")).trim();
					if (prompt !== "") pi.sendUserMessage(prompt);
				} catch (error) {
					ctx.ui.notify(`pi-subagent-mini: could not read prompt file ${promptFlag}: ${error instanceof Error ? error.message : String(error)}`, "error");
				}
			}
			return;
		}

		if (ctx.mode === "tui") {
			registerSnippetAutocomplete(ctx);
		}
	});

	pi.on("session_shutdown", () => {
		childMode = false;
		childResultPath = undefined;
	});

	// Write the child's final assistant text to the result file whenever the child run settles.
	pi.on("agent_settled", async (event, ctx) => {
		if (!childResultPath || event.aborted) return;
		const messages = ctx.sessionManager.buildSessionProjection().messages as unknown as DigestMessage[];
		const text = finalAnswerText(messages);
		if (!text) return;
		const content = text.endsWith("\n") ? text : `${text}\n`;
		await mkdir(dirname(childResultPath), { recursive: true });
		await writeFileAtomic(childResultPath, content);
	});

	// ── Result snippets ─────────────────────────────────────────────────
	pi.on("input", async (event, ctx) => {
		if (event.source === "extension" || childMode) return;
		if (!event.text.includes("{{sub")) return;
		const runs = await listRuns(runsDir(getAgentDir()));
		const expansion = await expandSnippets(event.text, runs, (run) => readRunResult(run));
		for (const error of expansion.errors) {
			ctx.ui.notify(`pi-subagent-mini: ${error}`, "warning");
		}
		if (expansion.text === event.text) return;
		return { action: "transform", text: expansion.text };
	});

	function registerSnippetAutocomplete(ctx: ExtensionContext): void {
		ctx.ui.addAutocompleteProvider((current) =>
			wrapSnippetAutocomplete(current, {
				templates,
				listRuns: () => listRuns(runsDir(getAgentDir())),
			}),
		);
	}

	// ── Commands ────────────────────────────────────────────────────────
	pi.registerCommand("sub", {
		description: "Run a subagent in a split terminal pane with a chosen model",
		handler: async (args, ctx) => {
			if (childMode) {
				ctx.ui.notify("pi-subagent-mini: nested subagents are disabled inside a subagent session", "warning");
				return;
			}
			const agentDir = getAgentDir();
			const config = await readConfig(agentDir);
			const model = await chooseModel(ctx, config);
			if (!model) return;

			const prompt = args.trim();
			const id = newRunId(BARE_TEMPLATE);
			const createdAt = new Date().toISOString();
			const run = await createRun(runsDir(agentDir), buildRunMeta(ctx, BARE_TEMPLATE, model, id, createdAt));
			if (prompt) await writeRunFile(run.promptPath, prompt);

			const result = await launchSubagent(ctx, {
				model,
				...(prompt ? { promptFile: run.promptPath } : {}),
				resultPath: run.resultPath,
				sessionName: "subagent",
			});
			const head = `pi-subagent-mini: subagent run ${id} (${modelSpec(model)}${model.thinking ? `:${model.thinking}` : ""}) — ${result.message}`;
			emit(ctx, `${head}\n  result: ${run.resultPath}`, result.ok ? "info" : "warning");
		},
	});

	for (const template of templates) {
		pi.registerCommand(commandNameFor(template), {
			description: template.description,
			handler: async (args, ctx) => {
				if (childMode) {
					ctx.ui.notify("pi-subagent-mini: nested subagents are disabled inside a subagent session", "warning");
					return;
				}
				await runTemplate(ctx, template, args);
			},
		});
	}

	pi.registerCommand("sub-result", {
		description: "Inspect finished subagent results and insert one into the editor",
		handler: async (args, ctx) => {
			const allRuns = await listRuns(runsDir(getAgentDir()));
			const filter = args.trim();
			const runs = filter
				? allRuns.filter((run) => run.template === filter || run.id.startsWith(filter))
				: allRuns;
			if (runs.length === 0) {
				emit(ctx, filter ? `pi-subagent-mini: no runs match "${filter}"` : "pi-subagent-mini: no subagent runs yet", "info");
				return;
			}

			const describe = (run: RunInfo) =>
				`${run.template} · ${run.createdAt} · ${run.id} · ${run.hasResult ? "ready" : "pending"}${run.model ? ` · ${run.model.provider}/${run.model.id}` : ""}`;

			if (!ctx.hasUI) {
				emit(ctx, runs.map((run) => `${describe(run)}\n  ${join(run.dir, RESULT_FILE)}`).join("\n"), "info");
				return;
			}
			const labels = runs.map(describe);
			const choice = await ctx.ui.select("Subagent results", labels);
			if (!choice) return;
			const run = runs[labels.indexOf(choice)];
			if (!run) return;
			if (!run.hasResult) {
				ctx.ui.notify(`pi-subagent-mini: run ${run.id} has no result yet (${join(run.dir, RESULT_FILE)})`, "warning");
				return;
			}
			const content = await readRunResult(run);
			ctx.ui.pasteToEditor(`${formatResultBlock(run, content)}\n\n`);
			ctx.ui.notify(
				`pi-subagent-mini: inserted ${run.template} result ${run.id} into the editor (${join(run.dir, RESULT_FILE)})`,
				"info",
			);
		},
	});
}
