/**
 * Shortened-session digest.
 *
 * Built from the session projection — the model-facing message list Pi builds
 * from the active branch after compaction and context edits are applied — so
 * there is no manual unwinding of compacted history here. From that list the
 * digest keeps only:
 *   - compaction / branch summaries (the model's view of earlier context)
 *   - user turns (text only)
 *   - final assistant answers (assistant messages with no tool calls, text only)
 * Everything else (system prompt, thinking, tool calls, tool results, custom
 * and extension messages) is dropped.
 */

export interface DigestMessage {
	role: string;
	content?: unknown;
	summary?: string;
	stopReason?: string;
}

export interface DigestMeta {
	sessionId?: string;
	sessionName?: string;
	sessionFile?: string;
	cwd?: string;
	generatedAt?: string;
}

/** Visible text of a message: string content or its text blocks (images noted, thinking/tool calls dropped). */
export function contentText(content: unknown): string {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const typed = block as { type?: unknown; text?: unknown };
		if (typed.type === "text" && typeof typed.text === "string") {
			const text = typed.text.trim();
			if (text !== "") parts.push(text);
		} else if (typed.type === "image") {
			parts.push("[image]");
		}
	}
	return parts.join("\n\n").trim();
}

/** Assistant message that is a final answer: no tool calls, not an error/abort/pending, text present. */
export function isFinalAssistant(message: DigestMessage): boolean {
	if (message.role !== "assistant") return false;
	if (message.stopReason === "error" || message.stopReason === "aborted" || message.stopReason === "pending") return false;
	if (Array.isArray(message.content)) {
		const hasToolCall = message.content.some(
			(block) => !!block && typeof block === "object" && (block as { type?: unknown }).type === "toolCall",
		);
		if (hasToolCall) return false;
	}
	return contentText(message.content) !== "";
}

export function buildDigest(messages: readonly DigestMessage[], meta: DigestMeta = {}): string {
	const sections: string[] = [];

	for (const message of messages) {
		if (message.role === "compactionSummary") {
			const summary = typeof message.summary === "string" ? message.summary.trim() : "";
			if (summary !== "") sections.push(`## Earlier context (compacted summary)\n\n${summary}`);
			continue;
		}
		if (message.role === "branchSummary") {
			const summary = typeof message.summary === "string" ? message.summary.trim() : "";
			if (summary !== "") sections.push(`## Branch summary\n\n${summary}`);
			continue;
		}
		if (message.role === "user") {
			const text = contentText(message.content);
			if (text !== "") sections.push(`## User\n\n${text}`);
			continue;
		}
		if (message.role === "assistant") {
			if (!isFinalAssistant(message)) continue;
			sections.push(`## Assistant\n\n${contentText(message.content)}`);
		}
	}

	const header = ["# Session digest", ""];
	if (meta.sessionId) header.push(`- Session ID: ${meta.sessionId}`);
	if (meta.sessionName) header.push(`- Session name: ${meta.sessionName}`);
	if (meta.cwd) header.push(`- Working directory: ${meta.cwd}`);
	if (meta.generatedAt) header.push(`- Generated: ${meta.generatedAt}`);
	if (meta.sessionFile) header.push(`- Source session: ${meta.sessionFile}`);
	header.push("- Contents: compacted context summaries, user turns, final assistant answers (no tool calls, no thinking)");

	const body = sections.length > 0 ? sections.join("\n\n") : "(no user turns or final assistant answers)";
	return `${header.join("\n")}\n\n---\n\n${body}\n`;
}

/**
 * The last final assistant answer in the projection — what a settled child run
 * returns as its answer. Uses the same strict rules as the digest (see
 * isFinalAssistant): messages carrying tool calls and error/aborted/pending
 * turns are skipped, so an aborted or garbled turn can never become the result.
 */
export function finalAnswerText(messages: readonly DigestMessage[]): string | undefined {
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		const message = messages[index];
		if (!message || !isFinalAssistant(message)) continue;
		return contentText(message.content);
	}
	return undefined;
}
