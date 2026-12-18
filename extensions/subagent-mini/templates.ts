/**
 * Prompt templates: one Markdown file per subagent template, discovered from
 * the repository's subagent-prompts/ directory. The directory is deliberately
 * not named prompts/: that is a pi package conventional resource directory,
 * and pi would additionally load the same files as native prompt templates
 * ($1-style arguments) and register a broken duplicate command. The file stem
 * names the command (/sub-<stem>), the frontmatter describes and configures it,
 * and the body is the prompt sent to the child pi.
 *
 * Frontmatter keys (a small `key: value` subset, no YAML dependency):
 *   description  — shown in command completion
 *   tools        — comma-separated --tools allowlist for the child (optional);
 *                  shell names (bash/powershell) are resolved to the shell the
 *                  parent session actually has active, see resolveShellTools
 *
 * Placeholders substituted into the body:
 *   {{session_file}}  absolute path of the shortened-session digest
 *   {{result_file}}   absolute path the child writes its final answer to
 *   {{cwd}}           the session working directory
 *   {{args}}          extra text the user typed after the command (may be empty)
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface SubagentTemplate {
	name: string;
	description: string;
	tools?: string[];
	body: string;
	path: string;
}

export interface TemplateVars {
	session_file: string;
	result_file: string;
	cwd: string;
	args: string;
}

const TEMPLATE_NAME_RE = /^[a-z0-9][a-z0-9_-]*$/;

export function parseFrontmatter(text: string): { data: Record<string, string>; body: string } {
	const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
	const lines = normalized.split("\n");
	if (lines[0]?.trim() !== "---") return { data: {}, body: normalized };
	const close = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
	if (close === -1) return { data: {}, body: normalized };

	const data: Record<string, string> = {};
	for (const line of lines.slice(1, close)) {
		const trimmed = line.trim();
		if (trimmed === "" || trimmed.startsWith("#")) continue;
		const colon = trimmed.indexOf(":");
		if (colon <= 0) continue;
		const key = trimmed.slice(0, colon).trim().toLowerCase();
		let value = trimmed.slice(colon + 1).trim();
		if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
			value = value.slice(1, -1);
		}
		data[key] = value;
	}
	const body = lines.slice(close + 1).join("\n").replace(/^\n+/, "");
	return { data, body };
}

export function firstNonEmptyLine(text: string): string {
	return (
		text
			.split("\n")
			.map((line) => line.trim())
			.find((line) => line !== "") ?? ""
	);
}

export function parseTemplate(name: string, text: string, path: string): SubagentTemplate {
	const { data, body } = parseFrontmatter(text);
	const tools = data.tools
		? data.tools
				.split(",")
				.map((tool) => tool.trim())
				.filter((tool) => tool !== "")
		: undefined;
	const description = data.description?.trim() || firstNonEmptyLine(body) || `Run the ${name} subagent template`;
	return {
		name,
		description,
		...(tools && tools.length > 0 ? { tools } : {}),
		body,
		path,
	};
}

/** Read subagent-prompts/*.md in sorted order. A missing directory yields no templates. */
export async function discoverTemplates(templateDir: string): Promise<SubagentTemplate[]> {
	let entries: string[];
	try {
		entries = await readdir(templateDir);
	} catch {
		return [];
	}
	const templates: SubagentTemplate[] = [];
	for (const entry of entries.sort()) {
		if (!entry.toLowerCase().endsWith(".md")) continue;
		const name = entry.slice(0, -3).toLowerCase();
		if (!TEMPLATE_NAME_RE.test(name)) continue;
		const path = join(templateDir, entry);
		try {
			const text = await readFile(path, "utf8");
			templates.push(parseTemplate(name, text, path));
		} catch {
			// unreadable template: skip it rather than failing the whole extension load
		}
	}
	return templates;
}

const SHELL_TOOL_NAMES = ["bash", "powershell"];

/**
 * Templates name the shell tool `bash` for portability, but the child receives an
 * explicit `--tools` allowlist, and Pi treats that allowlist as a hard filter on
 * active tools (even `setActiveTools` cannot add a name outside it). On Windows
 * with `defaultTools: ["-bash", "+powershell"]` the parent's shell is
 * `powershell`; pi-powershell-mini then swaps `bash` → `powershell` on the
 * child's session start, the allowlist drops `powershell`, and the child is left
 * with no shell tool at all. Resolve shell entries to the parent's active shell
 * tool so the allowlist names the tool the child will really end up with.
 *
 * Returns the list unchanged when the parent has both shell tools, neither, or
 * when the template names no shell tool.
 */
export function resolveShellTools(tools: string[], parentActiveTools: string[]): string[] {
	const parentShells = SHELL_TOOL_NAMES.filter((name) => parentActiveTools.includes(name));
	if (parentShells.length !== 1) return tools;
	const shell = parentShells[0]!;
	let replaced = false;
	const resolved: string[] = [];
	for (const tool of tools) {
		if (!SHELL_TOOL_NAMES.includes(tool)) {
			resolved.push(tool);
			continue;
		}
		if (replaced) continue;
		replaced = true;
		resolved.push(shell);
	}
	if (!replaced) return tools;
	return [...new Set(resolved)];
}

export function commandNameFor(template: Pick<SubagentTemplate, "name">): string {
	return `sub-${template.name}`;
}

export function renderTemplate(template: Pick<SubagentTemplate, "body">, vars: TemplateVars): string {
	return template.body.replace(/\{\{(session_file|result_file|cwd|args)\}\}/g, (_match, key: keyof TemplateVars) => vars[key] ?? "");
}
