import { describe, expect, it } from "vitest";
import {
	brainFolderOf,
	checkRootFolder,
	conflictPath,
	freePath,
	isConflictCopy,
	isUnder,
	safeFileName,
	safeSegment,
	titleFromBase,
} from "../src/paths";
import { getBlackopsId, markConflictCopy } from "../src/frontmatter";

describe("root folder checks", () => {
	it("refuses the vault root", () => {
		expect(checkRootFolder("", [])).not.toBeNull();
		expect(checkRootFolder("/", [])).not.toBeNull();
		expect(checkRootFolder("  //  ", [])).not.toBeNull();
	});
	it("refuses dot folders and ..", () => {
		expect(checkRootFolder(".obsidian", [])).not.toBeNull();
		expect(checkRootFolder("a/../b", [])).not.toBeNull();
	});
	it("refuses overlap with GitHub-synced folders, either way, any case", () => {
		expect(checkRootFolder("BlackOps", ["blackops"])).not.toBeNull();
		expect(checkRootFolder("BlackOps", ["BlackOps/Brain"])).not.toBeNull();
		expect(checkRootFolder("Notes/BlackOps", ["Notes"])).not.toBeNull();
		expect(checkRootFolder("BlackOps", ["BlackOpsOther", "Notes"])).toBeNull();
		expect(checkRootFolder("BlackOps", ["/"])).not.toBeNull();
	});
	it("accepts a normal folder", () => {
		expect(checkRootFolder("BlackOps", [])).toBeNull();
	});
});

describe("isUnder / brainFolderOf", () => {
	it("needs a real child path", () => {
		expect(isUnder("BlackOps/a.md", "BlackOps")).toBe(true);
		expect(isUnder("blackops/A/b.md", "BlackOps")).toBe(true);
		expect(isUnder("BlackOpsX/a.md", "BlackOps")).toBe(false);
		expect(isUnder("BlackOps", "BlackOps")).toBe(false);
		expect(isUnder("a.md", "")).toBe(false);
	});
	it("finds the brain folder", () => {
		expect(brainFolderOf("BlackOps/Lawn/Note.md", "BlackOps")).toBe("Lawn");
		expect(brainFolderOf("BlackOps/Lawn/sub/Note.md", "BlackOps")).toBe("Lawn");
		expect(brainFolderOf("BlackOps/Loose.md", "BlackOps")).toBeNull();
		expect(brainFolderOf("Other/Lawn/Note.md", "BlackOps")).toBeNull();
	});
});

describe("safe names", () => {
	it("never lets a server name escape the folder", () => {
		expect(safeFileName("../../etc/passwd.md", "x")).toBe("etc passwd.md");
		expect(safeFileName("a/b.md", "x")).toBe("a b.md");
		expect(safeFileName("..", "x")).toBe("x.md");
		expect(safeSegment(".hidden", "x")).toBe("hidden");
		expect(safeSegment("   ", "fallback")).toBe("fallback");
	});
});

describe("freePath", () => {
	it("adds the short id on a clash, case-insensitively", () => {
		const taken = new Set(["blackops/b/note.md"]);
		const t = (p: string): boolean => taken.has(p.toLowerCase());
		expect(freePath("BlackOps/B", "Other.md", "12345678abcd", t)).toBe("BlackOps/B/Other.md");
		expect(freePath("BlackOps/B", "Note.md", "12345678abcd", t)).toBe("BlackOps/B/Note (12345678).md");
		taken.add("blackops/b/note (12345678).md");
		expect(freePath("BlackOps/B", "Note.md", "12345678abcd", t)).toBe("BlackOps/B/Note (12345678) 2.md");
	});
	it("strips the clash suffix back off for the title", () => {
		expect(titleFromBase("Note (12345678)", "12345678abcd")).toBe("Note");
		expect(titleFromBase("Note (12345678)", "99999999")).toBe("Note (12345678)");
	});
});

describe("conflict copies", () => {
	it("names the copy next to the note and recognises it", () => {
		const p = conflictPath("BlackOps/B/Note.md", "Obsidian on iPhone", new Date(2026, 10, 21), () => false);
		expect(p).toBe("BlackOps/B/Note (conflict, Obsidian on iPhone, 2026-11-21).md");
		expect(isConflictCopy(p)).toBe(true);
		expect(isConflictCopy("BlackOps/B/Note.md")).toBe(false);
		const taken = new Set([p]);
		const p2 = conflictPath("BlackOps/B/Note.md", "Obsidian on iPhone", new Date(2026, 10, 21), (x) => taken.has(x));
		expect(p2).toBe("BlackOps/B/Note (conflict, Obsidian on iPhone, 2026-11-21) 2.md");
		expect(isConflictCopy(p2)).toBe(true);
	});
	it("keeps the copy from being synced as the note", () => {
		const text = "---\nblackops_id: abc\ntitle: x\n---\nbody\nblackops_id: not frontmatter\n";
		const copy = markConflictCopy(text);
		expect(getBlackopsId(copy)).toBeNull();
		expect(copy).toContain("blackops_conflict_of: abc");
		expect(copy).toContain("\nblackops_id: not frontmatter\n");
	});
});

describe("getBlackopsId", () => {
	it("reads plain and quoted ids from frontmatter only", () => {
		expect(getBlackopsId("---\nblackops_id: abc-1\n---\n")).toBe("abc-1");
		expect(getBlackopsId('---\r\ntitle: t\r\nblackops_id: "q1"\r\n---\r\nx')).toBe("q1");
		expect(getBlackopsId("no frontmatter\nblackops_id: x")).toBeNull();
		expect(getBlackopsId("---\ntitle: t\n---\nblackops_id: x")).toBeNull();
		expect(getBlackopsId("---\nblackops_id:\n---\n")).toBeNull();
	});
});
