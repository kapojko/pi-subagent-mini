/**
 * Tests for launching the child pi (extensions/subagent-mini/terminal.ts).
 * Run: npm test
 */
import test from "node:test";
import assert from "node:assert/strict";
import { buildLaunchPlan, commandLine, displayQuote, getPiInvocation, posixQuote } from "../extensions/subagent-mini/terminal.ts";

test("getPiInvocation: Bun-compiled binary (pi-bolt) re-invokes execPath with args only", () => {
	const invocation = getPiInvocation(["--model", "p/m"], {
		argv: ["bun", "B:/~BUN/root/pi.exe", "-e", "x.ts"],
		execPath: "C:\\pi-bolt\\pi-bolt.exe",
		exists: () => false,
	});
	assert.deepEqual(invocation, { command: "C:\\pi-bolt\\pi-bolt.exe", args: ["--model", "p/m"] });
});

test("getPiInvocation: real script path runs under execPath (node/bun script.ts)", () => {
	const invocation = getPiInvocation(["--help"], {
		argv: ["node", "C:\\src\\pi\\cli.js"],
		execPath: "C:\\Program Files\\nodejs\\node.exe",
		exists: (path) => path === "C:\\src\\pi\\cli.js",
	});
	assert.deepEqual(invocation, { command: "C:\\Program Files\\nodejs\\node.exe", args: ["C:\\src\\pi\\cli.js", "--help"] });
});

test("getPiInvocation: generic runtime without a script falls back to `pi` on PATH", () => {
	const invocation = getPiInvocation(["--model", "p/m"], {
		argv: ["node"],
		execPath: "C:\\Program Files\\nodejs\\node.exe",
		exists: () => false,
	});
	assert.deepEqual(invocation, { command: "pi", args: ["--model", "p/m"] });
	const bun = getPiInvocation([], { argv: ["bun"], execPath: "bun", exists: () => false });
	assert.deepEqual(bun, { command: "pi", args: [] });
});

test("getPiInvocation: POSIX Bun virtual entry is not treated as a real script", () => {
	const invocation = getPiInvocation(["x"], {
		argv: ["bun", "/$bunfs/root/pi"],
		execPath: "/usr/local/bin/pi-bolt",
		exists: () => true,
	});
	assert.deepEqual(invocation, { command: "/usr/local/bin/pi-bolt", args: ["x"] });
});

test("buildLaunchPlan: Windows Terminal split pane", () => {
	const plan = buildLaunchPlan({
		cwd: "D:\\proj",
		command: "C:\\pi-bolt\\pi-bolt.exe",
		args: ["--model", "p/m", "--", "hello world"],
		platform: "win32",
		env: { WT_SESSION: "abc" },
	});
	assert.equal(plan.kind, "wt");
	assert.match(plan.command, /wt\.exe$/);
	assert.deepEqual(plan.args.slice(0, 7), ["-w", "0", "split-pane", "-V", "-d", "D:\\proj", "C:\\pi-bolt\\pi-bolt.exe"]);
	assert.deepEqual(plan.args.slice(7), ["--model", "p/m", "--", "hello world"]);
});

test("buildLaunchPlan: Windows outside Windows Terminal opens a console window", () => {
	const plan = buildLaunchPlan({
		cwd: "D:\\proj",
		command: "pi-bolt.exe",
		args: ["--model", "p/m"],
		platform: "win32",
		env: {},
	});
	assert.equal(plan.kind, "console");
	assert.equal(plan.command, "pi-bolt.exe");
	assert.deepEqual(plan.args, ["--model", "p/m"]);
});

test("buildLaunchPlan: Linux inside tmux splits horizontally with a quoted command", () => {
	const plan = buildLaunchPlan({
		cwd: "/home/u/proj",
		command: "pi",
		args: ["--model", "p/m", "--", "it's a prompt"],
		platform: "linux",
		env: { TMUX: "/tmp/tmux-1000/default,1,0" },
	});
	assert.equal(plan.kind, "tmux");
	assert.equal(plan.command, "tmux");
	assert.deepEqual(plan.args, [
		"split-window",
		"-h",
		"-c",
		"/home/u/proj",
		"-l",
		"50%",
		"pi --model p/m -- 'it'\\''s a prompt'",
	]);
});

test("buildLaunchPlan: Linux outside tmux yields a manual command", () => {
	const plan = buildLaunchPlan({
		cwd: "/home/u/proj",
		command: "pi",
		args: ["--model", "p/m"],
		platform: "linux",
		env: {},
	});
	assert.equal(plan.kind, "manual");
	assert.match(plan.display, /^cd \/home\/u\/proj && pi --model p\/m$/);
});

test("quoting helpers", () => {
	assert.equal(posixQuote("plain-arg_1"), "plain-arg_1");
	assert.equal(posixQuote("a b"), "'a b'");
	assert.equal(posixQuote("it's"), "'it'\\''s'");
	assert.equal(posixQuote(""), "''");
	assert.equal(displayQuote("simple/path"), "simple/path");
	assert.equal(displayQuote("a b"), '"a b"');
	assert.equal(displayQuote('say "hi"'), '"say \\"hi\\""');
	assert.equal(commandLine("pi", ["--model", "p/m", "--", "hi there"]), 'pi --model p/m -- "hi there"');
});
