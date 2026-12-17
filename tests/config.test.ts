/**
 * Tests for config persistence (extensions/subagent-mini/config.ts).
 * Run: npm test
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configPath, isThinkingLevel, modelSpec, normalizeModel, readConfig, runsDir, sameModel, saveLastModel } from "../extensions/subagent-mini/config.ts";

test("normalizeModel: validates fields and thinking level", () => {
	assert.deepEqual(normalizeModel({ provider: " openai ", id: " gpt-5 ", thinking: "high" }), {
		provider: "openai",
		id: "gpt-5",
		thinking: "high",
	});
	assert.deepEqual(normalizeModel({ provider: "openai", id: "gpt-5", thinking: "bogus" }), { provider: "openai", id: "gpt-5" });
	assert.equal(normalizeModel({ provider: "", id: "x" }), undefined);
	assert.equal(normalizeModel({ provider: "x", id: 5 }), undefined);
	assert.equal(normalizeModel(null), undefined);
	assert.equal(isThinkingLevel("xhigh"), true);
	assert.equal(isThinkingLevel("max"), true);
	assert.equal(isThinkingLevel("turbo"), false);
});

test("modelSpec / sameModel", () => {
	assert.equal(modelSpec({ provider: "openai", id: "gpt-5" }), "openai/gpt-5");
	assert.equal(sameModel({ provider: "a", id: "b" }, { provider: "a", id: "b" }), true);
	assert.equal(sameModel({ provider: "a", id: "b" }, { provider: "a", id: "c" }), false);
	assert.equal(sameModel(undefined, { provider: "a", id: "b" }), false);
});

test("readConfig: missing or broken file yields empty config", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-subagent-config-"));
	try {
		assert.deepEqual(await readConfig(dir), {});
		await writeFile(configPath(dir), "{not json", "utf8");
		assert.deepEqual(await readConfig(dir), {});
		await writeFile(configPath(dir), JSON.stringify({ lastModel: { provider: "a" } }), "utf8");
		assert.deepEqual(await readConfig(dir), {});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("saveLastModel: round-trips and preserves unrelated keys", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-subagent-config-"));
	try {
		await writeFile(configPath(dir), JSON.stringify({ custom: "keep me", lastModel: { provider: "old", id: "m" } }), "utf8");

		await saveLastModel({ provider: "anthropic", id: "claude-sonnet-4-5", thinking: "high" }, dir);
		assert.deepEqual(await readConfig(dir), {
			lastModel: { provider: "anthropic", id: "claude-sonnet-4-5", thinking: "high" },
		});
		const raw = JSON.parse(await readFile(configPath(dir), "utf8")) as Record<string, unknown>;
		assert.equal(raw.custom, "keep me");
		assert.match(await readFile(configPath(dir), "utf8"), /\n$/);

		// a model without reasoning drops the old thinking level
		await saveLastModel({ provider: "local", id: "plain" }, dir);
		assert.deepEqual(await readConfig(dir), { lastModel: { provider: "local", id: "plain" } });
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test("runsDir: under <agentDir>/subagent-mini/runs", () => {
	assert.equal(runsDir("C:/agent"), join("C:/agent", "subagent-mini", "runs"));
});
