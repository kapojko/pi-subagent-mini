/**
 * Tests for the shortened-session digest (extensions/subagent-mini/digest.ts).
 * Run: npm test
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildSessionProjection } from "@earendil-works/pi-coding-agent";
import { buildDigest, contentText, finalAnswerText, isFinalAssistant, type DigestMessage } from "../extensions/subagent-mini/digest.ts";

const meta = {
	sessionId: "sess-1",
	sessionName: "Bring-up",
	cwd: "D:/Home/project",
	sessionFile: "D:/sessions/sess-1.jsonl",
	generatedAt: "2026-12-15T10:00:00.000Z",
};

test("contentText: text blocks only, images noted, thinking and tool calls dropped", () => {
	assert.equal(contentText("plain"), "plain");
	assert.equal(
		contentText([
			{ type: "thinking", thinking: "secret reasoning" },
			{ type: "text", text: "visible" },
			{ type: "toolCall", id: "1", name: "bash", arguments: { command: "ls" } },
			{ type: "text", text: "second" },
		]),
		"visible\n\nsecond",
	);
	assert.equal(contentText([{ type: "image", data: "x", mimeType: "image/png" }]), "[image]");
	assert.equal(contentText(undefined), "");
});

test("isFinalAssistant: only toolCall-free, non-error assistant text", () => {
	const base = { role: "assistant" };
	assert.equal(isFinalAssistant({ ...base, content: [{ type: "text", text: "done" }], stopReason: "stop" }), true);
	assert.equal(
		isFinalAssistant({
			...base,
			content: [
				{ type: "text", text: "I will run this" },
				{ type: "toolCall", id: "1", name: "bash", arguments: {} },
			],
			stopReason: "toolUse",
		}),
		false,
	);
	assert.equal(isFinalAssistant({ ...base, content: [{ type: "text", text: "boom" }], stopReason: "error" }), false);
	assert.equal(isFinalAssistant({ ...base, content: [{ type: "text", text: "partial" }], stopReason: "aborted" }), false);
	assert.equal(isFinalAssistant({ ...base, content: [{ type: "thinking", thinking: "hmm" }], stopReason: "stop" }), false);
	assert.equal(isFinalAssistant({ role: "user", content: "hi" }), false);
});

test("buildDigest: keeps summaries, user turns and final answers; drops tools, thinking, system and custom", () => {
	const messages: DigestMessage[] = [
		{ role: "system", content: "SYSTEM PROMPT SHOULD NOT APPEAR" },
		{ role: "compactionSummary", summary: "Earlier work on bring-up." },
		{ role: "branchSummary", summary: "Tried approach A." },
		{ role: "user", content: "Please fix the watchdog." },
		{
			role: "assistant",
			stopReason: "toolUse",
			content: [
				{ type: "thinking", thinking: "THINKING SHOULD NOT APPEAR" },
				{ type: "text", text: "INTERMEDIATE TEXT SHOULD NOT APPEAR" },
				{ type: "toolCall", id: "c1", name: "bash", arguments: { command: "TOOL INPUT SHOULD NOT APPEAR" } },
			],
		},
		{ role: "toolResult", content: [{ type: "text", text: "TOOL OUTPUT SHOULD NOT APPEAR" }] },
		{
			role: "assistant",
			stopReason: "stop",
			content: [
				{ type: "thinking", thinking: "ANOTHER THINKING" },
				{ type: "text", text: "Fixed the watchdog timeout." },
			],
		},
		{ role: "custom", customType: "some-ext", content: "CUSTOM MESSAGE SHOULD NOT APPEAR" },
		{ role: "bashExecution", command: "ls", output: "BASH OUTPUT SHOULD NOT APPEAR" },
	];

	const digest = buildDigest(messages, meta);

	assert.match(digest, /^# Session digest/);
	assert.match(digest, /Session ID: sess-1/);
	assert.match(digest, /Session name: Bring-up/);
	assert.match(digest, /Earlier context \(compacted summary\)\n\nEarlier work on bring-up\./);
	assert.match(digest, /Branch summary\n\nTried approach A\./);
	assert.match(digest, /## User\n\nPlease fix the watchdog\./);
	assert.match(digest, /## Assistant\n\nFixed the watchdog timeout\./);

	for (const forbidden of [
		"SYSTEM PROMPT SHOULD NOT APPEAR",
		"THINKING SHOULD NOT APPEAR",
		"INTERMEDIATE TEXT SHOULD NOT APPEAR",
		"TOOL INPUT SHOULD NOT APPEAR",
		"TOOL OUTPUT SHOULD NOT APPEAR",
		"ANOTHER THINKING",
		"CUSTOM MESSAGE SHOULD NOT APPEAR",
		"BASH OUTPUT SHOULD NOT APPEAR",
	]) {
		assert.equal(digest.includes(forbidden), false, `digest must not contain: ${forbidden}`);
	}
});

test("buildDigest: empty projection still yields a valid header", () => {
	const digest = buildDigest([{ role: "system", content: "x" }], meta);
	assert.match(digest, /\(no user turns or final assistant answers\)/);
});

test("buildDigest: real session projection after compaction keeps compaction summary and post-compaction turns only", () => {
	const stamp = "2026-12-15T10:00:00.000Z";
	const entries = [
		{
			type: "message",
			id: "a1",
			parentId: null,
			timestamp: stamp,
			message: { role: "user", content: "OLD QUESTION", timestamp: 1 },
		},
		{
			type: "message",
			id: "a2",
			parentId: "a1",
			timestamp: stamp,
			message: {
				role: "assistant",
				content: [{ type: "text", text: "OLD ANSWER" }],
				api: "anthropic-messages",
				provider: "anthropic",
				model: "claude-sonnet-4-5",
				usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "stop",
				timestamp: 2,
			},
		},
		{
			type: "message",
			id: "a3",
			parentId: "a2",
			timestamp: stamp,
			message: { role: "user", content: "KEPT QUESTION", timestamp: 3 },
		},
		{
			type: "compaction",
			id: "c1",
			parentId: "a3",
			timestamp: stamp,
			summary: "COMPACTED SUMMARY",
			firstKeptEntryId: "a3",
			tokensBefore: 12345,
		},
		{
			type: "message",
			id: "a4",
			parentId: "c1",
			timestamp: stamp,
			message: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "PROJECTED THINKING" },
					{ type: "text", text: "PROJECTED INTERMEDIATE" },
					{ type: "toolCall", id: "t1", name: "bash", arguments: { command: "git status" } },
				],
				api: "anthropic-messages",
				provider: "anthropic",
				model: "claude-sonnet-4-5",
				usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "toolUse",
				timestamp: 4,
			},
		},
		{
			type: "message",
			id: "a5",
			parentId: "a4",
			timestamp: stamp,
			message: {
				role: "toolResult",
				toolCallId: "t1",
				toolName: "bash",
				content: [{ type: "text", text: "PROJECTED TOOL RESULT" }],
				isError: false,
				timestamp: 5,
			},
		},
		{
			type: "message",
			id: "a6",
			parentId: "a5",
			timestamp: stamp,
			message: {
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "FINAL THINKING" },
					{ type: "text", text: "PROJECTED FINAL ANSWER" },
				],
				api: "anthropic-messages",
				provider: "anthropic",
				model: "claude-sonnet-4-5",
				usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				stopReason: "stop",
				timestamp: 6,
			},
		},
	];

	const projection = buildSessionProjection(entries as never);
	const digest = buildDigest(projection.messages as unknown as DigestMessage[], meta);

	assert.match(digest, /COMPACTED SUMMARY/);
	assert.match(digest, /KEPT QUESTION/);
	assert.match(digest, /PROJECTED FINAL ANSWER/);
	for (const forbidden of [
		"OLD QUESTION",
		"OLD ANSWER",
		"PROJECTED THINKING",
		"PROJECTED INTERMEDIATE",
		"PROJECTED TOOL RESULT",
		"FINAL THINKING",
	]) {
		assert.equal(digest.includes(forbidden), false, `digest must not contain: ${forbidden}`);
	}
});

test("finalAnswerText: last assistant text in the projection", () => {
	assert.equal(
		finalAnswerText([
			{ role: "user", content: "q" },
			{ role: "assistant", content: [{ type: "thinking", thinking: "x" }, { type: "text", text: "first" }] },
			{ role: "toolResult", content: [{ type: "text", text: "tool" }] },
			{ role: "assistant", content: [{ type: "text", text: "last answer" }] },
		]),
		"last answer",
	);
	assert.equal(finalAnswerText([{ role: "user", content: "q" }]), undefined);
});

test("finalAnswerText: strict rules — tool-call and aborted turns never become the result", () => {
	assert.equal(
		finalAnswerText([
			{ role: "assistant", content: [{ type: "text", text: "earlier final" }] },
			{ role: "user", content: "re-check" },
			{
				role: "assistant",
				stopReason: "toolUse",
				content: [
					{ type: "text", text: "INTERMEDIATE WITH TOOL CALL" },
					{ type: "toolCall", id: "1", name: "bash", arguments: {} },
				],
			},
		]),
		"earlier final",
		"tool-call messages are skipped, like in the digest",
	);
	assert.equal(
		finalAnswerText([
			{ role: "assistant", content: [{ type: "text", text: "good answer" }] },
			{ role: "assistant", stopReason: "aborted", content: [{ type: "text", text: "half-typed" }] },
		]),
		"good answer",
		"aborted turns do not overwrite the result",
	);
	assert.equal(
		finalAnswerText([{ role: "assistant", stopReason: "error", content: [{ type: "text", text: "boom" }] }]),
		undefined,
		"error turns produce no result",
	);
});
