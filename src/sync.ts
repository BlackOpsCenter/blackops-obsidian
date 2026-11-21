// The Obsidian side of syncing: reads/writes vault files and calls the API,
// using the pure planners for every decision.

import { Notice, TFile, TFolder, Vault, normalizePath, type TAbstractFile } from "obsidian";
import { ApiError, type BlackOpsApi } from "./api";
import { sha256Hex } from "./crypto";
import { getBlackopsId, markConflictCopy } from "./frontmatter";
import { merge3 } from "./merge";
import { basename, cleanPath, conflictPath, dirname, isUnder, titleFromBase } from "./paths";
import { findRecordByPath, planFullPassCleanup, planPull, planPush, type PullAction, type PushAction } from "./planner";
import { activeBrainIds } from "./state";
import type { NoteRecord, RemoteNote } from "./types";
import type BlackOpsPlugin from "./main";
import { ConfirmDeleteModal } from "./modals";

const PUSH_DELAY_MS = 5000;
const FIRST_SYNC_NOTICE_AT = 50;
/** How often to re-read every note, which is how hard deletes are noticed. */
const FULL_PASS_EVERY_MS = 24 * 60 * 60 * 1000;

const lc = (p: string): string => cleanPath(p).toLowerCase();

export class SyncEngine {
	/** Paths the plugin is writing right now; vault events for them are ignored. */
	private writing = new Set<string>();
	private timers = new Map<string, number>();
	/** Paths whose push failed for a passing reason (network); retried on the next pull. */
	private retry = new Set<string>();
	private pendingDeletes = new Map<string, string>();
	private queue: Promise<void> = Promise.resolve();
	busy = false;

	constructor(private readonly plugin: BlackOpsPlugin) {}

	private get app() {
		return this.plugin.app;
	}
	private get root(): string {
		return cleanPath(this.plugin.settings.rootFolder);
	}
	private get state() {
		return this.plugin.state;
	}

	/** Run jobs one at a time so pulls and pushes never race. */
	private enqueue(job: () => Promise<void>): Promise<void> {
		const run = async (): Promise<void> => {
			this.busy = true;
			this.plugin.refreshStatus();
			try {
				await job();
			} catch (e) {
				await this.plugin.handleError(e);
			} finally {
				this.busy = false;
				await this.plugin.saveAll();
				this.plugin.refreshStatus();
			}
		};
		this.queue = this.queue.then(run, run);
		return this.queue;
	}

	// ---------- vault events ----------

	isOwnWrite(path: string): boolean {
		return this.writing.has(lc(path));
	}

	onChange(file: TAbstractFile): void {
		if (!(file instanceof TFile) || this.isOwnWrite(file.path) || !isUnder(file.path, this.root)) return;
		this.schedule(file.path);
	}

	onDelete(file: TAbstractFile): void {
		if (this.isOwnWrite(file.path)) return;
		if (file instanceof TFolder) {
			for (const r of Object.values(this.state.notes)) if (isUnder(r.path, file.path)) this.schedule(r.path);
			return;
		}
		if (isUnder(file.path, this.root)) this.schedule(file.path);
	}

	onRename(file: TAbstractFile, oldPath: string): void {
		if (this.isOwnWrite(file.path) || this.isOwnWrite(oldPath)) return;
		const oldUnder = isUnder(oldPath, this.root);
		const newUnder = isUnder(file.path, this.root);
		if (file instanceof TFolder) {
			for (const r of Object.values(this.state.notes)) {
				if (!isUnder(r.path, oldPath)) continue;
				const moved = cleanPath(file.path + "/" + cleanPath(r.path).slice(cleanPath(oldPath).length + 1));
				if (newUnder) {
					r.path = moved;
					this.schedule(moved);
				} else {
					this.schedule(r.path); // moved out of the BlackOps folder: counts as a delete
				}
			}
			void this.plugin.saveAll();
			return;
		}
		if (!(file instanceof TFile)) return;
		if (oldUnder && newUnder) {
			const id = findRecordByPath(this.state.notes, oldPath);
			if (id) {
				this.state.notes[id]!.path = file.path;
				void this.plugin.saveAll();
			}
			this.schedule(file.path);
		} else if (oldUnder) {
			this.schedule(oldPath); // left the BlackOps folder: counts as a delete
		} else if (newUnder) {
			this.schedule(file.path);
		}
	}

	private schedule(path: string): void {
		if (!this.plugin.signedIn) return;
		const key = cleanPath(path);
		const t = this.timers.get(key);
		if (t !== undefined) window.clearTimeout(t);
		this.timers.set(
			key,
			window.setTimeout(() => {
				this.timers.delete(key);
				void this.enqueue(() => this.pushPath(key));
			}, PUSH_DELAY_MS),
		);
	}

	/** Push everything still waiting (on unload). */
	flushAll(): Promise<void> {
		const paths = [...this.timers.keys()];
		for (const t of this.timers.values()) window.clearTimeout(t);
		this.timers.clear();
		if (paths.length === 0 || !this.plugin.signedIn) return this.queue;
		return this.enqueue(async () => {
			for (const p of paths) await this.pushPath(p, false);
		});
	}

	cancelAll(): void {
		for (const t of this.timers.values()) window.clearTimeout(t);
		this.timers.clear();
		this.retry.clear();
		this.pendingDeletes.clear();
	}

	// ---------- file helpers (all guarded to the root folder) ----------

	private guard(path: string): string {
		const p = normalizePath(path);
		if (!isUnder(p, this.root)) throw new Error(`Refusing to touch ${p}: outside the BlackOps folder.`);
		return p;
	}

	private hold(paths: string[]): () => void {
		const keys = paths.map(lc);
		for (const k of keys) this.writing.add(k);
		return () => window.setTimeout(() => keys.forEach((k) => this.writing.delete(k)), 1000);
	}

	private fileAt(path: string): TFile | null {
		const f = this.app.vault.getAbstractFileByPath(normalizePath(path));
		return f instanceof TFile ? f : null;
	}

	private async ensureFolder(dir: string): Promise<void> {
		const target = cleanPath(dir);
		if (lc(target) !== lc(this.root)) this.guard(target + "/x");
		const parts = target.split("/");
		for (let i = 1; i <= parts.length; i++) {
			const sub = parts.slice(0, i).join("/");
			if (i < this.root.split("/").length) continue; // above the root: only ever created as part of root itself
			const existing = this.app.vault.getAbstractFileByPath(sub);
			if (existing instanceof TFolder) continue;
			if (existing) throw new Error(`${sub} is a file, not a folder.`);
			await this.app.vault.createFolder(sub);
		}
	}

	private async writeFile(path: string, content: string): Promise<void> {
		const p = this.guard(path);
		await this.ensureFolder(dirname(p));
		const release = this.hold([p]);
		try {
			const f = this.fileAt(p);
			if (f) await this.app.vault.modify(f, content);
			else await this.app.vault.create(p, content);
		} finally {
			release();
		}
	}

	private async moveFile(from: string, to: string): Promise<void> {
		const a = this.guard(from);
		const b = this.guard(to);
		const f = this.fileAt(a);
		if (!f) return;
		await this.ensureFolder(dirname(b));
		const release = this.hold([a, b]);
		try {
			// vault.rename, not fileManager.renameFile: that one rewrites links in notes outside our folder.
			await this.app.vault.rename(f, b);
		} finally {
			release();
		}
	}

	private async trashFile(path: string): Promise<void> {
		const f = this.fileAt(this.guard(path));
		if (!f) return;
		const release = this.hold([f.path]);
		try {
			// Follows the user's "deleted files" preference (system trash, vault trash, or delete).
			await this.app.fileManager.trashFile(f);
		} finally {
			release();
		}
	}

	/** Lists files inside the BlackOps folder only, without walking the rest of the vault. */
	private filesUnderRoot(): TFile[] {
		const root = this.rootFolder();
		if (!root) return [];
		const files: TFile[] = [];
		Vault.recurseChildren(root, (f) => {
			if (f instanceof TFile && isUnder(f.path, this.root)) files.push(f);
		});
		return files;
	}

	/** Finds the BlackOps folder, matching each path segment without regard to case like isUnder does. */
	private rootFolder(): TFolder | null {
		let folder: TFolder = this.app.vault.getRoot();
		for (const seg of cleanPath(this.root).toLowerCase().split("/")) {
			if (!seg) return null;
			const next = folder.children.find((c): c is TFolder => c instanceof TFolder && c.name.toLowerCase() === seg);
			if (!next) return null;
			folder = next;
		}
		return folder === this.app.vault.getRoot() ? null : folder;
	}

	private setRecord(note: RemoteNote, path: string, syncedText: string, hash: string): void {
		this.state.notes[note.id] = {
			brainId: note.brain_id,
			path,
			updatedAt: note.updated_at,
			hash,
			base: syncedText,
			syncedName: titleFromBase(basename(path), note.id),
		};
	}

	// ---------- pull ----------

	private pullWaiting = false;

	pull(): Promise<void> {
		if (!this.plugin.signedIn || this.pullWaiting) return this.queue;
		this.pullWaiting = true;
		return this.enqueue(() => {
			this.pullWaiting = false;
			return this.pullNow();
		});
	}

	private async pullNow(): Promise<void> {
		const api = this.plugin.api();
		if (!api) return;
		this.state.brains = await api.brains();
		// The brains list is the source of truth for sync mode; a brain switched back to
		// plugin sync is no longer stopped.
		this.state.stoppedBrains = this.state.stoppedBrains.filter((id) =>
			this.state.brains.some((b) => b.id === id && b.sync === "github"),
		);
		const active = activeBrainIds(this.plugin.settings, this.state);
		const key = active.join(",");
		// A changed set of brains (new, switched on, or switched from GitHub to plugin sync)
		// starts a full pass, and so does a day without one.
		if (key !== this.state.cursorKey || Date.now() - (this.state.lastFullPass ?? 0) > FULL_PASS_EVERY_MS) {
			this.state.cursor = null;
			this.state.cursorKey = key;
		}
		if (active.length > 0) {
			const full = this.state.cursor === null;
			const first = Object.keys(this.state.notes).length === 0 && full;
			const seen = new Set<string>();
			let notice: Notice | null = null;
			let done = 0;
			let since = this.state.cursor;
			for (;;) {
				const page = await api.changes(since, active);
				if (first && !notice && (page.hasMore || page.notes.length >= FIRST_SYNC_NOTICE_AT)) {
					notice = new Notice("BlackOps: first sync…", 0);
				}
				for (const n of page.notes) seen.add(n.id);
				await this.applyPull(api, page.notes, new Set(active));
				done += page.notes.length;
				notice?.setMessage(`BlackOps: first sync, ${done} notes so far…`);
				if (page.hasMore && page.nextCursor === since) throw new Error("BlackOps sent more changes without a new cursor.");
				// Sent back exactly as the server gave it.
				since = page.nextCursor;
				this.state.cursor = since;
				await this.plugin.saveAll();
				if (!page.hasMore) break;
			}
			if (full) {
				await this.cleanupAfterFullPass(new Set(active), seen);
				this.state.lastFullPass = Date.now();
			}
			if (notice) {
				notice.setMessage(`BlackOps: first sync done, ${done} notes.`);
				window.setTimeout(() => notice?.hide(), 4000);
			}
		}
		this.state.lastSync = Date.now();
		this.state.lastError = null;
		const again = [...this.retry];
		this.retry.clear();
		for (const p of again) await this.pushPath(p);
	}

	private async cleanupAfterFullPass(passBrains: Set<string>, seen: Set<string>): Promise<void> {
		const mapped = new Set(Object.values(this.state.notes).map((r) => lc(r.path)));
		const unmapped: Record<string, string> = {};
		for (const f of this.filesUnderRoot()) {
			if (f.extension !== "md" || mapped.has(lc(f.path))) continue;
			const id = getBlackopsId(await this.app.vault.read(f));
			if (id) unmapped[f.path] = id;
		}
		const brainIdByFolder: Record<string, string> = {};
		for (const b of this.state.brains) brainIdByFolder[b.folder.toLowerCase()] = b.id;
		const gone = planFullPassCleanup({
			root: this.root,
			passBrains,
			seen,
			records: this.state.notes,
			unmapped,
			brainIdByFolder,
			hold: new Set(this.pendingDeletes.values()),
		});
		let trashed = 0;
		for (const g of gone) {
			if (this.fileAt(g.path)) {
				await this.trashFile(g.path);
				trashed++;
			}
			if (g.id) delete this.state.notes[g.id];
		}
		if (trashed > 0) {
			new Notice(`BlackOps: moved ${trashed} file${trashed === 1 ? "" : "s"} to the trash: deleted in BlackOps or moved to a brain this device doesn't sync.`, 10000);
		}
	}

	private async applyPull(api: BlackOpsApi, notes: RemoteNote[], active: Set<string>): Promise<void> {
		const held = new Set(this.pendingDeletes.values());
		notes = notes.filter((n) => !held.has(n.id));
		if (notes.length === 0) return;

		const files = this.filesUnderRoot();
		const existing = files.map((f) => f.path);
		const mapped = new Set(Object.values(this.state.notes).map((r) => lc(r.path)));
		const adopted: Record<string, string> = {};
		if (notes.some((n) => !this.state.notes[n.id])) {
			for (const f of files) {
				if (f.extension !== "md" || mapped.has(lc(f.path))) continue;
				const id = getBlackopsId(await this.app.vault.read(f));
				if (id && !adopted[id]) adopted[id] = f.path;
			}
		}
		const localHashes: Record<string, string> = {};
		const serverHashes: Record<string, string> = {};
		for (const n of notes) {
			serverHashes[n.id] = await sha256Hex(n.content);
			const r = this.state.notes[n.id];
			for (const p of [r?.path, adopted[n.id]]) {
				const f = p ? this.fileAt(p) : null;
				if (f && p && localHashes[p] === undefined) localHashes[p] = await sha256Hex(await this.app.vault.read(f));
			}
		}
		const actions = planPull(notes, {
			root: this.root,
			brainFolders: Object.fromEntries(this.state.brains.map((b) => [b.id, b.folder])),
			activeBrains: active,
			records: this.state.notes,
			adopted,
			localHashes,
			existing,
			serverHashes,
		});
		for (const a of actions) await this.applyPullAction(api, a, serverHashes);
	}

	private async applyPullAction(api: BlackOpsApi, a: PullAction, serverHashes: Record<string, string>): Promise<void> {
		switch (a.kind) {
			case "write":
				if (a.from) await this.moveFile(a.from, a.path);
				await this.writeFile(a.path, a.note.content);
				this.setRecord(a.note, a.path, a.note.content, serverHashes[a.note.id]!);
				return;
			case "record":
				if (a.from) await this.moveFile(a.from, a.path);
				this.setRecord(a.note, a.path, a.note.content, serverHashes[a.note.id]!);
				return;
			case "merge": {
				if (a.from) await this.moveFile(a.from, a.path);
				const f = this.fileAt(a.path);
				const local = f ? await this.app.vault.read(f) : "";
				await this.reconcile(api, a.note, a.path, local, a.base);
				return;
			}
			case "trash":
				await this.trashFile(a.path);
				delete this.state.notes[a.id];
				return;
			case "forget":
				delete this.state.notes[a.id];
				return;
			case "skip":
				return;
		}
	}

	/**
	 * Local and server both changed. Clean three-way merge -> save it both ways.
	 * Otherwise the server text keeps the file name and the local text goes to a conflict copy.
	 */
	private async reconcile(api: BlackOpsApi, server: RemoteNote, path: string, local: string, base: string | null): Promise<void> {
		const merged = base === null ? null : merge3(base, local, server.content);
		if (merged && merged.clean) {
			await this.writeFile(path, merged.text);
			const hash = await sha256Hex(merged.text);
			if (merged.text === server.content) {
				this.setRecord(server, path, server.content, hash);
				return;
			}
			try {
				const saved = await api.putNote(server.id, merged.text, titleFromBase(basename(path), server.id), server.updated_at);
				this.setRecord(saved, path, merged.text, hash);
				return;
			} catch (e) {
				if (!(e instanceof ApiError) || e.code !== "conflict") {
					// Keep the merged text locally; record the server copy as base so the next push retries.
					this.setRecord(server, path, server.content, await sha256Hex(server.content));
					this.retry.add(path);
					throw e;
				}
				// Changed again meanwhile: fall through to a conflict copy of the merged text.
				local = merged.text;
				server = e.note ?? server;
			}
		}
		const copy = conflictPath(path, this.plugin.settings.deviceName, new Date(), (p) => this.fileAt(p) !== null);
		await this.writeFile(copy, markConflictCopy(local));
		await this.writeFile(path, server.content);
		this.setRecord(server, path, server.content, await sha256Hex(server.content));
		new Notice(`BlackOps: "${basename(path)}" changed here and in BlackOps. Kept the BlackOps version; your text is in "${basename(copy)}".`, 10000);
	}

	// ---------- push ----------

	private pushContext() {
		const active = new Set(activeBrainIds(this.plugin.settings, this.state));
		const brainIdByFolder: Record<string, string> = {};
		for (const b of this.state.brains) if (b.sync === "plugin") brainIdByFolder[b.folder.toLowerCase()] = b.id;
		return {
			root: this.root,
			brainIdByFolder,
			activeBrains: active,
			records: this.state.notes,
			exists: (p: string) => this.fileAt(p) !== null,
		};
	}

	private async pushPath(path: string, interactive = true): Promise<void> {
		const api = this.plugin.api();
		if (!api || !isUnder(path, this.root)) return;
		const f = this.fileAt(path);
		const content = f ? await this.app.vault.read(f) : null;
		const hash = content === null ? null : await sha256Hex(content);
		const action = planPush(path, content, hash, this.pushContext());
		try {
			await this.applyPush(api, action, interactive);
		} catch (e) {
			if (e instanceof ApiError) await this.handleWriteError(api, e, action);
			else {
				this.retry.add(path);
				throw e;
			}
		}
	}

	private async applyPush(api: BlackOpsApi, a: PushAction, interactive: boolean): Promise<void> {
		switch (a.kind) {
			case "none":
				return;
			case "put": {
				const saved = await api.putNote(a.id, a.content, a.title, a.baseUpdatedAt);
				this.setRecord(saved, a.path, a.content, a.hash);
				return;
			}
			case "post": {
				const blocked = this.state.blockedNew[a.path];
				if (blocked && blocked.hash === a.hash) return;
				const created = await api.postNote(a.brainId, a.title, a.content);
				delete this.state.blockedNew[a.path];
				await this.writeFile(a.path, created.content);
				this.setRecord(created, a.path, created.content, await sha256Hex(created.content));
				return;
			}
			case "delete":
				this.pendingDeletes.set(a.path, a.id);
				if (interactive) await this.confirmDeletes(api);
				return;
		}
	}

	private async confirmDeletes(api: BlackOpsApi): Promise<void> {
		// Let other deletes from the same action (a folder, a multi-select) join this one.
		await new Promise((r) => window.setTimeout(r, 300));
		const batch = [...this.pendingDeletes.entries()];
		if (batch.length === 0) return;
		this.pendingDeletes.clear();
		const yes = this.plugin.settings.askBeforeDelete
			? await new ConfirmDeleteModal(this.app, batch.map(([p]) => basename(p))).ask()
			: true;
		for (const [path, id] of batch) {
			const rec = this.state.notes[id];
			if (!rec) continue;
			if (yes) {
				try {
					await api.deleteNote(id);
				} catch (e) {
					if (!(e instanceof ApiError) || e.status !== 404 || !(await this.plugin.tokenStillValid(api))) throw e;
				}
				delete this.state.notes[id];
			} else {
				// Put the note back as it was last synced.
				const target = this.fileAt(rec.path) ? path : rec.path;
				if (!this.fileAt(target)) await this.writeFile(target, rec.base);
				rec.path = target;
			}
		}
	}

	private async handleWriteError(api: BlackOpsApi, e: ApiError, a: PushAction): Promise<void> {
		if (a.kind === "none" || a.kind === "delete") throw e;
		const brainId = a.kind === "post" ? a.brainId : this.state.notes[a.id]?.brainId;
		if (e.code === "conflict" && a.kind === "put" && e.note) {
			const rec = this.state.notes[a.id];
			await this.reconcile(api, e.note, a.path, a.content, rec ? rec.base : null);
			return;
		}
		if (e.code === "github_synced") {
			if (brainId && !this.state.stoppedBrains.includes(brainId)) this.state.stoppedBrains.push(brainId);
			new Notice("BlackOps: this brain is now synced by GitHub, so this device stopped syncing it.", 10000);
			return;
		}
		if (e.code === "held" || e.code === "secret") {
			if (a.kind === "put") {
				const rec = this.state.notes[a.id];
				if (rec) rec.blocked = { hash: a.hash, code: e.code, message: e.message };
			} else {
				this.state.blockedNew[a.path] = { hash: a.hash, message: e.message };
			}
			new Notice(`BlackOps did not save "${basename(a.path)}": ${e.message} It stays here; edit it to try again.`, 15000);
			return;
		}
		if (e.status === 404 && a.kind === "put" && (await this.plugin.tokenStillValid(api))) {
			delete this.state.notes[a.id];
			new Notice(`BlackOps: "${basename(a.path)}" is no longer in BlackOps. The file here was left as is.`, 10000);
			return;
		}
		if (e.status >= 500) this.retry.add(a.path);
		throw e;
	}

	/** Forget everything about synced notes (sign out). Files stay where they are. */
	reset(): void {
		this.cancelAll();
	}
}

export type { NoteRecord };
