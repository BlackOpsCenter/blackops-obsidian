import { App, PluginSettingTab, Setting, requireApiVersion } from "obsidian";
import type { SettingDefinitionItem, SettingGroupItem } from "obsidian";
import { normalizeBaseUrl } from "./api";
import { cleanDeviceName } from "./device";
import { checkRootFolder, cleanPath } from "./paths";
import { activeBrainIds } from "./state";
import type BlackOpsPlugin from "./main";

const BRAIN_KEY = "brain:";

const TEXT = {
	deviceDesc: "Shown in BlackOps and on conflict copies.",
	serverSignedIn: "Sign out to change the server.",
	serverSignedOut: "Leave as is unless BlackOps support tells you otherwise.",
	serverInvalid: "Enter the server's full https address.",
	rootSignedIn: "Sign out to move it. The plugin only ever reads or changes files inside this folder.",
	rootSignedOut: "Brains sync into folders inside this one. The plugin only ever reads or changes files inside it.",
	githubDesc: "One per line. The BlackOps folder can't be inside or around any of these.",
	noSecret: "This app version can't keep the sign-in outside your notes, so sign-in is off. Update the app to use BlackOps sync.",
	askDesc: "When you delete a synced file here, ask before archiving the note in BlackOps.",
};

/** Splits the "Folders synced by GitHub" text box into clean entries. */
export function parseFolderList(v: string): string[] {
	return v
		.split("\n")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
}

export class BlackOpsSettingTab extends PluginSettingTab {
	private statusEl: HTMLElement | null = null;
	private errorBox: HTMLElement | null = null;
	/** What the rows were built from; a change means they must be rebuilt. */
	private shapeKey: string | null = null;

	constructor(app: App, private readonly plugin: BlackOpsPlugin) {
		super(app, plugin);
	}

	// ---------------------------------------------------------------------
	// Obsidian 1.13+: declarative settings, which show up in settings search.
	// ---------------------------------------------------------------------

	getSettingDefinitions(): SettingDefinitionItem[] {
		const p = this.plugin;
		this.shapeKey = this.currentShape();

		const account: SettingGroupItem[] = [];
		if (p.signedIn) {
			account.push({
				name: "Signed in",
				desc: `This device is linked as "${p.settings.deviceName}". Signing out forgets the sign-in on this device only.`,
				aliases: ["sign out", "log out", "account"],
				render: (s) => {
					s.addButton((b) =>
						b.setButtonText("Sign out").onClick(async () => {
							await p.signOut();
							this.rebuild();
						}),
					);
				},
			});
		} else {
			account.push({
				name: "Sign in with BlackOps",
				desc: "Opens BlackOps in your browser to approve this device. Requires a paid BlackOps Center account.",
				aliases: ["log in", "connect", "account"],
				render: (s) => {
					s.addButton((b) =>
						b
							.setButtonText("Sign in with BlackOps")
							.setCta()
							.setDisabled(!p.canStoreSecret)
							.onClick(() => void p.signIn()),
					);
				},
			});
			if (!p.canStoreSecret) {
				account.push({
					name: "Sign-in is off",
					desc: TEXT.noSecret,
					searchable: false,
					render: (s) => {
						s.descEl.addClass("blackops-error");
					},
				});
			}
		}
		account.push(
			{
				name: "Device name",
				desc: TEXT.deviceDesc,
				control: { type: "text", key: "deviceName", placeholder: p.deviceDefault },
			},
			{
				name: "Server",
				desc: p.signedIn ? TEXT.serverSignedIn : TEXT.serverSignedOut,
				aliases: ["server address", "url"],
				control: {
					type: "text",
					key: "serverUrl",
					disabled: () => p.signedIn,
					validate: (v) => (normalizeBaseUrl(v) ? undefined : TEXT.serverInvalid),
				},
			},
		);

		const folders: SettingGroupItem[] = [
			{
				name: "BlackOps folder",
				desc: p.signedIn ? TEXT.rootSignedIn : TEXT.rootSignedOut,
				aliases: ["vault folder", "root folder"],
				control: {
					type: "text",
					key: "rootFolder",
					disabled: () => p.signedIn,
					validate: (v) => checkRootFolder(v, p.settings.githubFolders) ?? undefined,
				},
			},
			{
				name: "Folders synced by GitHub",
				desc: TEXT.githubDesc,
				aliases: ["git", "github sync", "exclude"],
				control: {
					type: "textarea",
					key: "githubFolders",
					rows: 3,
					validate: (v) => checkRootFolder(p.settings.rootFolder, parseFolderList(v)) ?? undefined,
				},
			},
		];

		const brains: SettingGroupItem[] = [];
		if (!p.signedIn) {
			brains.push({ name: "Sign in to pick brains.", searchable: false });
		} else if (p.state.brains.length === 0) {
			brains.push({ name: "No brains yet", desc: "Run a sync to load the list.", searchable: false });
		} else {
			for (const brain of p.state.brains) {
				const github = brain.sync === "github";
				const stopped = p.state.stoppedBrains.includes(brain.id);
				brains.push({
					name: brain.name,
					desc: github
						? `${brain.site_name}: Synced by GitHub. This plugin leaves it alone.`
						: stopped
							? `${brain.site_name}: moved to GitHub sync, so this device stopped syncing it.`
							: `${brain.site_name} → ${cleanPath(p.settings.rootFolder)}/${brain.folder}`,
					aliases: [brain.site_name, "brain"],
					control: { type: "toggle", key: BRAIN_KEY + brain.id, disabled: github || stopped },
				});
			}
		}

		const sync: SettingGroupItem[] = [
			{
				name: "Ask before deleting",
				desc: TEXT.askDesc,
				aliases: ["delete", "archive", "confirm"],
				control: { type: "toggle", key: "askBeforeDelete" },
			},
			{
				name: "Last sync",
				aliases: ["sync now", "status", "error"],
				render: (s) => {
					s.addButton((b) =>
						b
							.setButtonText("Sync now")
							.setDisabled(!p.signedIn)
							.onClick(() => p.syncNow()),
					);
					const status = s.descEl;
					const box = s.infoEl.createDiv();
					this.statusEl = status;
					this.errorBox = box;
					this.refreshStatus();
					return () => {
						if (this.statusEl === status) this.statusEl = null;
						if (this.errorBox === box) this.errorBox = null;
					};
				},
			},
		];

		return [
			{ type: "group", heading: "Account", items: account },
			{ type: "group", heading: "Folders", items: folders },
			{ type: "group", heading: "Brains", items: brains },
			{ type: "group", heading: "Sync", items: sync },
		];
	}

	getControlValue(key: string): unknown {
		const s = this.plugin.settings;
		if (key.startsWith(BRAIN_KEY)) {
			const id = key.slice(BRAIN_KEY.length);
			return activeBrainIds(s, this.plugin.state).includes(id);
		}
		switch (key) {
			case "deviceName":
				return s.deviceName;
			case "serverUrl":
				return s.serverUrl;
			case "rootFolder":
				return s.rootFolder;
			case "githubFolders":
				return s.githubFolders.join("\n");
			case "askBeforeDelete":
				return s.askBeforeDelete;
			default:
				return undefined;
		}
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		const p = this.plugin;
		const s = p.settings;
		if (key.startsWith(BRAIN_KEY)) {
			await this.setBrain(key.slice(BRAIN_KEY.length), value === true);
			return;
		}
		const text = typeof value === "string" ? value : "";
		switch (key) {
			case "deviceName":
				s.deviceName = cleanDeviceName(text, p.deviceDefault);
				break;
			case "serverUrl":
				if (p.signedIn || !normalizeBaseUrl(text)) return;
				s.serverUrl = text.trim();
				break;
			case "rootFolder":
				if (p.signedIn || checkRootFolder(text, s.githubFolders)) return;
				s.rootFolder = cleanPath(text);
				break;
			case "githubFolders": {
				const list = parseFolderList(text);
				if (checkRootFolder(s.rootFolder, list)) return;
				s.githubFolders = list;
				break;
			}
			case "askBeforeDelete":
				s.askBeforeDelete = value === true;
				break;
			default:
				return;
		}
		await p.saveAll();
	}

	private async setBrain(id: string, on: boolean): Promise<void> {
		const p = this.plugin;
		const brain = p.state.brains.find((b) => b.id === id);
		if (!brain || brain.sync === "github" || p.state.stoppedBrains.includes(id)) return;
		const off = new Set(p.settings.disabledBrains);
		if (on) off.delete(id);
		else off.add(id);
		p.settings.disabledBrains = [...off];
		await p.saveAll();
		if (on) void p.engine.pull();
	}

	/** Rebuilds the rows after a sign-in, sign-out or new brain list. */
	private rebuild(): void {
		if (requireApiVersion("1.13.0")) this.update();
		else this.display();
	}

	private currentShape(): string {
		const p = this.plugin;
		const brains = p.state.brains.map((b) => `${b.id}:${b.sync}:${b.name}:${b.folder}`).join(",");
		return [p.signedIn, p.canStoreSecret, brains, p.state.stoppedBrains.join(",")].join("|");
	}

	// ---------------------------------------------------------------------
	// Obsidian before 1.13: the same screen, drawn by hand.
	// ---------------------------------------------------------------------

	display(): void {
		const { containerEl } = this;
		const p = this.plugin;
		containerEl.empty();
		this.shapeKey = this.currentShape();

		// ----- account -----
		new Setting(containerEl).setName("Account").setHeading();
		if (p.signedIn) {
			new Setting(containerEl)
				.setName("Signed in")
				.setDesc(`This device is linked as "${p.settings.deviceName}". Signing out forgets the sign-in on this device only.`)
				.addButton((b) =>
					b.setButtonText("Sign out").onClick(async () => {
						await p.signOut();
						this.rebuild();
					}),
				);
		} else {
			new Setting(containerEl)
				.setName("Sign in with BlackOps")
				.setDesc("Opens BlackOps in your browser to approve this device. Requires a paid BlackOps Center account.")
				.addButton((b) =>
					b
						.setButtonText("Sign in with BlackOps")
						.setCta()
						.setDisabled(!p.canStoreSecret)
						.onClick(() => void p.signIn()),
				);
			if (!p.canStoreSecret) {
				containerEl.createEl("p", { cls: "blackops-error", text: TEXT.noSecret });
			}
		}

		new Setting(containerEl)
			.setName("Device name")
			.setDesc(TEXT.deviceDesc)
			.addText((t) =>
				t
					.setPlaceholder(p.deviceDefault)
					.setValue(p.settings.deviceName)
					.onChange((v) => this.setControlValue("deviceName", v)),
			);

		new Setting(containerEl)
			.setName("Server")
			.setDesc(p.signedIn ? TEXT.serverSignedIn : TEXT.serverSignedOut)
			.addText((t) =>
				t
					.setValue(p.settings.serverUrl)
					.setDisabled(p.signedIn)
					.onChange((v) => this.setControlValue("serverUrl", v)),
			);

		// ----- folders -----
		new Setting(containerEl).setName("Folders").setHeading();
		const rootMsg = containerEl.createEl("p", { cls: "blackops-error" });
		new Setting(containerEl)
			.setName("BlackOps folder")
			.setDesc(p.signedIn ? TEXT.rootSignedIn : TEXT.rootSignedOut)
			.addText((t) =>
				t
					.setValue(p.settings.rootFolder)
					.setDisabled(p.signedIn)
					.onChange(async (v) => {
						rootMsg.setText(checkRootFolder(v, p.settings.githubFolders) ?? "");
						await this.setControlValue("rootFolder", v);
					}),
			);
		new Setting(containerEl)
			.setName("Folders synced by GitHub")
			.setDesc(TEXT.githubDesc)
			.addTextArea((t) =>
				t.setValue(p.settings.githubFolders.join("\n")).onChange(async (v) => {
					rootMsg.setText(checkRootFolder(p.settings.rootFolder, parseFolderList(v)) ?? "");
					await this.setControlValue("githubFolders", v);
				}),
			);

		// ----- brains -----
		new Setting(containerEl).setName("Brains").setHeading();
		if (!p.signedIn) {
			containerEl.createEl("p", { cls: "blackops-muted", text: "Sign in to pick brains." });
		} else if (p.state.brains.length === 0) {
			containerEl.createEl("p", { cls: "blackops-muted", text: "No brains yet. Run a sync to load the list." });
		} else {
			const active = new Set(activeBrainIds(p.settings, p.state));
			for (const brain of p.state.brains) {
				const s = new Setting(containerEl).setName(brain.name);
				if (brain.sync === "github") {
					s.setDesc(`${brain.site_name}: Synced by GitHub. This plugin leaves it alone.`);
					s.addToggle((t) => t.setValue(false).setDisabled(true));
					continue;
				}
				if (p.state.stoppedBrains.includes(brain.id)) {
					s.setDesc(`${brain.site_name}: moved to GitHub sync, so this device stopped syncing it.`);
					s.addToggle((t) => t.setValue(false).setDisabled(true));
					continue;
				}
				s.setDesc(`${brain.site_name} → ${cleanPath(p.settings.rootFolder)}/${brain.folder}`);
				s.addToggle((t) => t.setValue(active.has(brain.id)).onChange((on) => this.setBrain(brain.id, on)));
			}
		}

		// ----- sync -----
		new Setting(containerEl).setName("Sync").setHeading();
		new Setting(containerEl)
			.setName("Ask before deleting")
			.setDesc(TEXT.askDesc)
			.addToggle((t) =>
				t.setValue(p.settings.askBeforeDelete).onChange((v) => this.setControlValue("askBeforeDelete", v)),
			);
		const statusSetting = new Setting(containerEl).setName("Last sync").addButton((b) =>
			b
				.setButtonText("Sync now")
				.setDisabled(!p.signedIn)
				.onClick(() => p.syncNow()),
		);
		this.statusEl = statusSetting.descEl;
		this.errorBox = containerEl.createDiv();
		this.refreshStatus();
	}

	// ---------------------------------------------------------------------
	// Shared
	// ---------------------------------------------------------------------

	refreshStatus(): void {
		const p = this.plugin;
		// A sign-in, sign-out or new brain list changes which rows exist.
		if (this.shapeKey !== null && this.statusEl?.isConnected && this.currentShape() !== this.shapeKey) {
			this.rebuild();
			return;
		}
		if (this.statusEl) {
			const t = p.state.lastSync;
			this.statusEl.setText(p.engine?.busy ? "Syncing…" : t ? new Date(t).toLocaleString() : "Never");
		}
		const box = this.errorBox;
		if (!box) return;
		box.empty();
		const err = p.state.lastError;
		if (!err) return;
		box.createEl("p", { cls: "blackops-error", text: err.message });
		const base = p.baseUrl();
		const fix = err.fixUrl;
		if (fix && base) {
			const btn = box.createEl("button", {
				cls: "mod-cta",
				text: err.code === "not_paid" ? "Choose a plan" : "Open BlackOps",
			});
			btn.addEventListener("click", () => window.open(base + (fix.startsWith("/") ? fix : "/" + fix)));
		}
	}

	hide(): void {
		this.statusEl = null;
		this.errorBox = null;
		this.shapeKey = null;
	}
}
