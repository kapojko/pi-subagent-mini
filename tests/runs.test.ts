/**
 * Tests for run directories and result snippets (extensions/subagent-mini/runs.ts).
 * Run: npm test
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createRun,
	expandSnippets,
	formatResultBlock,
	formatRunId,
	listRuns,
	newRunId,
	pickRun,
	readRunResult,
	RESULT_FILE,
	writeFileAtomic,
	writeRunFile,
	type RunInfo,
	type RunMeta,
} from "../extensions/subagent-mini/runs.ts";

const baseMeta = (id: string, template: string, createdAt: string): RunMeta => ({
	id,
	template,
	createdAt,
	cwd: "D:/proj",
});

test("formatRunId / newRunId: timestamp + sanitized template + suffix", () => {
	const date = new Date(2026, 11, 15, 10, 15, 30);
	assert.equal(formatRunId(date, "review", "ab12"), "20261215-101530-review-ab12");
	assert.equal(formatRunId(date, "bad name/!", "ZZ"), "20261215-101530-bad_name_-ZZ");
	assert.match(newRunId("review", date), /^20261215-101530-review-[0-9a-f]{4}$/);
});

test("createRun/listRuns/readRunResult: pending then ready, sorted newest first", async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-subagent-runs-"));
	try {
		const older = await createRun(root, baseMeta("20261215-090000-review-aaaa", "review", "2026-12-15T09:00:00.000Z"));
		const newer = await createRun(root, baseMeta("20261215-100000-plan-bbbb", "plan", "2026-12-15T10:00:00.000Z"));
		await writeRunFile(older.resultPath, "older result\n");

		let runs = await listRuns(root);
		assert.deepEqual(
			runs.map((run) => run.id),
			["20261215-100000-plan-bbbb", "20261215-090000-review-aaaa"],
		);
		assert.equal(runs[0]!.hasResult, false);
		assert.equal(runs[1]!.hasResult, true);
		assert.equal(await readRunResult(runs[1]!), "older result");

		await writeRunFile(newer.resultPath, "newer result");
		runs = await listRuns(root);
		assert.equal(runs[0]!.hasResult, true);

		// a directory without meta.json is ignored
		await mkdir(join(root, "not-a-run"), { recursive: true });
		await writeRunFile(join(root, "not-a-run", RESULT_FILE), "stray");
		assert.equal((await listRuns(root)).length, 2);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
	assert.deepEqual(await listRuns(join(root, "missing")), []);
});

test("pickRun: only finished runs, optional template and id prefix", () => {
	const runs: RunInfo[] = [
		{ ...baseMeta("20261215-100000-review-bbbb", "review", "2026-12-15T10:00:00.000Z"), dir: "d3", hasResult: true },
		{ ...baseMeta("20261215-090000-review-aaaa", "review", "2026-12-15T09:00:00.000Z"), dir: "d2", hasResult: true },
		{ ...baseMeta("20261215-110000-plan-cccc", "plan", "2026-12-15T11:00:00.000Z"), dir: "d1", hasResult: false },
	];
	assert.equal(pickRun(runs)?.id, "20261215-100000-review-bbbb");
	assert.equal(pickRun(runs, "review")?.id, "20261215-100000-review-bbbb");
	assert.equal(pickRun(runs, "review", "20261215-0900")?.id, "20261215-090000-review-aaaa");
	assert.equal(pickRun(runs, "plan"), undefined, "unfinished runs never match");
	assert.equal(pickRun(runs, "missing"), undefined);
});

test("expandSnippets: latest result, template-specific, run-id prefix and errors", async () => {
	const runs: RunInfo[] = [
		{ ...baseMeta("20261215-110000-plan-cccc", "plan", "2026-12-15T11:00:00.000Z"), dir: "d-plan", hasResult: true },
		{ ...baseMeta("20261215-100000-review-bbbb", "review", "2026-12-15T10:00:00.000Z"), dir: "d-new", hasResult: true },
		{ ...baseMeta("20261215-090000-review-aaaa", "review", "2026-12-15T09:00:00.000Z"), dir: "d-old", hasResult: true },
	];
	const contents: Record<string, string> = {
		"d-new": "NEW REVIEW",
		"d-old": "OLD REVIEW",
		"d-plan": "PLAN OUTPUT",
	};
	const read = async (run: RunInfo) => contents[run.dir] ?? "";

	const all = await expandSnippets("a {{sub}} b {{sub:review}} c {{sub:review:20261215-0900}} d {{sub:review}}", runs, read);
	assert.equal(all.errors.length, 0);
	assert.equal(all.text, [
		"a",
		formatResultBlock(runs[0]!, "PLAN OUTPUT"),
		"b",
		formatResultBlock(runs[1]!, "NEW REVIEW"),
		"c",
		formatResultBlock(runs[2]!, "OLD REVIEW"),
		"d",
		formatResultBlock(runs[1]!, "NEW REVIEW"),
	].join(" "));
	assert.equal(all.used.length, 3, "repeated snippets resolve once");

	const missing = await expandSnippets("keep {{sub:plan}} and {{sub:missing}}", runs.slice(1), read);
	assert.equal(missing.text, "keep {{sub:plan}} and {{sub:missing}}");
	assert.equal(missing.errors.length, 2);
	assert.match(missing.errors[0]!, /template "plan"/);
	assert.match(missing.errors[1]!, /template "missing"/);

	const empty = await expandSnippets("no snippets here", runs, async () => "");
	assert.equal(empty.text, "no snippets here");
	assert.equal(empty.errors.length, 0);

	const emptyResult = await expandSnippets("{{sub:plan}}", runs, async () => "");
	assert.equal(emptyResult.text, "{{sub:plan}}");
	assert.match(emptyResult.errors[0]!, /empty result/);
});

test("expandSnippets: ignores non-snippet braces and account for template names with dashes", async () => {
	const runs: RunInfo[] = [
		{ ...baseMeta("20261215-100000-my-template-1234", "my-template", "2026-12-15T10:00:00.000Z"), dir: "d", hasResult: true },
	];
	const result = await expandSnippets("{{not-sub}} {{sub:my-template}}", runs, async () => "X");
	assert.equal(result.errors.length, 0);
	assert.match(result.text, /^\{\{not-sub\}\} <subagent-result template="my-template"/);
});

test("writeFileAtomic: replaces content and leaves no temp files", async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-subagent-atomic-"));
	try {
		const path = join(root, RESULT_FILE);
		await writeFileAtomic(path, "first\n");
		assert.equal(await readFile(path, "utf8"), "first\n");
		await writeFileAtomic(path, "second\n");
		assert.equal(await readFile(path, "utf8"), "second\n");
		assert.deepEqual(await readdir(root), [RESULT_FILE], "no stray temp files left behind");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("formatResultBlock: tag carries template, run id and timestamp", () => {
	const block = formatResultBlock({ id: "20261215-101530-review-ab12", template: "review", createdAt: "2026-12-15T10:15:30.000Z" }, "  body  ");
	assert.equal(
		block,
		'<subagent-result template="review" run="20261215-101530-review-ab12" at="2026-12-15T10:15:30.000Z">\nbody\n</subagent-result>',
	);
});
