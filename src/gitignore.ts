// Lines to add to a vault's .gitignore so git never commits BlackOps notes or plugin state.

function escapeEntry(path: string): string {
	let s = path.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
	s = s.replace(/([*?[\]])/g, "\\$1");
	if (s.startsWith("#") || s.startsWith("!")) s = "\\" + s;
	if (s.endsWith(" ")) s = s.slice(0, -1) + "\\ ";
	return `/${s}/`;
}

/** Entries for the given folders, as root-anchored directory patterns. */
export function gitignoreEntries(folders: string[]): string[] {
	return folders.map(escapeEntry);
}

/** The text to append to `existing` (empty string when every entry is already there). */
export function gitignoreAppend(existing: string, entries: string[]): string {
	const have = new Set(existing.split(/\r?\n/).map((l) => l.trim()));
	const missing = entries.filter((e) => !have.has(e) && !have.has(e.slice(1)) && !have.has(e.slice(0, -1)));
	if (missing.length === 0) return "";
	const lead = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
	return lead + "# BlackOps Center (synced by the plugin, not by git)\n" + missing.join("\n") + "\n";
}
