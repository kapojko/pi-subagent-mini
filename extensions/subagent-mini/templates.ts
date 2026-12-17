/**
 * Prompt templates: one Markdown file per subagent template, discovered from
 * the repository's prompts/ directory. The file stem names the command
 * (/sub-<stem>), the frontmatter describes and configures it, and the body is
 * the prompt sent to the child pi.
 *
 * Frontmatter keys (a small `key: value` subset, no YAML dependency):
 *   description  — shown in command completion
 *   tools        — comma-separated --tools allowlist for the child (optional)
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

/** Read prompts/*.md in sorted order. A missing directory yields no templates. */
export async function discoverTemplates(promptsDir: string): Promise<SubagentTemplate[]> {
	let entries: string[];
	try {
		entries = await readdir(promptsDir);
	} catch {
		return [];
	}
	const templates: SubagentTemplate[] = [];
	for (const entry of entries.sort()) {
		if (!entry.toLowerCase().endsWith(".md")) continue;
		const name = entry.slice(0, -3).toLowerCase();
		if (!TEMPLATE_NAME_RE.test(name)) continue;
		const path = join(promptsDir, entry);
		try {
			const text = await readFile(path, "utf8");
			templates.push(parseTemplate(name, text, path));
		} catch {
			// unreadable template: skip it rather than failing the whole extension load
		}
	}
	return templates;
}

export function commandNameFor(template: Pick<SubagentTemplate, "name">): string {
	return `sub-${template.name}`;
}

export function renderTemplate(template: Pick<SubagentTemplate, "body">, vars: TemplateVars): string {
	return template.body.replace(/\{\{(session_file|result_file|cwd|args)\}\}/g, (_match, key: keyof TemplateVars) => vars[key] ?? "");
}
