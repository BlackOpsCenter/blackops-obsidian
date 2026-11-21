// Pure sync planning: given what is local and what changed, decide what to do.
// The Obsidian glue gathers the inputs (file lists, hashes) and carries out the actions.

import { getBlackopsId } from "./frontmatter";
import {
	basename,
	brainFolderOf,
	cleanPath,
	dirname,
	freePath,
	isConflictCopy,
	isUnder,
	join,
	safeFileName,
	safeSegment,
	titleFromBase,
} from "./paths";
import type { NoteRecord, RemoteNote } from "./types";

const lc = (p: string): string => cleanPath(p).toLowerCase();

export function findRecordByPath(records: Record<string, NoteRecord>, path: string): string | null {
	const key = lc(path);
	for (const [id, r] of Object.entries(records)) if (lc(r.path) === key) return id;
	return null;
}

// ---------- pull ----------

export interface PullContext {
	root: string;
	/** brain id -> folder name from the server. */
	brainFolders: Record<string, string>;
	/** Brains this device syncs (plugin-synced, switched on, not stopped). */
	activeBrains: Set<string>;
	records: Record<string, NoteRecord>;
	/** blackops_id -> path, for files under root that carry an id but have no record (e.g. from a zip download). */
	adopted: Record<string, string>;
	/** path -> sha256 of the file's current text, for the files named by records/adopted. */
	localHashes: Record<string, string>;
	/** Every file path currently under root. */
	existing: string[];
	/** note id -> sha256 of the server content. */
	serverHashes: Record<string, string>;
}

export type PullAction =
	/** Local copy is unchanged since the last sync (or absent): write the server text. `from` = rename first. */
	| { kind: "write"; note: RemoteNote; path: string; from?: string }
	/** Local text already equals the server's: just record it (renaming if `from`). */
	| { kind: "record"; note: RemoteNote; path: string; from?: string }
	/** Local has edits not yet pushed and the server changed too: three-way merge. `base` null = no common base. */
	| { kind: "merge"; note: RemoteNote; path: string; from?: string; base: string | null }
	| { kind: "trash"; id: string; path: string }
	| { kind: "forget"; id: string }
	| { kind: "skip"; id: string; reason: string };

export function planPull(notes: RemoteNote[], ctx: PullContext): PullAction[] {
	const taken = new Set(ctx.existing.map(lc));
	const actions: PullAction[] = [];
	for (const note of notes) {
		if (!ctx.activeBrains.has(note.brain_id)) {
			actions.push({ kind: "skip", id: note.id, reason: "brain not synced on this device" });
			continue;
		}
		const rec = ctx.records[note.id];
		let current: string | null = null;
		if (rec && isUnder(rec.path, ctx.root) && taken.has(lc(rec.path))) current = rec.path;
		else if (ctx.adopted[note.id] && isUnder(ctx.adopted[note.id]!, ctx.root)) current = ctx.adopted[note.id]!;

		if (note.deleted) {
			if (current) {
				taken.delete(lc(current));
				actions.push({ kind: "trash", id: note.id, path: current });
			} else if (rec) actions.push({ kind: "forget", id: note.id });
			else actions.push({ kind: "skip", id: note.id, reason: "deleted and not here" });
			continue;
		}

		const folder = safeSegment(ctx.brainFolders[note.brain_id] ?? "", "Brain " + note.brain_id.slice(0, 8));
		const dir = current ? dirname(current) : join(ctx.root, folder);
		const fileName = safeFileName(note.file_name || note.title + ".md", "Untitled");
		const own = current ? lc(current) : null;
		const path = freePath(dir, fileName, note.id, (p) => lc(p) !== own && taken.has(lc(p)));
		if (current && lc(current) !== lc(path)) taken.delete(lc(current));
		taken.add(lc(path));
		const from = current && current !== path ? current : undefined;

		if (!current) {
			actions.push({ kind: "write", note, path });
			continue;
		}
		const localHash = ctx.localHashes[current];
		const serverHash = ctx.serverHashes[note.id];
		if (localHash !== undefined && localHash === serverHash) {
			actions.push({ kind: "record", note, path, from });
		} else if (rec && localHash === rec.hash) {
			actions.push({ kind: "write", note, path, from });
		} else if (rec && note.updated_at === rec.updatedAt) {
			// Server has nothing new; the local edit will be pushed.
			if (from) actions.push({ kind: "record", note, path, from });
			else actions.push({ kind: "skip", id: note.id, reason: "local edit waiting to push" });
		} else {
			actions.push({ kind: "merge", note, path, from, base: rec ? rec.base : null });
		}
	}
	return actions;
}

// ---------- push ----------

export interface PushContext {
	root: string;
	/** lowercase folder name -> brain id (plugin-synced brains only). */
	brainIdByFolder: Record<string, string>;
	activeBrains: Set<string>;
	records: Record<string, NoteRecord>;
	exists: (path: string) => boolean;
}

export type PushAction =
	| { kind: "none"; reason: string }
	| { kind: "put"; id: string; path: string; title: string; content: string; hash: string; baseUpdatedAt: string }
	| { kind: "post"; brainId: string; path: string; title: string; content: string; hash: string }
	| { kind: "delete"; id: string; path: string };

/** `content`/`hash` null means the file at `path` is gone. */
export function planPush(path: string, content: string | null, hash: string | null, ctx: PushContext): PushAction {
	if (!isUnder(path, ctx.root)) return { kind: "none", reason: "outside the BlackOps folder" };
	if (!path.toLowerCase().endsWith(".md")) return { kind: "none", reason: "not a note" };
	if (isConflictCopy(path)) return { kind: "none", reason: "conflict copy" };

	if (content === null || hash === null) {
		const id = findRecordByPath(ctx.records, path);
		if (!id) return { kind: "none", reason: "not synced" };
		if (!ctx.activeBrains.has(ctx.records[id]!.brainId)) return { kind: "none", reason: "brain not synced" };
		return { kind: "delete", id, path };
	}

	const fmId = getBlackopsId(content);
	let id: string | null = null;
	if (fmId) {
		if (!ctx.records[fmId]) return { kind: "none", reason: "unknown blackops_id; the next pull adopts it" };
		id = fmId;
	} else {
		id = findRecordByPath(ctx.records, path);
	}

	if (id) {
		const rec = ctx.records[id]!;
		if (!ctx.activeBrains.has(rec.brainId)) return { kind: "none", reason: "brain not synced" };
		if (lc(rec.path) !== lc(path) && ctx.exists(rec.path)) {
			return { kind: "none", reason: "copy of a synced note" };
		}
		const title = titleFromBase(basename(path), id);
		const renamed = title !== rec.syncedName;
		if (!renamed && hash === rec.hash) return { kind: "none", reason: "unchanged" };
		if (!renamed && rec.blocked && rec.blocked.hash === hash) return { kind: "none", reason: "blocked until edited" };
		return { kind: "put", id, path, title, content, hash, baseUpdatedAt: rec.updatedAt };
	}

	const folder = brainFolderOf(path, ctx.root);
	const brainId = folder ? ctx.brainIdByFolder[folder.toLowerCase()] : undefined;
	if (!brainId || !ctx.activeBrains.has(brainId)) return { kind: "none", reason: "not in a synced brain folder" };
	return { kind: "post", brainId, path, title: basename(path), content, hash };
}

// ---------- full pass cleanup ----------

export interface CleanupContext {
	root: string;
	/** Brains the full pass covered. */
	passBrains: Set<string>;
	/** Every note id the full pass returned (deleted or not). */
	seen: Set<string>;
	records: Record<string, NoteRecord>;
	/** path -> blackops_id, for files under root that carry an id but have no record. */
	unmapped: Record<string, string>;
	/** lowercase folder name -> brain id. */
	brainIdByFolder: Record<string, string>;
	/** Note ids to leave alone (e.g. a delete waiting for the user's answer). */
	hold: Set<string>;
}

/**
 * After a full pass (no cursor): notes hard-deleted in BlackOps, or moved to a brain this
 * device doesn't sync, never come back as deleted. Any local file whose blackops_id the
 * feed didn't return for its brain goes to the trash. `id` set = also forget that record.
 */
export function planFullPassCleanup(ctx: CleanupContext): { path: string; id: string | null }[] {
	const out: { path: string; id: string | null }[] = [];
	for (const [id, r] of Object.entries(ctx.records)) {
		if (!ctx.passBrains.has(r.brainId) || ctx.seen.has(id) || ctx.hold.has(id)) continue;
		if (!isUnder(r.path, ctx.root)) continue;
		out.push({ path: r.path, id });
	}
	for (const [path, bid] of Object.entries(ctx.unmapped)) {
		if (ctx.seen.has(bid) || ctx.records[bid] || ctx.hold.has(bid) || isConflictCopy(path)) continue;
		const folder = brainFolderOf(path, ctx.root);
		const brain = folder ? ctx.brainIdByFolder[folder.toLowerCase()] : undefined;
		if (brain && ctx.passBrains.has(brain)) out.push({ path, id: null });
	}
	return out;
}
