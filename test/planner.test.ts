import { describe, expect, it } from "vitest";
import { planPull, planPush, type PullContext, type PushContext } from "../src/planner";
import type { NoteRecord, RemoteNote } from "../src/types";

const note = (over: Partial<RemoteNote> = {}): RemoteNote => ({
	id: "aaaaaaaa-1111",
	brain_id: "b1",
	title: "Note",
	deleted: false,
	updated_at: "2026-11-21T10:00:00Z",
	file_name: "Note.md",
	content: "---\nblackops_id: aaaaaaaa-1111\n---\nserver\n",
	...over,
});

const rec = (over: Partial<NoteRecord> = {}): NoteRecord => ({
	brainId: "b1",
	path: "BlackOps/Lawn/Note.md",
	updatedAt: "2026-11-20T10:00:00Z",
	hash: "h-old",
	base: "old",
	syncedName: "Note",
	...over,
});

const pullCtx = (over: Partial<PullContext> = {}): PullContext => ({
	root: "BlackOps",
	brainFolders: { b1: "Lawn", b2: "Work" },
	activeBrains: new Set(["b1"]),
	records: {},
	adopted: {},
	localHashes: {},
	existing: [],
	serverHashes: { "aaaaaaaa-1111": "h-server" },
	...over,
});

describe("planPull", () => {
	it("writes a new note into its brain folder", () => {
		expect(planPull([note()], pullCtx())).toEqual([{ kind: "write", note: note(), path: "BlackOps/Lawn/Note.md" }]);
	});

	it("skips brains not synced here", () => {
		const a = planPull([note({ brain_id: "b2" })], pullCtx());
		expect(a[0]!.kind).toBe("skip");
	});

	it("adds the short id when another file has the name", () => {
		const a = planPull([note()], pullCtx({ existing: ["BlackOps/Lawn/note.md"] }));
		expect(a).toEqual([{ kind: "write", note: note(), path: "BlackOps/Lawn/Note (aaaaaaaa).md" }]);
	});

	it("keeps two new notes with the same name apart within one batch", () => {
		const n2 = note({ id: "bbbbbbbb-2222" });
		const a = planPull([note(), n2], pullCtx());
		expect(a.map((x) => ("path" in x ? x.path : ""))).toEqual(["BlackOps/Lawn/Note.md", "BlackOps/Lawn/Note (bbbbbbbb).md"]);
	});

	it("overwrites an unedited mapped file wherever it lives under root, renaming on a title change", () => {
		const r = rec({ path: "BlackOps/Moved/Old.md", hash: "h-local" });
		const a = planPull(
			[note({ file_name: "New.md", title: "New" })],
			pullCtx({ records: { "aaaaaaaa-1111": r }, existing: [r.path], localHashes: { [r.path]: "h-local" } }),
		);
		expect(a).toEqual([
			{ kind: "write", note: note({ file_name: "New.md", title: "New" }), path: "BlackOps/Moved/New.md", from: "BlackOps/Moved/Old.md" },
		]);
	});

	it("does not rename a clash-suffixed file back and forth", () => {
		const r = rec({ path: "BlackOps/Lawn/Note (aaaaaaaa).md", hash: "h-local" });
		const a = planPull(
			[note()],
			pullCtx({
				records: { "aaaaaaaa-1111": r },
				existing: [r.path, "BlackOps/Lawn/Note.md"],
				localHashes: { [r.path]: "h-local" },
			}),
		);
		expect(a).toEqual([{ kind: "write", note: note(), path: r.path, from: undefined }]);
	});

	it("only records when the text is already the same", () => {
		const r = rec({ hash: "h-x" });
		const a = planPull([note()], pullCtx({ records: { "aaaaaaaa-1111": r }, existing: [r.path], localHashes: { [r.path]: "h-server" } }));
		expect(a[0]!.kind).toBe("record");
	});

	it("merges when both sides changed", () => {
		const r = rec();
		const a = planPull([note()], pullCtx({ records: { "aaaaaaaa-1111": r }, existing: [r.path], localHashes: { [r.path]: "h-edited" } }));
		expect(a).toEqual([{ kind: "merge", note: note(), path: r.path, from: undefined, base: "old" }]);
	});

	it("leaves a local edit alone when the server has nothing new", () => {
		const r = rec({ updatedAt: note().updated_at });
		const a = planPull([note()], pullCtx({ records: { "aaaaaaaa-1111": r }, existing: [r.path], localHashes: { [r.path]: "h-edited" } }));
		expect(a[0]!.kind).toBe("skip");
	});

	it("adopts a downloaded file with the same blackops_id", () => {
		const p = "BlackOps/Lawn/Note.md";
		const same = planPull([note()], pullCtx({ adopted: { "aaaaaaaa-1111": p }, existing: [p], localHashes: { [p]: "h-server" } }));
		expect(same).toEqual([{ kind: "record", note: note(), path: p, from: undefined }]);
		const differs = planPull([note()], pullCtx({ adopted: { "aaaaaaaa-1111": p }, existing: [p], localHashes: { [p]: "h-zip" } }));
		expect(differs).toEqual([{ kind: "merge", note: note(), path: p, from: undefined, base: null }]);
	});

	it("trashes deleted notes, forgets missing ones", () => {
		const r = rec();
		expect(planPull([note({ deleted: true })], pullCtx({ records: { "aaaaaaaa-1111": r }, existing: [r.path] }))).toEqual([
			{ kind: "trash", id: "aaaaaaaa-1111", path: r.path },
		]);
		expect(planPull([note({ deleted: true })], pullCtx({ records: { "aaaaaaaa-1111": r } }))).toEqual([
			{ kind: "forget", id: "aaaaaaaa-1111" },
		]);
		expect(planPull([note({ deleted: true })], pullCtx())[0]!.kind).toBe("skip");
	});

	it("never plans a path outside root, even for a hostile file name or folder", () => {
		const a = planPull(
			[note({ file_name: "../../Secrets.md" })],
			pullCtx({ brainFolders: { b1: "../.." } }),
		);
		const path = (a[0] as { path: string }).path;
		expect(path.startsWith("BlackOps/")).toBe(true);
		expect(path).not.toContain("..");
	});
});

const pushCtx = (over: Partial<PushContext> = {}): PushContext => ({
	root: "BlackOps",
	brainIdByFolder: { lawn: "b1" },
	activeBrains: new Set(["b1"]),
	records: { "aaaaaaaa-1111": rec() },
	exists: () => false,
	...over,
});

const withId = "---\nblackops_id: aaaaaaaa-1111\n---\nlocal\n";

describe("planPush", () => {
	it("ignores anything outside root, non-notes and conflict copies", () => {
		expect(planPush("Elsewhere/Note.md", withId, "h", pushCtx()).kind).toBe("none");
		expect(planPush("BlackOps/Lawn/pic.png", "x", "h", pushCtx()).kind).toBe("none");
		expect(planPush("BlackOps/Lawn/Note (conflict, Mac, 2026-11-21).md", "x", "h", pushCtx()).kind).toBe("none");
	});

	it("PUTs a changed mapped note with base_updated_at", () => {
		expect(planPush("BlackOps/Lawn/Note.md", withId, "h-new", pushCtx())).toEqual({
			kind: "put",
			id: "aaaaaaaa-1111",
			path: "BlackOps/Lawn/Note.md",
			title: "Note",
			content: withId,
			hash: "h-new",
			baseUpdatedAt: "2026-11-20T10:00:00Z",
		});
	});

	it("does nothing when the hash matches the last sync", () => {
		expect(planPush("BlackOps/Lawn/Note.md", withId, "h-old", pushCtx()).kind).toBe("none");
	});

	it("PUTs a rename with the new title, without the clash suffix", () => {
		const records = { "aaaaaaaa-1111": rec({ path: "BlackOps/Lawn/Renamed (aaaaaaaa).md" }) };
		const a = planPush("BlackOps/Lawn/Renamed (aaaaaaaa).md", withId, "h-old", pushCtx({ records }));
		expect(a).toMatchObject({ kind: "put", title: "Renamed" });
	});

	it("stays quiet while blocked, until the text changes", () => {
		const records = { "aaaaaaaa-1111": rec({ blocked: { hash: "h-b", code: "secret", message: "m" } }) };
		expect(planPush("BlackOps/Lawn/Note.md", withId, "h-b", pushCtx({ records })).kind).toBe("none");
		expect(planPush("BlackOps/Lawn/Note.md", withId, "h-c", pushCtx({ records })).kind).toBe("put");
	});

	it("POSTs a new note in a brain folder, titled by its file name", () => {
		expect(planPush("BlackOps/Lawn/Fresh idea.md", "hello", "h", pushCtx())).toEqual({
			kind: "post",
			brainId: "b1",
			path: "BlackOps/Lawn/Fresh idea.md",
			title: "Fresh idea",
			content: "hello",
			hash: "h",
		});
	});

	it("does not POST loose notes, unknown folders or off brains", () => {
		expect(planPush("BlackOps/Loose.md", "x", "h", pushCtx()).kind).toBe("none");
		expect(planPush("BlackOps/Other/X.md", "x", "h", pushCtx()).kind).toBe("none");
		expect(planPush("BlackOps/Lawn/X.md", "x", "h", pushCtx({ activeBrains: new Set() })).kind).toBe("none");
	});

	it("treats a mapped file whose frontmatter lost its id as the same note", () => {
		expect(planPush("BlackOps/Lawn/Note.md", "no frontmatter now", "h2", pushCtx()).kind).toBe("put");
	});

	it("does not sync a duplicate of a synced note", () => {
		const a = planPush("BlackOps/Lawn/Note copy.md", withId, "h", pushCtx({ exists: (p) => p === "BlackOps/Lawn/Note.md" }));
		expect(a).toEqual({ kind: "none", reason: "copy of a synced note" });
	});

	it("leaves an unknown blackops_id to the next pull", () => {
		const a = planPush("BlackOps/Lawn/Z.md", "---\nblackops_id: zzz\n---\n", "h", pushCtx());
		expect(a.kind).toBe("none");
	});

	it("DELETEs a removed mapped file", () => {
		expect(planPush("BlackOps/Lawn/Note.md", null, null, pushCtx())).toEqual({
			kind: "delete",
			id: "aaaaaaaa-1111",
			path: "BlackOps/Lawn/Note.md",
		});
		expect(planPush("BlackOps/Lawn/Unknown.md", null, null, pushCtx()).kind).toBe("none");
	});
});

import { planFullPassCleanup, type CleanupContext } from "../src/planner";

describe("planFullPassCleanup", () => {
	const ctx = (over: Partial<CleanupContext> = {}): CleanupContext => ({
		root: "BlackOps",
		passBrains: new Set(["b1"]),
		seen: new Set(["seen-1"]),
		records: {
			"seen-1": rec({ path: "BlackOps/Lawn/A.md" }),
			"gone-1": rec({ path: "BlackOps/Lawn/B.md" }),
			"other-brain": rec({ brainId: "b2", path: "BlackOps/Work/C.md" }),
			held: rec({ path: "BlackOps/Lawn/D.md" }),
		},
		unmapped: {
			"BlackOps/Lawn/Zip only.md": "zip-gone",
			"BlackOps/Lawn/Zip kept.md": "seen-1",
			"BlackOps/Work/Zip other.md": "zip-other",
		},
		brainIdByFolder: { lawn: "b1", work: "b2" },
		hold: new Set(["held"]),
		...over,
	});

	it("trashes files the full feed did not return for the brains it covered", () => {
		expect(planFullPassCleanup(ctx())).toEqual([
			{ path: "BlackOps/Lawn/B.md", id: "gone-1" },
			{ path: "BlackOps/Lawn/Zip only.md", id: null },
		]);
	});

	it("leaves brains outside the pass alone (e.g. a brain that turned GitHub-synced)", () => {
		expect(planFullPassCleanup(ctx({ passBrains: new Set(["b3"]) }))).toEqual([]);
	});
});
