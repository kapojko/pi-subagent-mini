/**
 * Tests for prompt templates (extensions/subagent-mini/templates.ts).
 * Run: npm test
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandNameFor, discoverTemplates, parseFrontmatter, parseTemplate, renderTemplate } from "../extensions/subagent-mini/templates.ts";

test("parseFrontmatter: quoted, unquoted and commented keys", () => {
	const { data, body } = parseFrontmatter(
		['---', "# comment", "description: \"Review changes\"", "tools: read, bash , grep", "other: 'x'", "---", "", "Prompt body", "line 2"].join("\n"),
	);
	assert.equal(data.description, "Review changes");
	assert.equal(data.tools, "read, bash , grep");
	assert.equal(data.other, "x");
	assert.equal(body, "Prompt body\nline 2");
});

test("parseFrontmatter: no frontmatter or unterminated frontmatter keeps the text", () => {
	assert.deepEqual(parseFrontmatter("just text"), { data: {}, body: "just text" });
	assert.deepEqual(parseFrontmatter("---\ndescription: x\nno end"), { data: {}, body: "---\ndescription: x\nno end" });
});

test("parseTemplate: description fallback, tools parsing, CRLF normalisation", () => {
	const template = parseTemplate("review", "---\r\ntools: read,bash\r\n---\r\n\r\nReview the repo.\r\n", "/p/review.md");
	assert.equal(template.name, "review");
	assert.equal(template.description, "Review the repo.");
	assert.deepEqual(template.tools, ["read", "bash"]);
	assert.equal(template.body, "Review the repo.\n");

	const bare = parseTemplate("bare", "Do the thing\nmore", "/p/bare.md");
	assert.equal(bare.description, "Do the thing");
	assert.equal(bare.tools, undefined);
});

test("renderTemplate: known placeholders substituted, unknown left alone, empty args allowed", () => {
	const template = { body: "cwd={{cwd}} digest={{session_file}} result={{result_file}} args=[{{args}}] keep={{unknown}}" };
	const rendered = renderTemplate(template, { cwd: "C:\\proj", session_file: "C:\\run\\session.md", result_file: "C:\\run\\result.md", args: "" });
	assert.equal(rendered, "cwd=C:\\proj digest=C:\\run\\session.md result=C:\\run\\result.md args=[] keep={{unknown}}");
});

test("commandNameFor: sub-<stem>", () => {
	assert.equal(commandNameFor({ name: "review" }), "sub-review");
});

test("discoverTemplates: sorted, skips non-md and invalid names, missing dir yields []", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-subagent-templates-"));
	try {
		await writeFile(join(dir, "review.md"), "---\ndescription: Review\n---\nBody R\n", "utf8");
		await writeFile(join(dir, "Alpha.md"), "Body A\n", "utf8");
		await writeFile(join(dir, "notes.txt"), "ignored", "utf8");
		await writeFile(join(dir, "-bad.md"), "ignored", "utf8");

		const templates = await discoverTemplates(dir);
		assert.deepEqual(
			templates.map((template) => template.name),
			["alpha", "review"],
		);
		assert.equal(templates[1]!.description, "Review");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
	assert.deepEqual(await discoverTemplates(join(dir, "missing")), []);
});
