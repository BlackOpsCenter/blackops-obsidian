import { App, PluginSettingTab, Setting } from "obsidian";
import { normalizeBaseUrl } from "./api";
import { cleanDeviceName } from "./device";
import { checkRootFolder, cleanPath } from "./paths";
import { activeBrainIds } from "./state";
import type BlackOpsPlugin from "./main";

export class BlackOpsSettingTab extends PluginSettingTab {
	private statusEl: HTMLElement | null = null;

	constructor(app: App, private readonly plugin: BlackOpsPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const p = this.plugin;
		containerEl.empty();

		// ----- account -----
		new Setting(containerEl).setName("Account").setHeading();
		if (p.signedIn) {
			new Setting(containerEl)
				.setName("Signed in")
				.setDesc(`This device is linked as "${p.settings.deviceName}". Signing out forgets the sign-in on this device only.`)
				.addButton((b) =>
					b.setButtonText("Sign out").onClick(async () => {
						await p.signOut();
						this.display();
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
				containerEl.createEl("p", {
					cls: "blackops-error",
					text: "This app version can't keep the sign-in outside your notes, so sign-in is off. Update the app to use BlackOps sync.",
				});
			}
		}

		new Setting(containerEl)
			.setName("Device name")
			.setDesc("Shown in BlackOps and on conflict copies.")
			.addText((t) =>
				t
					.setPlaceholder(p.deviceDefault)
					.setValue(p.settings.deviceName)
					.onChange(async (v) => {
						p.settings.deviceName = cleanDeviceName(v, p.deviceDefault);
						await p.saveAll();
					}),
			);

		new Setting(containerEl)
			.setName("Server")
			.setDesc(p.signedIn ? "Sign out to change the server." : "Leave as is unless BlackOps support tells you otherwise.")
			.addText((t) =>
				t
					.setValue(p.settings.serverUrl)
					.setDisabled(p.signedIn)
					.onChange(async (v) => {
						if (!normalizeBaseUrl(v)) return;
						p.settings.serverUrl = v.trim();
						await p.saveAll();
					}),
			);

		// ----- folders -----
		new Setting(containerEl).setName("Folders").setHeading();
		const rootMsg = containerEl.createEl("p", { cls: "blackops-error" });
		new Setting(containerEl)
			.setName("BlackOps folder")
			.setDesc(
				p.signedIn
					? "Sign out to move it. The plugin only ever reads or changes files inside this folder."
					: "Brains sync into folders inside this one. The plugin only ever reads or changes files inside it.",
			)
			.addText((t) =>
				t
					.setValue(p.settings.rootFolder)
					.setDisabled(p.signedIn)
					.onChange(async (v) => {
						const err = checkRootFolder(v, p.settings.githubFolders);
						rootMsg.setText(err ?? "");
						if (err) return;
						p.settings.rootFolder = cleanPath(v);
						await p.saveAll();
					}),
			);
		new Setting(containerEl)
			.setName("Folders synced by GitHub")
			.setDesc("One per line. The BlackOps folder can't be inside or around any of these.")
			.addTextArea((t) =>
				t.setValue(p.settings.githubFolders.join("\n")).onChange(async (v) => {
					const list = v
						.split("\n")
						.map((s) => s.trim())
						.filter((s) => s.length > 0);
					const err = checkRootFolder(p.settings.rootFolder, list);
					rootMsg.setText(err ?? "");
					if (err) return;
					p.settings.githubFolders = list;
					await p.saveAll();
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
				s.addToggle((t) =>
					t.setValue(active.has(brain.id)).onChange(async (on) => {
						const off = new Set(p.settings.disabledBrains);
						if (on) off.delete(brain.id);
						else off.add(brain.id);
						p.settings.disabledBrains = [...off];
						await p.saveAll();
						if (on) void p.engine.pull();
					}),
				);
			}
		}

		// ----- sync -----
		new Setting(containerEl).setName("Sync").setHeading();
		new Setting(containerEl)
			.setName("Ask before deleting")
			.setDesc("When you delete a synced file here, ask before archiving the note in BlackOps.")
			.addToggle((t) =>
				t.setValue(p.settings.askBeforeDelete).onChange(async (v) => {
					p.settings.askBeforeDelete = v;
					await p.saveAll();
				}),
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

	private errorBox: HTMLElement | null = null;

	refreshStatus(): void {
		const p = this.plugin;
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
			new Setting(box).addButton((b) =>
				b
					.setButtonText(err.code === "not_paid" ? "Choose a plan" : "Open BlackOps")
					.setCta()
					.onClick(() => window.open(base + (fix.startsWith("/") ? fix : "/" + fix))),
			);
		}
	}

	hide(): void {
		this.statusEl = null;
		this.errorBox = null;
	}
}
