---
description: Review uncommitted repository changes (staged + unstaged) and report findings
tools: read,bash,grep,find,ls
---

You are reviewing the current repository's uncommitted changes. You must not modify any files or repository state.

## Task

1. Inspect the changes:
   - `git status --short` for modified, staged and untracked files
   - `git diff` for unstaged changes
   - `git diff --cached` for staged changes
   - read untracked files that are part of the change set
   - read surrounding code as needed to judge correctness
2. Review the changes for bugs, correctness problems, regressions, missing edge cases, security issues and violations of the project's conventions.
3. Report findings only — do not fix anything.

## Rules

- Use read-only commands only (`git status`, `git diff`, `git log`, `git show`, file reads, searches). Never edit, write, stage, commit, stash, checkout or clean.
- Every finding must cite a file and line (or diff hunk) and explain why it matters.
- Order findings by severity: critical → major → minor → question.
- Do not report style nits unless they hide a correctness issue.
- If the changes look fine, say so explicitly and list what you verified.
- Be concise.

## Context

- Repository working directory: {{cwd}}
- Shortened session digest (compaction summaries, user turns, final assistant answers only): {{session_file}}
  Read it only if you need the intent or discussion behind the changes — it can be large.
- Extra focus requested by the user (may be empty): {{args}}
