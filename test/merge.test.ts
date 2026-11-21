import { describe, expect, it } from "vitest";
import { matchLines, merge3 } from "../src/merge";

const L = (...lines: string[]): string => lines.join("\n");

describe("matchLines", () => {
	it("finds a longest common subsequence", () => {
		const a = ["a", "b", "c", "a", "b", "b", "a"];
		const b = ["c", "b", "a", "b", "a", "c"];
		const m = matchLines(a, b);
		let count = 0;
		let last = -1;
		for (let i = 0; i < a.length; i++) {
			const j = m[i]!;
			if (j >= 0) {
				expect(a[i]).toBe(b[j]);
				expect(j).toBeGreaterThan(last);
				last = j;
				count++;
			}
		}
		expect(count).toBe(4);
	});
	it("handles empty sides", () => {
		expect(Array.from(matchLines([], ["x"]))).toEqual([]);
		expect(Array.from(matchLines(["x"], []))).toEqual([-1]);
	});
});

describe("merge3", () => {
	const base = L("---", "blackops_id: n1", "updated: 1", "---", "# Title", "one", "two", "three", "four", "");

	it("takes the only changed side", () => {
		const local = base.replace("two", "TWO");
		expect(merge3(base, local, base)).toEqual({ clean: true, text: local });
		expect(merge3(base, base, local)).toEqual({ clean: true, text: local });
	});

	it("merges edits in different places", () => {
		const local = base.replace("one", "one (local)");
		const server = base.replace("updated: 1", "updated: 2").replace("four", "four (server)");
		const r = merge3(base, local, server);
		expect(r).toEqual({
			clean: true,
			text: L("---", "blackops_id: n1", "updated: 2", "---", "# Title", "one (local)", "two", "three", "four (server)", ""),
		});
	});

	it("merges inserts and deletes", () => {
		const local = L("---", "blackops_id: n1", "updated: 1", "---", "# Title", "zero", "one", "two", "three", "four", "");
		const server = L("---", "blackops_id: n1", "updated: 1", "---", "# Title", "one", "two", "four", "five", "");
		const r = merge3(base, local, server);
		expect(r).toEqual({
			clean: true,
			text: L("---", "blackops_id: n1", "updated: 1", "---", "# Title", "zero", "one", "two", "four", "five", ""),
		});
	});

	it("accepts the same change on both sides", () => {
		const both = base.replace("three", "3");
		expect(merge3(base, both, both.replace("one", "1"))).toEqual({ clean: true, text: both.replace("one", "1") });
	});

	it("reports a conflict when both sides change the same line differently", () => {
		const local = base.replace("two", "two-local");
		const server = base.replace("two", "two-server");
		expect(merge3(base, local, server)).toEqual({ clean: false });
	});

	it("reports a conflict when both sides insert at the same spot", () => {
		const local = base.replace("four\n", "four\nlocal end\n");
		const server = base.replace("four\n", "four\nserver end\n");
		expect(merge3(base, local, server)).toEqual({ clean: false });
	});

	it("with an empty base, different texts conflict", () => {
		expect(merge3("", "a\nb", "a\nc")).toEqual({ clean: false });
	});

	it("handles large files", () => {
		const lines = Array.from({ length: 5000 }, (_, i) => `line ${i}`);
		const b = lines.join("\n");
		const local = [...lines];
		local[10] = "changed locally";
		const server = [...lines];
		server[4990] = "changed on server";
		const r = merge3(b, local.join("\n"), server.join("\n"));
		expect(r.clean).toBe(true);
		if (r.clean) {
			expect(r.text.split("\n")[10]).toBe("changed locally");
			expect(r.text.split("\n")[4990]).toBe("changed on server");
		}
	});
});
