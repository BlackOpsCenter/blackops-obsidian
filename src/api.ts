// BlackOps Center API client. The HTTP function is injected: Obsidian's requestUrl
// in the plugin, a fake in tests.

import type { Brain, RemoteNote } from "./types";

export interface HttpRequest {
	url: string;
	method: "GET" | "POST" | "PUT" | "DELETE";
	headers: Record<string, string>;
	body?: string;
}

export interface HttpResponse {
	status: number;
	/** Parsed JSON body, or null when the body is not JSON. */
	json: unknown;
}

export type HttpSend = (req: HttpRequest) => Promise<HttpResponse>;

/** A non-2xx answer from the server. */
export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly code: string | undefined,
		message: string,
		readonly body: Record<string, unknown>,
	) {
		super(message);
		this.name = "ApiError";
	}
	get fixUrl(): string | undefined {
		const v = this.body["fix_url"];
		return typeof v === "string" ? v : undefined;
	}
	get note(): RemoteNote | undefined {
		return isRemoteNote(this.body["note"]) ? this.body["note"] : undefined;
	}
}

function isObject(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function isRemoteNote(v: unknown): v is RemoteNote {
	return (
		isObject(v) &&
		typeof v["id"] === "string" &&
		typeof v["brain_id"] === "string" &&
		typeof v["title"] === "string" &&
		typeof v["deleted"] === "boolean" &&
		typeof v["updated_at"] === "string" &&
		typeof v["file_name"] === "string" &&
		typeof v["content"] === "string"
	);
}

function isBrain(v: unknown): v is Brain {
	return (
		isObject(v) &&
		typeof v["id"] === "string" &&
		typeof v["name"] === "string" &&
		(v["sync"] === "plugin" || v["sync"] === "github") &&
		typeof v["folder"] === "string"
	);
}

export function normalizeBaseUrl(url: string): string | null {
	const s = url.trim().replace(/\/+$/, "");
	try {
		const u = new URL(s);
		if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return null;
		return u.origin + u.pathname.replace(/\/+$/, "");
	} catch {
		return null;
	}
}

export class BlackOpsApi {
	constructor(
		private readonly send: HttpSend,
		private readonly base: string,
		private readonly secret: string,
	) {}

	private async call(method: HttpRequest["method"], path: string, body?: unknown): Promise<Record<string, unknown>> {
		const headers: Record<string, string> = { Authorization: `Bearer ${this.secret}`, Accept: "application/json" };
		if (body !== undefined) headers["Content-Type"] = "application/json";
		const res = await this.send({
			url: this.base + path,
			method,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const json = isObject(res.json) ? res.json : {};
		if (res.status >= 200 && res.status < 300) return json;
		const code = typeof json["code"] === "string" ? json["code"] : undefined;
		const msg = typeof json["error"] === "string" ? json["error"] : `BlackOps answered ${res.status}`;
		throw new ApiError(res.status, code, msg, json);
	}

	async me(): Promise<{ deviceId: string; deviceName: string }> {
		const j = await this.call("GET", "/api/obsidian/me");
		const str = (v: unknown): string => (typeof v === "string" || typeof v === "number" ? String(v) : "");
		return { deviceId: str(j["device_id"]), deviceName: str(j["device_name"]) };
	}

	async brains(): Promise<Brain[]> {
		const j = await this.call("GET", "/api/obsidian/brains");
		const list = Array.isArray(j["brains"]) ? j["brains"] : [];
		return list.filter(isBrain);
	}

	async changes(since: string | null, brainIds: string[], limit = 200): Promise<{ notes: RemoteNote[]; nextCursor: string | null; hasMore: boolean }> {
		const q = new URLSearchParams();
		if (since) q.set("since", since);
		q.set("brains", brainIds.join(","));
		q.set("limit", String(limit));
		const j = await this.call("GET", `/api/obsidian/changes?${q.toString()}`);
		const notes = Array.isArray(j["notes"]) ? j["notes"].filter(isRemoteNote) : [];
		// The cursor goes back exactly as the server gave it.
		const nextCursor = typeof j["next_cursor"] === "string" && j["next_cursor"] !== "" ? j["next_cursor"] : since;
		return { notes, nextCursor, hasMore: j["has_more"] === true };
	}

	async putNote(id: string, content: string, title: string, baseUpdatedAt: string): Promise<RemoteNote> {
		const j = await this.call("PUT", `/api/obsidian/notes/${encodeURIComponent(id)}`, {
			content,
			title,
			base_updated_at: baseUpdatedAt,
		});
		return this.noteFrom(j);
	}

	async postNote(brainId: string, title: string, content: string): Promise<RemoteNote> {
		const j = await this.call("POST", "/api/obsidian/notes", { brain_id: brainId, title, content });
		return this.noteFrom(j);
	}

	async deleteNote(id: string): Promise<void> {
		await this.call("DELETE", `/api/obsidian/notes/${encodeURIComponent(id)}`);
	}

	private noteFrom(j: Record<string, unknown>): RemoteNote {
		if (!isRemoteNote(j["note"])) throw new ApiError(200, "bad_response", "BlackOps sent an unexpected answer.", j);
		return j["note"];
	}
}
