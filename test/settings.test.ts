import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => ({
	PluginSettingTab: class {
		constructor(
			public app: unknown,
			public plugin: unknown,
		) {}
	},
	Setting: class {},
	requireApiVersion: () => true,
}));

const { BlackOpsSettingTab, parseFolderList } = await import("../src/settings");
type TabArgs = ConstructorParameters<typeof BlackOpsSettingTab>;

function fakePlugin(signedIn = false) {
	const p = {
		signedIn,
		canStoreSecret: true,
		deviceDefault: "Laptop",
		settings: {
			serverUrl: "https://www.blackopscenter.com",
			rootFolder: "BlackOps",
			deviceName: "Laptop",
			askBeforeDelete: true,
			githubFolders: [] as string[],
			disabledBrains: [] as string[],
		},
		state: {
			brains: [
				{ id: "a", name: "Work", site_name: "work.example", folder: "work", sync: "plugin" },
				{ id: "g", name: "Code", site_name: "code.example", folder: "code", sync: "github" },
			],
			stoppedBrains: [] as string[],
		},
		saveAll: vi.fn(async () => {}),
		engine: { pull: vi.fn(async () => {}) },
	};
	return p;
}

function tab(p: ReturnType<typeof fakePlugin>) {
	return new BlackOpsSettingTab({} as TabArgs[0], p as unknown as TabArgs[1]);
}

describe("settings tab", () => {
	it("splits the GitHub folder list", () => {
		expect(parseFolderList(" a \n\n b/c \n")).toEqual(["a", "b/c"]);
	});

	it("reads and writes plain settings", async () => {
		const p = fakePlugin();
		const t = tab(p);
		expect(t.getControlValue("askBeforeDelete")).toBe(true);
		await t.setControlValue("askBeforeDelete", false);
		expect(p.settings.askBeforeDelete).toBe(false);
		await t.setControlValue("githubFolders", "Code\n Notes \n");
		expect(p.settings.githubFolders).toEqual(["Code", "Notes"]);
		expect(t.getControlValue("githubFolders")).toBe("Code\nNotes");
		await t.setControlValue("rootFolder", "/Sync/BlackOps/");
		expect(p.settings.rootFolder).toBe("Sync/BlackOps");
		expect(p.saveAll).toHaveBeenCalledTimes(3);
	});

	it("refuses bad values", async () => {
		const p = fakePlugin();
		const t = tab(p);
		await t.setControlValue("serverUrl", "http://insecure.example");
		await t.setControlValue("rootFolder", "/");
		await t.setControlValue("githubFolders", "BlackOps");
		expect(p.settings.serverUrl).toBe("https://www.blackopscenter.com");
		expect(p.settings.rootFolder).toBe("BlackOps");
		expect(p.settings.githubFolders).toEqual([]);
		expect(p.saveAll).not.toHaveBeenCalled();
	});

	it("keeps the server and folder fixed while signed in", async () => {
		const p = fakePlugin(true);
		const t = tab(p);
		await t.setControlValue("serverUrl", "https://other.example");
		await t.setControlValue("rootFolder", "Elsewhere");
		expect(p.settings.serverUrl).toBe("https://www.blackopscenter.com");
		expect(p.settings.rootFolder).toBe("BlackOps");
	});

	it("turns brains on and off, but never a GitHub one", async () => {
		const p = fakePlugin(true);
		const t = tab(p);
		expect(t.getControlValue("brain:a")).toBe(true);
		await t.setControlValue("brain:a", false);
		expect(p.settings.disabledBrains).toEqual(["a"]);
		expect(t.getControlValue("brain:a")).toBe(false);
		await t.setControlValue("brain:a", true);
		expect(p.settings.disabledBrains).toEqual([]);
		expect(p.engine.pull).toHaveBeenCalledTimes(1);
		await t.setControlValue("brain:g", true);
		expect(t.getControlValue("brain:g")).toBe(false);
	});

	it("describes every group for settings search", () => {
		const defs = tab(fakePlugin(true)).getSettingDefinitions();
		expect(defs.map((d) => ("heading" in d ? d.heading : ""))).toEqual(["Account", "Folders", "Brains", "Sync"]);
	});
});
