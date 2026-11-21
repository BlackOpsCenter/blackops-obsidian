// Path rules: everything the plugin touches stays under its root folder.

/** Collapse slashes and trim, like Obsidian's normalizePath (without the Unicode step). */
export function cleanPath(p: string): string {
	return p
		.replace(/\\/g, "/")
		.split("/")
		.map((s) => s.trim())
		.filter((s) => s.length > 0 && s !== ".")
		.join("/");
}

export function isUnder(path: string, folder: string): boolean {
	const p = cleanPath(path).toLowerCase();
	const f = cleanPath(folder).toLowerCase();
	if (!f) return false;
	return p.startsWith(f + "/");
}

export function foldersOverlap(a: string, b: string): boolean {
	const x = cleanPath(a).toLowerCase();
	const y = cleanPath(b).toLowerCase();
	if (!x || !y) return false;
	return x === y || x.startsWith(y + "/") || y.startsWith(x + "/");
}

/** Returns an error message, or null when `root` is an acceptable root folder. */
export function checkRootFolder(root: string, githubFolders: string[]): string | null {
	const raw = root.trim();
	const clean = cleanPath(raw);
	if (!clean || raw === "/") return "Pick a folder inside the vault, not the vault itself.";
	if (clean.split("/").some((s) => s === ".." || s.startsWith("."))) {
		return "The folder name can't start with a dot or contain '..'.";
	}
	for (const g of githubFolders) {
		const gc = cleanPath(g);
		if (gc === "" && g.trim() !== "") return "A GitHub-synced folder covers the whole vault, so there is no safe place for BlackOps notes.";
		if (gc && foldersOverlap(clean, gc)) return `The folder overlaps "${gc}", which you marked as synced by GitHub.`;
	}
	return null;
}

const UNSAFE = /[\\/:*?"<>|#^[\]]/g;

/** A single safe path segment (folder or file base name). */
export function safeSegment(name: string, fallback: string): string {
	const printable = Array.from(name, (ch) => (ch.charCodeAt(0) < 32 ? " " : ch)).join("");
	let s = printable.replace(UNSAFE, " ").replace(/\s+/g, " ").trim();
	s = s.replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
	if (!s || s === "..") s = fallback;
	return s.slice(0, 120);
}

/** A safe file name ending in .md, from the server's suggestion. Never contains a slash. */
export function safeFileName(fileName: string, fallback: string): string {
	const base = fileName.toLowerCase().endsWith(".md") ? fileName.slice(0, -3) : fileName;
	return safeSegment(base, fallback) + ".md";
}

export function dirname(path: string): string {
	const i = path.lastIndexOf("/");
	return i < 0 ? "" : path.slice(0, i);
}

export function basename(path: string): string {
	const name = path.slice(path.lastIndexOf("/") + 1);
	return name.toLowerCase().endsWith(".md") ? name.slice(0, -3) : name;
}

export function join(...parts: string[]): string {
	return cleanPath(parts.join("/"));
}

/** Folder of the brain a path belongs to (first segment below root), or null. */
export function brainFolderOf(path: string, root: string): string | null {
	if (!isUnder(path, root)) return null;
	const rel = cleanPath(path).slice(cleanPath(root).length + 1);
	const parts = rel.split("/");
	return parts.length >= 2 ? parts[0]! : null;
}

/** Strip the " (<first 8 of id>)" suffix the plugin adds on a name clash. */
export function titleFromBase(base: string, id: string | null): string {
	if (id) {
		const suffix = ` (${id.slice(0, 8)})`;
		if (base.endsWith(suffix)) return base.slice(0, -suffix.length);
	}
	return base;
}

/**
 * Pick a free path for note `id` in `dir`. `taken(path)` says whether a path is used
 * by something other than this note (compare case-insensitively: iOS, macOS and Windows do).
 */
export function freePath(dir: string, fileName: string, id: string, taken: (path: string) => boolean): string {
	const first = join(dir, fileName);
	if (!taken(first)) return first;
	const base = fileName.slice(0, -3);
	const short = id.slice(0, 8);
	const second = join(dir, `${base} (${short}).md`);
	if (!taken(second)) return second;
	for (let n = 2; ; n++) {
		const next = join(dir, `${base} (${short}) ${n}.md`);
		if (!taken(next)) return next;
	}
}

const CONFLICT_RE = / \(conflict, [^)]*, \d{4}-\d{2}-\d{2}\)( \d+)?$/;

export function isConflictCopy(path: string): boolean {
	return CONFLICT_RE.test(basename(path));
}

export function localDate(d: Date): string {
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${y}-${m}-${day}`;
}

/** "<name> (conflict, <device>, <YYYY-MM-DD>).md" next to `path`, free of clashes. */
export function conflictPath(path: string, device: string, date: Date, exists: (p: string) => boolean): string {
	const dir = dirname(path);
	const dev = safeSegment(device, "this device").replace(/[()]/g, "").replace(/,/g, " ");
	const base = `${basename(path)} (conflict, ${dev}, ${localDate(date)})`;
	let candidate = join(dir, base + ".md");
	for (let n = 2; exists(candidate); n++) candidate = join(dir, `${base} ${n}.md`);
	return candidate;
}
