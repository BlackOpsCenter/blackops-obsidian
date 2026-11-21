// Minimal YAML frontmatter reading: just enough to find blackops_id.

function frontmatterRange(text: string): { start: number; end: number } | null {
	const t = text.startsWith("﻿") ? 1 : 0;
	if (!text.startsWith("---", t)) return null;
	const firstNl = text.indexOf("\n", t);
	if (firstNl < 0 || text.slice(t + 3, firstNl).trim() !== "") return null;
	const re = /\n(---|\.\.\.)[ \t]*(\r?\n|$)/g;
	re.lastIndex = firstNl;
	const m = re.exec(text);
	if (!m) return null;
	return { start: firstNl + 1, end: m.index + 1 };
}

function unquote(v: string): string {
	const s = v.trim();
	if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) return s.slice(1, -1);
	return s;
}

/** The blackops_id from the file's frontmatter, or null. */
export function getBlackopsId(text: string): string | null {
	const r = frontmatterRange(text);
	if (!r) return null;
	for (const line of text.slice(r.start, r.end).split(/\r?\n/)) {
		const m = /^blackops_id:\s*(.*?)\s*(#.*)?$/.exec(line);
		if (m) {
			const v = unquote(m[1] ?? "");
			return v.length > 0 ? v : null;
		}
	}
	return null;
}

/** For a conflict copy: rename blackops_id to blackops_conflict_of so the copy is never synced as the note. */
export function markConflictCopy(text: string): string {
	const r = frontmatterRange(text);
	if (!r) return text;
	const head = text.slice(r.start, r.end).replace(/^blackops_id:/m, "blackops_conflict_of:");
	return text.slice(0, r.start) + head + text.slice(r.end);
}
