import { App, Modal, Setting } from "obsidian";

/** Asks whether deleting files here should also delete (archive) the notes in BlackOps. */
export class ConfirmDeleteModal extends Modal {
	private answer = false;
	private resolve: ((yes: boolean) => void) | null = null;

	constructor(app: App, private readonly names: string[]) {
		super(app);
	}

	ask(): Promise<boolean> {
		return new Promise((resolve) => {
			this.resolve = resolve;
			this.open();
		});
	}

	onOpen(): void {
		const { contentEl } = this;
		this.setTitle(this.names.length === 1 ? "Delete this note in BlackOps too?" : `Delete ${this.names.length} notes in BlackOps too?`);
		contentEl.createEl("p", {
			text: "You deleted these files. BlackOps can archive the notes too, or this device can put the files back.",
		});
		const list = contentEl.createEl("ul");
		for (const n of this.names.slice(0, 10)) list.createEl("li", { text: n });
		if (this.names.length > 10) list.createEl("li", { text: `and ${this.names.length - 10} more` });
		new Setting(contentEl)
			.addButton((b) =>
				b.setButtonText("Put them back").onClick(() => {
					this.answer = false;
					this.close();
				}),
			)
			.addButton((b) => {
				b.setButtonText("Delete in BlackOps").onClick(() => {
					this.answer = true;
					this.close();
				});
				// Red button styling; setDestructive() would need app 1.13, this plugin supports 1.8.7.
				b.buttonEl.addClass("mod-warning");
			});
	}

	onClose(): void {
		this.contentEl.empty();
		this.resolve?.(this.answer);
		this.resolve = null;
	}
}

/** Shows the matching code while the browser page asks the user to approve this device. */
export class LinkModal extends Modal {
	private statusEl: HTMLElement | null = null;
	private actionsEl: HTMLElement | null = null;

	constructor(
		app: App,
		private readonly code: string,
		private readonly url: string,
		private readonly onCancel: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		this.setTitle("Sign in with BlackOps");
		contentEl.createEl("p", { text: "A BlackOps page opened in your browser. Check that it shows this code, then approve this device there." });
		contentEl.createDiv({ cls: "blackops-link-code", text: this.code });
		this.statusEl = contentEl.createEl("p", { cls: "blackops-muted", text: "Waiting for approval…" });
		this.actionsEl = contentEl.createDiv();
		new Setting(this.actionsEl)
			.addButton((b) => b.setButtonText("Open the page again").onClick(() => window.open(this.url)))
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
	}

	setStatus(text: string): void {
		this.statusEl?.setText(text);
	}

	addAction(label: string, onClick: () => void): void {
		if (!this.actionsEl) return;
		new Setting(this.actionsEl).addButton((b) => b.setButtonText(label).setCta().onClick(onClick));
	}

	onClose(): void {
		this.contentEl.empty();
		this.onCancel();
	}
}
