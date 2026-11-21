import { describe, expect, it } from "vitest";
import { cleanDeviceName, defaultDeviceName, type PlatformFlags } from "../src/device";
import { gitignoreAppend, gitignoreEntries } from "../src/gitignore";
import { ApiError, BlackOpsApi, normalizeBaseUrl, type HttpRequest, type HttpResponse } from "../src/api";

const flags = (over: Partial<PlatformFlags>): PlatformFlags => ({
	isIosApp: false,
	isAndroidApp: false,
	isPhone: false,
	isTablet: false,
	isMacOS: false,
	isWin: false,
	isLinux: false,
	...over,
});

describe("device name", () => {
	it("defaults from the platform", () => {
		expect(defaultDeviceName(flags({ isIosApp: true, isPhone: true }))).toBe("Obsidian on iPhone");
		expect(defaultDeviceName(flags({ isIosApp: true, isTablet: true }))).toBe("Obsidian on iPad");
		expect(defaultDeviceName(flags({ isMacOS: true }))).toBe("Obsidian on Mac");
		expect(defaultDeviceName(flags({ isWin: true }))).toBe("Obsidian on Windows");
	});
	it("is one line, at most 80 chars", () => {
		expect(cleanDeviceName("  a\nb  ", "x")).toBe("a b");
		expect(cleanDeviceName("y".repeat(100), "x")).toHaveLength(80);
		expect(cleanDeviceName("   ", "x")).toBe("x");
	});
});

describe("gitignore", () => {
	const entries = gitignoreEntries(["BlackOps", ".obsidian/plugins/blackops-center"]);
	it("anchors folders", () => {
		expect(entries).toEqual(["/BlackOps/", "/.obsidian/plugins/blackops-center/"]);
	});
	it("appends only missing lines", () => {
		expect(gitignoreAppend("", entries)).toBe(
			"# BlackOps Center (synced by the plugin, not by git)\n/BlackOps/\n/.obsidian/plugins/blackops-center/\n",
		);
		expect(gitignoreAppend("node_modules\n/BlackOps/\n", entries)).toBe(
			"# BlackOps Center (synced by the plugin, not by git)\n/.obsidian/plugins/blackops-center/\n",
		);
		expect(gitignoreAppend("x", ["/BlackOps/"])).toBe("\n# BlackOps Center (synced by the plugin, not by git)\n/BlackOps/\n");
		expect(gitignoreAppend("BlackOps/\n.obsidian/plugins/blackops-center/", entries)).toBe("");
	});
});

describe("api client against a fake server", () => {
	const calls: HttpRequest[] = [];
	const fake = async (req: HttpRequest): Promise<HttpResponse> => {
		calls.push(req);
		const url = new URL(req.url);
		if (req.headers["Authorization"] !== "Bearer s3cret") return { status: 404, json: { error: "Unknown device" } };
		if (url.pathname === "/api/obsidian/changes") {
			const since = url.searchParams.get("since");
			const note = { id: since ?? "n0", brain_id: "b1", title: "T", deleted: false, updated_at: "u", file_name: "T.md", content: "c" };
			return { status: 200, json: { notes: [note, { junk: true }], next_cursor: since ? "c2" : "c1", has_more: !since } };
		}
		if (url.pathname === "/api/obsidian/notes/n1" && req.method === "PUT") {
			const body = JSON.parse(req.body ?? "{}") as { base_updated_at: string };
			if (body.base_updated_at === "old") {
				return { status: 409, json: { error: "Changed", code: "conflict", note: { id: "n1", brain_id: "b1", title: "T", deleted: false, updated_at: "new", file_name: "T.md", content: "server" } } };
			}
			return { status: 422, json: { error: "Looks like a key", code: "secret", error_code: "SECRET_DETECTED" } };
		}
		if (url.pathname === "/api/obsidian/brains") return { status: 403, json: { error: "Upgrade", code: "not_paid", fix_url: "/admin/billing" } };
		return { status: 500, json: null };
	};

	it("pages changes and drops malformed notes", async () => {
		const api = new BlackOpsApi(fake, "https://example.test", "s3cret");
		const first = await api.changes(null, ["b1", "b2"]);
		expect(first).toMatchObject({ nextCursor: "c1", hasMore: true });
		expect(first.notes).toHaveLength(1);
		expect(calls.at(-1)!.url).toBe("https://example.test/api/obsidian/changes?brains=b1%2Cb2&limit=200");
		const second = await api.changes("c1", ["b1"]);
		expect(second).toMatchObject({ nextCursor: "c2", hasMore: false });
		// A timestamptz cursor reaches the server byte for byte.
		const ts = "2026-11-21 10:00:00.123456+00";
		await api.changes(ts, ["b1"]);
		expect(new URL(calls.at(-1)!.url).searchParams.get("since")).toBe(ts);
	});

	it("turns error bodies into ApiError with code, note and fix_url", async () => {
		const api = new BlackOpsApi(fake, "https://example.test", "s3cret");
		const conflict = await api.putNote("n1", "x", "T", "old").catch((e: unknown) => e);
		expect(conflict).toBeInstanceOf(ApiError);
		expect((conflict as ApiError).code).toBe("conflict");
		expect((conflict as ApiError).note?.content).toBe("server");
		const secret = (await api.putNote("n1", "x", "T", "now").catch((e: unknown) => e)) as ApiError;
		expect([secret.status, secret.code, secret.message]).toEqual([422, "secret", "Looks like a key"]);
		const paid = (await api.brains().catch((e: unknown) => e)) as ApiError;
		expect([paid.status, paid.code, paid.fixUrl]).toEqual([403, "not_paid", "/admin/billing"]);
		const bad = (await new BlackOpsApi(fake, "https://example.test", "nope").me().catch((e: unknown) => e)) as ApiError;
		expect(bad.status).toBe(404);
	});

	it("only accepts https base URLs", () => {
		expect(normalizeBaseUrl("https://www.blackopscenter.com/")).toBe("https://www.blackopscenter.com");
		expect(normalizeBaseUrl("http://www.blackopscenter.com")).toBeNull();
		expect(normalizeBaseUrl("https://u:p@x.com")).toBeNull();
		expect(normalizeBaseUrl("nonsense")).toBeNull();
	});
});

import { activeBrainIds, defaultSettings, emptyState } from "../src/state";

describe("activeBrainIds", () => {
	it("keeps plugin brains that are on and not stopped", () => {
		const settings = { ...defaultSettings("d"), disabledBrains: ["b3"] };
		const state = emptyState();
		const brain = (id: string, sync: "plugin" | "github") => ({ id, name: id, site_id: "s", site_name: "S", sync, folder: id });
		state.brains = [brain("b2", "plugin"), brain("b1", "plugin"), brain("b3", "plugin"), brain("g", "github"), brain("b4", "plugin")];
		state.stoppedBrains = ["b4"];
		expect(activeBrainIds(settings, state)).toEqual(["b1", "b2"]);
	});
});
