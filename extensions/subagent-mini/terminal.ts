/**
 * Launching the child pi in a split terminal pane.
 *
 *   Windows + Windows Terminal (WT_SESSION set) → wt.exe split-pane -V (side by side)
 *   Windows elsewhere                          → new console window
 *   Linux / macOS inside tmux ($TMUX set)      → tmux split-window -h
 *   Anything else                              → no pane: report the exact command to run
 *
 * The child is the same pi binary that is running now: pi-bolt.exe, pi, or
 * `bun/node <entry>` when pi runs from source.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { basename, join } from "node:path";

export interface LaunchPlan {
	kind: "wt" | "console" | "tmux" | "manual";
	command: string;
	args: string[];
	cwd: string;
	/** Copyable command line (also used when kind is "manual"). */
	display: string;
}

export interface LaunchResult {
	ok: boolean;
	message: string;
	/** Present when no pane could be opened: the command the user can run manually. */
	manual?: string;
}

export interface Invocation {
	command: string;
	args: string[];
}

/**
 * Resolve how to invoke the same pi process again. Follows the logic of the
 * shipped subagent example: Bun-compiled binaries report their embedded entry
 * as argv[1] ("/$bunfs/root/..." or "B:/~BUN/root/..."), which is not a real
 * file; a real script path runs under process.execPath; generic node/bun
 * falls back to the `pi` command on PATH.
 */
export function getPiInvocation(
	extraArgs: string[],
	options: { argv?: string[]; execPath?: string; exists?: (path: string) => boolean } = {},
): Invocation {
	const argv = options.argv ?? process.argv;
	const execPath = options.execPath ?? process.execPath;
	const exists = options.exists ?? existsSync;

	const currentScript = argv[1];
	const isBunVirtualScript =
		currentScript !== undefined &&
		(currentScript.startsWith("/$bunfs/root/") || /^[A-Za-z]:[\\/]~BUN[\\/]root[\\/]/.test(currentScript));
	if (currentScript && !isBunVirtualScript && exists(currentScript)) {
		return { command: execPath, args: [currentScript, ...extraArgs] };
	}

	const execName = basename(execPath).toLowerCase();
	const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
	if (!isGenericRuntime) {
		return { command: execPath, args: extraArgs };
	}

	return { command: "pi", args: extraArgs };
}

export function wtPath(env: NodeJS.ProcessEnv = process.env): string {
	const localAppData = env.LOCALAPPDATA;
	const alias = localAppData ? join(localAppData, "Microsoft", "WindowsApps", "wt.exe") : undefined;
	return alias && existsSync(alias) ? alias : "wt.exe";
}

/** POSIX shell quoting for tmux's shell-command string. */
export function posixQuote(arg: string): string {
	if (arg === "") return "''";
	if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(arg)) return arg;
	return `'${arg.replace(/'/g, `'\\''`)}'`;
}

/** Best-effort readable quoting for display / manual runs. */
export function displayQuote(arg: string): string {
	const simple = /^[A-Za-z0-9_@%+=:,./\\-]+$/;
	if (arg !== "" && simple.test(arg)) return arg;
	return `"${arg.replace(/"/g, '\\"')}"`;
}

export function commandLine(command: string, args: readonly string[]): string {
	return [command, ...args].map(displayQuote).join(" ");
}

export interface LaunchPlanOptions {
	cwd: string;
	command: string;
	args: string[];
	platform?: NodeJS.Platform;
	env?: NodeJS.ProcessEnv;
}

export function buildLaunchPlan(options: LaunchPlanOptions): LaunchPlan {
	const platform = options.platform ?? process.platform;
	const env = options.env ?? process.env;
	const { cwd, command, args } = options;

	if (platform === "win32") {
		if (env.WT_SESSION) {
			const wt = wtPath(env);
			const wtArgs = ["-w", "0", "split-pane", "-V", "-d", cwd, command, ...args];
			return { kind: "wt", command: wt, args: wtArgs, cwd, display: commandLine(command, args) };
		}
		return { kind: "console", command, args, cwd, display: commandLine(command, args) };
	}

	if (env.TMUX) {
		const shellCommand = [command, ...args].map(posixQuote).join(" ");
		const tmuxArgs = ["split-window", "-h", "-c", cwd, "-l", "50%", shellCommand];
		return { kind: "tmux", command: "tmux", args: tmuxArgs, cwd, display: shellCommand };
	}

	return {
		kind: "manual",
		command,
		args,
		cwd,
		display: `cd ${displayQuote(cwd)} && ${commandLine(command, args)}`,
	};
}

/**
 * Fire-and-forget spawn: the child outlives pi. A launcher that neither errors
 * nor reports exit within 2 s is assumed to have started (wt.exe hands off to
 * the running terminal and returns at once). `windowsHide` must stay off for
 * the new-console-window path — it would hide the window we open.
 */
export function spawnDetached(
	command: string,
	args: string[],
	options: { cwd?: string; hide?: boolean } = {},
): Promise<{ ok: boolean; message: string }> {
	return new Promise((resolve) => {
		let child: ReturnType<typeof spawn>;
		try {
			child = spawn(command, args, {
				cwd: options.cwd,
				detached: true,
				stdio: "ignore",
				windowsHide: options.hide ?? false,
			});
		} catch (error) {
			resolve({ ok: false, message: error instanceof Error ? error.message : String(error) });
			return;
		}
		let settled = false;
		const finish = (result: { ok: boolean; message: string }) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(result);
		};
		const timer = setTimeout(() => finish({ ok: true, message: "" }), 2_000);
		child.on("error", (error) => finish({ ok: false, message: error.message }));
		child.on("close", () => finish({ ok: true, message: "" }));
		child.unref();
	});
}

export async function executeLaunch(plan: LaunchPlan): Promise<LaunchResult> {
	if (plan.kind === "manual") {
		return {
			ok: false,
			message: `no terminal pane available here; run this manually:\n${plan.display}`,
			manual: plan.display,
		};
	}
	const launch = await spawnDetached(plan.command, plan.args, {
		cwd: plan.cwd,
		hide: plan.kind !== "console",
	});
	if (!launch.ok) {
		return {
			ok: false,
			message: `could not open a pane (${launch.message}); run this manually:\n${plan.display}`,
			manual: plan.display,
		};
	}
	const where =
		plan.kind === "wt"
			? "Windows Terminal pane"
			: plan.kind === "tmux"
				? "tmux pane"
				: "new console window";
	return { ok: true, message: `subagent launched in a ${where}` };
}
