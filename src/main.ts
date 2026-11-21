import { Notice, Platform, Plugin, requestUrl } from "obsidian";
import { ApiError, BlackOpsApi, normalizeBaseUrl, type HttpSend } from "./api";
import { isValidSecret, linkCode, makeSecret, sha256Hex } from "./crypto";
import { cleanDeviceName, defaultDeviceName } from "./device";
import { gitignoreAppend, gitignoreEntries } from "./gitignore";
import { LinkModal } from "./modals";
import { checkRootFolder, cleanPath } from "./paths";
import { BlackOpsSettingTab } from "./settings";
import { SECRET_KEY, defaultSettings, emptyState, type PluginData, type Settings, type SyncState } from "./state";
import { SyncEngine } from "./sync";

const PULL_EVERY_MS = 60_000;
const LINK_POLL_MS = 3_000;
const LINK_TIMEOUT_MS = 10 * 60_000;

const send: HttpSend = async (req) => {
	const res = await requestUrl({ url: req.url, method: req.method, headers: req.headers, body: req.body, throw: false });
	let json: unknown = null;
	try {
		json = res.json;
	} catch {
		json = null;
	}
	return { status: res.status, json };
};

export default class BlackOpsPlugin extends Plugin {
	settings!: Settings;
	state!: SyncState;
	engine!: SyncEngine;
	private secret: string | null = null;
	private statusEl: HTMLElement | null = null;
	private settingTab: BlackOpsSettingTab | null = null;
	private linking: { cancel: () => void } | null = null;

	get deviceDefault(): string {
		return defaultDeviceName(Platform);
	}

	get signedIn(): boolean {
		return this.secret !== null;
	}

	get canStoreSecret(): boolean {
		return typeof this.app.saveLocalStorage === "function" && typeof this.app.loadLocalStorage === "function";
	}

	async onload(): Promise<void> {
		await this.loadAll();
		this.engine = new SyncEngine(this);
		if (this.canStoreSecret) {
			const s: unknown = this.app.loadLocalStorage(SECRET_KEY);
			this.secret = isValidSecret(s) ? s : null;
		}

		this.settingTab = new BlackOpsSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);
		this.addCommand({ id: "sync-now", name: "Sync now", callback: () => this.syncNow() });
		this.addRibbonIcon("refresh-cw", "BlackOps: sync now", () => this.syncNow());
		if (!Platform.isMobile) {
			this.statusEl = this.addStatusBarItem();
			this.registerInterval(window.setInterval(() => this.refreshStatus(), 30_000));
		}
		this.refreshStatus();

		this.app.workspace.onLayoutReady(() => {
			// Registered after layout is ready so the start-up "create" events for every file are not seen.
			this.registerEvent(this.app.vault.on("modify", (f) => this.engine.onChange(f)));
			this.registerEvent(this.app.vault.on("create", (f) => this.engine.onChange(f)));
			this.registerEvent(this.app.vault.on("delete", (f) => this.engine.onDelete(f)));
			this.registerEvent(this.app.vault.on("rename", (f, old) => this.engine.onRename(f, old)));
			void this.engine.pull();
		});
		this.registerDomEvent(activeDocument, "visibilitychange", () => {
			if (activeDocument.visibilityState === "visible") void this.engine.pull();
			else void this.engine.flushAll();
		});
		this.registerInterval(
			window.setInterval(() => {
				if (activeDocument.visibilityState === "visible") void this.engine.pull();
			}, PULL_EVERY_MS),
		);
	}

	onunload(): void {
		this.linking?.cancel();
		void this.engine.flushAll();
	}

	// ---------- data ----------

	private async loadAll(): Promise<void> {
		const raw = ((await this.loadData()) ?? {}) as Partial<PluginData>;
		this.settings = { ...defaultSettings(this.deviceDefault), ...(raw.settings ?? {}) };
		this.state = { ...emptyState(), ...(raw.state ?? {}) };
	}

	async saveAll(): Promise<void> {
		// The device secret is never part of this: it lives in app local storage only.
		const data: PluginData = { settings: this.settings, state: this.state };
		await this.saveData(data);
	}

	baseUrl(): string | null {
		return normalizeBaseUrl(this.settings.serverUrl);
	}

	api(): BlackOpsApi | null {
		const base = this.baseUrl();
		if (!this.secret || !base) return null;
		return new BlackOpsApi(send, base, this.secret);
	}

	// ---------- status ----------

	refreshStatus(): void {
		this.settingTab?.refreshStatus();
		if (!this.statusEl) return;
		let text: string;
		if (!this.signedIn) text = "BlackOps: sign in";
		else if (this.engine?.busy) text = "BlackOps: syncing…";
		else if (this.state.lastError) text = "BlackOps: sync problem";
		else if (this.state.lastSync) text = `BlackOps: synced ${ago(this.state.lastSync)}`;
		else text = "BlackOps: not synced yet";
		this.statusEl.setText(text);
	}

	syncNow(): void {
		if (!this.signedIn) {
			new Notice("BlackOps: sign in first (Settings → BlackOps Center).");
			return;
		}
		void this.engine.flushAll().then(() => this.engine.pull());
	}

	async handleError(e: unknown): Promise<void> {
		if (e instanceof ApiError) {
			if (e.status === 404 && !(await this.tokenStillValid())) return;
			this.state.lastError = { message: e.message, code: e.code, fixUrl: e.fixUrl };
		} else {
			this.state.lastError = { message: e instanceof Error ? e.message : String(e) };
		}
		this.refreshStatus();
	}

	/** After a 404: is the device still linked? If not, sign out locally and say so. */
	async tokenStillValid(api: BlackOpsApi | null = this.api()): Promise<boolean> {
		if (!api) return false;
		try {
			await api.me();
			return true;
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) {
				this.forgetSecret();
				this.state.lastError = { message: "This device was unlinked from BlackOps. Sign in again to keep syncing." };
				new Notice("BlackOps: this device was unlinked. Sign in again in the plugin settings.", 10000);
				return false;
			}
			return true;
		}
	}

	// ---------- sign in / out ----------

	private async ensureGitignore(): Promise<void> {
		const adapter = this.app.vault.adapter;
		try {
			if (!(await adapter.exists(".git"))) return;
			const entries = gitignoreEntries([cleanPath(this.settings.rootFolder), cleanPath(this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`)]);
			const existing = (await adapter.exists(".gitignore")) ? await adapter.read(".gitignore") : "";
			const add = gitignoreAppend(existing, entries);
			if (!add) return;
			if (existing) await adapter.append(".gitignore", add);
			else await adapter.write(".gitignore", add);
			new Notice(`BlackOps: this vault uses git, so .gitignore now skips ${entries.join(" and ")}. BlackOps syncs those itself.`, 10000);
		} catch {
			new Notice(
				`BlackOps: couldn't check this vault's .gitignore. If you use git here, add the "${cleanPath(this.settings.rootFolder)}" folder and the plugin's folder to it so notes don't sync twice.`,
				15000,
			);
		}
	}

	async signIn(): Promise<void> {
		if (!this.canStoreSecret) {
			new Notice("BlackOps: this app version can't keep the sign-in outside your notes, so sign-in is off. Update the app and try again.", 10000);
			return;
		}
		const base = this.baseUrl();
		if (!base) {
			new Notice("BlackOps: the server address must start with https://");
			return;
		}
		const rootErr = checkRootFolder(this.settings.rootFolder, this.settings.githubFolders);
		if (rootErr) {
			new Notice(`BlackOps: ${rootErr}`);
			return;
		}
		this.linking?.cancel();
		await this.ensureGitignore();

		const secret = makeSecret();
		const hash = await sha256Hex(secret);
		const code = await linkCode(hash);
		const device = cleanDeviceName(this.settings.deviceName, this.deviceDefault);
		const url = `${base}/admin/obsidian?h=${hash}&n=${encodeURIComponent(device)}`;
		const api = new BlackOpsApi(send, base, secret);

		let stopped = false;
		let timer = 0;
		const stop = (): void => {
			stopped = true;
			window.clearInterval(timer);
			this.linking = null;
		};
		const modal = new LinkModal(this.app, code, url, stop);
		this.linking = { cancel: () => modal.close() };
		modal.open();
		window.open(url);

		const started = Date.now();
		let inFlight = false;
		const poll = async (): Promise<void> => {
			if (stopped || inFlight) return;
			if (Date.now() - started > LINK_TIMEOUT_MS) {
				modal.setStatus("Timed out. Close this and try again.");
				stop();
				return;
			}
			inFlight = true;
			try {
				const me = await api.me();
				if (stopped) return;
				this.linked(secret, me.deviceId);
				stop();
				modal.close();
				new Notice("BlackOps: signed in. Syncing now.");
				void this.engine.pull();
			} catch (e) {
				if (stopped) return;
				if (e instanceof ApiError && e.status === 403) {
					// Linked, but the account can't sync yet.
					this.linked(secret, null);
					this.state.lastError = { message: e.message, code: e.code, fixUrl: e.fixUrl };
					stop();
					modal.setStatus(e.message);
					const fix = e.fixUrl;
					if (fix) modal.addAction("Open BlackOps", () => window.open(base + (fix.startsWith("/") ? fix : "/" + fix)));
					await this.saveAll();
					this.refreshStatus();
				}
				// 404 = not approved yet; network errors: keep trying.
			} finally {
				inFlight = false;
			}
		};
		timer = window.setInterval(() => void poll(), LINK_POLL_MS);
		this.registerInterval(timer);
	}

	private linked(secret: string, deviceId: string | null): void {
		this.app.saveLocalStorage(SECRET_KEY, secret);
		this.secret = secret;
		this.state.deviceId = deviceId;
		this.state.lastError = null;
		void this.saveAll();
		this.refreshStatus();
	}

	private forgetSecret(): void {
		if (this.canStoreSecret) this.app.saveLocalStorage(SECRET_KEY, null);
		this.secret = null;
		this.engine.reset();
	}

	async signOut(): Promise<void> {
		this.forgetSecret();
		this.state = emptyState();
		await this.saveAll();
		this.refreshStatus();
		new Notice("BlackOps: signed out on this device. Your notes here were left as they are.");
	}
}

function ago(t: number): string {
	const s = Math.max(0, Math.round((Date.now() - t) / 1000));
	if (s < 60) return "just now";
	const m = Math.round(s / 60);
	if (m < 60) return `${m}m ago`;
	const h = Math.round(m / 60);
	if (h < 24) return `${h}h ago`;
	return `${Math.round(h / 24)}d ago`;
}
