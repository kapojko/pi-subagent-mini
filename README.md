# pi-subagent-mini

Minimal subagent extension for the [pi coding agent](https://pi.dev): pick a model, launch the same `pi`/`pi-bolt` in a split terminal pane, and — for templates such as `/sub-review` — feed it a shortened copy of the current session and bring its final answer back into the main session through a prompt snippet.

```
/sub [prompt]                pick a model, split the terminal, launch pi there with that model
/sub-review [extra focus]    same, plus shortened session digest + subagent-prompts/review.md
/sub-result [filter]         list finished runs; insert a result block into the editor

{{sub}}                      prompt snippet: newest result of any template
{{sub:review}}               prompt snippet: newest result of template "review"
{{sub:review:<runIdPrefix>}} prompt snippet: a specific run
```

No system prompt or tool changes in the main session; results attach to your prompt as text when you send it.

## Install

```bash
pi install D:/Home/pi-subagent-mini
```

Or during development:

```bash
pi -e ./extensions/subagent-mini/index.ts
```

## How it works

### 1. Model picker

Every `/sub*` command first opens a searchable model picker like Pi's own `/model` selector:

- fuzzy search by provider/model/name (type to filter),
- each row shows `provider/model`, context window, input/output price per Mtok, `reasoning`, and markers `current` / `last used`,
- the model you used last time with any `/sub*` command is preselected,
- for reasoning models a second picker asks for the thinking level (last used, else the main session's current level).

The choice is saved to `~/.pi/agent/subagent-mini.json` (see [Config](#config)). In non-interactive modes (`-p`, RPC) the picker cannot open: the remembered model is used if there is one, otherwise the command stops with an error.

### 2. Split terminal pane

The child is the *same* pi that is running now (`pi-bolt.exe` when you run Pi-Bolt, `pi` when installed as a command, or `node/bun <script>` in source checkouts), started at the session's working directory with the chosen model and thinking level.

| Where pi runs | What opens |
|---|---|
| Windows Terminal (`WT_SESSION` set) | `wt.exe -w 0 split-pane -V -d <cwd> …` — side-by-side split of the active tab |
| Windows elsewhere (conhost, VS Code, mintty) | a new console window |
| Linux / macOS inside tmux (`$TMUX` set) | `tmux split-window -h -c <cwd> -l 50% …` |
| anything else | no pane: a notification shows the exact command to run manually |

The pane is fire-and-forget (detached, pi keeps no handle); closing it is the terminal's business (`exit`, `Ctrl+Shift+W`, etc.). The child is a normal interactive pi session, saved under its own name (`subagent`, `subagent:review`, …) and resumable via `/resume`.

The parent also makes sure the child can load this extension and see the same agent directory: it forwards `--agent-dir` when it differs from the default `~/.pi/agent`, and passes `-e <this extension>` when the parent itself was started with `-e` / `--extension`.

### 3. Templates and the shortened session

Each `subagent-prompts/<name>.md` file in this repository becomes a command `/sub-<name>` (v1 ships `subagent-prompts/review.md` → `/sub-review`). `/reload` picks up added or edited templates. The directory is deliberately **not** named `prompts/`: that is a pi package conventional resource directory, so pi would additionally load the same files as native prompt templates (with `$1`-style arguments) and register a duplicate command whose `{{…}}` placeholders never render.

A templated run:

1. builds the **shortened-session digest** from `ctx.sessionManager.buildSessionProjection().messages` — exactly the model-facing view of the current branch (so compactions and context edits are already applied; nothing is unwound by hand). From that list the digest keeps:
   - compaction and branch summaries (what the model sees as earlier context),
   - user turns (text only; images become `[image]`),
   - final assistant answers (assistant messages **without tool calls**, text only),
   and drops the system prompt, thinking blocks, tool calls, tool results, custom/extension messages and `!` bash output;
2. renders the template body with the run's placeholders:

| Placeholder | Value |
|---|---|
| `{{session_file}}` | absolute path of the digest (`session.md` in the run directory) |
| `{{result_file}}` | absolute path the child will write its final answer to (`result.md`) |
| `{{cwd}}` | the session working directory |
| `{{args}}` | extra text typed after the command, e.g. `/sub-review focus on auth` (may be empty) |

3. launches the child with the rendered prompt (passed as a file via `--subagent-prompt`, so no shell/Windows Terminal quoting issues), the template's tool allowlist (frontmatter `tools:`), and `--subagent-result <result.md>`;
4. when the child run settles, the same extension running in the child writes its final assistant text to `result.md` (no thinking, no tool calls). Each new settled turn in the child refreshes `result.md`, so continuing the conversation there updates what the main session will attach.

### 4. Bringing the result back

The main session never gets the result injected automatically. Two user-controlled ways:

**Snippets** — expand in the `input` hook before the prompt reaches the model:

```text
Fix the issues from {{sub:review}} and add tests for the critical ones.
```

becomes `Fix the issues from` + a `<subagent-result template="review" run="…" at="…">…</subagent-result>` block + your text. Also `{{sub}}` (newest finished run of any template — including bare `/sub` runs, which are recorded under the template name `sub`) and `{{sub:review:20261215-1015}}` (run id prefix). A snippet with no matching finished run is left untouched and reported with a warning. Typing `{{` offers autocomplete for the available templates.

**Editor insertion** — `/sub-result` lists runs (template, time, id, ready/pending, model); picking one pastes the same result block into the editor so you can write your own prompt around it. `/sub-result review` filters by template or run id prefix.

Results are also plain files: `<agentDir>/subagent-mini/runs/<runId>/result.md`.

## Review template

`subagent-prompts/review.md` is a normal prompt file you can tune without touching the code. Its frontmatter:

```markdown
---
description: Review uncommitted repository changes (staged + unstaged) and report findings
tools: read,bash,grep,find,ls
---
```

- `description` is shown in command completion.
- `tools` becomes `--tools` for the child, so the review subagent literally has no `write`/`edit` tools (the prompt additionally forbids modifying the repo; a shell tool can still modify files if a model insists — the allowlist is the guard, the prompt is the rule). Shell names in it (`bash` / `powershell`) are resolved at launch to whichever shell tool the parent session has active (e.g. `powershell` under `defaultTools: ["-bash", "+powershell"]`), so write `bash` in the template and the child gets the same shell you use.
- Add any new `subagent-prompts/<name>.md` to create `/sub-<name>`.

The shipped prompt asks the agent to inspect `git status`, `git diff`, `git diff --cached` and untracked files, report findings only (severity-ordered, with file:line), and consult the digest path only if it needs the intent behind the changes.

## Files

```
~/.pi/agent/subagent-mini.json                     last selected model + thinking level
~/.pi/agent/subagent-mini/runs/<runId>/meta.json   template, time, model, session, cwd
~/.pi/agent/subagent-mini/runs/<runId>/session.md  shortened-session digest (templated runs)
~/.pi/agent/subagent-mini/runs/<runId>/prompt.md   prompt sent to the child (rendered template, or the initial prompt of a bare `/sub <prompt>`)
~/.pi/agent/subagent-mini/runs/<runId>/result.md   child's final answer (written on settle)
```

Bare `/sub` runs get a run directory too (template `sub`, no `session.md` digest, `prompt.md` only when you passed a prompt), so their outcomes are retrievable through `{{sub}}` and `/sub-result` like templated runs. Result files are written atomically (temp file + rename), so a snippet never picks up a half-written answer.

`<agentDir>` is Pi's agent directory (`~/.pi/agent` by default; respects `--agent-dir` / `PI_CODING_AGENT_DIR`). `<runId>` looks like `20261215-101530-review-ab12` (timestamp, template, 4 random hex chars), so lexical order is newest-first. No automatic cleanup in v1.

### Config

`~/.pi/agent/subagent-mini.json`, read on every call:

```json
{
	"lastModel": { "provider": "anthropic", "id": "claude-sonnet-4-5", "thinking": "high" }
}
```

`lastModel` is written by the picker only; unknown keys you add by hand are preserved on save. A missing or malformed file simply means no remembered model. `thinking` is omitted for non-reasoning models.

### Child flags

Registered by this extension for the child process; you normally never type them:

| Flag | Meaning |
|---|---|
| `--subagent-child` | marks the session as a subagent (footer shows `🤖 sub`, nested `/sub*` commands are refused) |
| `--subagent-prompt <file>` | send the file's contents as the first user message |
| `--subagent-result <file>` | write the final assistant text to the file on each non-aborted settle |

### Debug

`PI_SUBAGENT_DRY_RUN=1` skips spawning the pane and prints the exact launch command in the notification instead (useful without a supported terminal, or for scripted checks).

## Differences from the bundled `subagent` example

- Runs an **interactive** pi in a terminal pane you can watch, steer and continue, instead of a headless `--mode json -p` subprocess.
- Model is chosen with a picker and remembered; the child session's usage is not counted in the parent session's totals.
- Templates live in this repo's `subagent-prompts/` and commands are auto-registered as `/sub-<name>`.
- Results are attached by you (snippet or `/sub-result`), not injected automatically.

## Limits

- The picker needs interactive mode (`ctx.mode === "tui"`); in print/RPC mode the remembered model is used silently.
- `/sub-review` snapshot of the session is taken when the command runs; later turns in the main session are not in that run's digest.
- `{{sub}}` snippets resolve from finished runs only (`result.md` non-empty). A pending run warns and leaves the snippet unchanged.
- The digest keeps only text: images appear as `[image]`, thinking/tool traffic is dropped, user `!` bash commands are not included.
- `tools:` in a template is an allowlist for the child's tool declarations; a shell tool (`bash`/`powershell`) can still write to disk. Read-only behaviour therefore relies on the prompt plus omitting `edit`/`write`. If a template names a shell tool, it must be the one the parent session has active: `--tools` is a hard filter, and a shell-swapping extension (pi-powershell-mini) that replaces `bash` with `powershell` in the child can leave the allowlist naming a tool the child no longer has; subagent-mini rewrites shell names to the parent's active shell tool to prevent that.
- In Windows Terminal `wt.exe -w 0` targets the most recently used window; with several WT windows open the pane may land in another one. There is no tracking or cleanup of opened panes, and no automatic pruning of run directories.
- `PI_SUBAGENT_DRY_RUN=1` reports success without launching anything, so nothing will write `result.md`.
- Linux/macOS without tmux gets the manual command only (stub for future multiplexer/terminal support).
- Child usage is stored in the child's own session, not added to the main session's cost totals.
