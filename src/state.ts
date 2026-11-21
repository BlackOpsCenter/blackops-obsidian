import type { Brain, ErrorInfo, NoteRecord } from "./types";

export const SECRET_KEY = "blackops-center-secret";
export const DEFAULT_SERVER = "https://www.blackopscenter.com";

export interface Settings {
	serverUrl: string;
	rootFolder: string;
	deviceName: string;
	askBeforeDelete: boolean;
	/** Folders the user syncs with GitHub; the root folder may not overlap them. */
	githubFolders: string[];
	/** Brains switched off on this device (default: all on). */
	disabledBrains: string[];
}

export interface SyncState {
	cursor: string | null;
	/** Sorted brain ids the cursor belongs to; a different set starts over from the beginning. */
	cursorKey: string;
	notes: Record<string, NoteRecord>;
	brains: Brain[];
	/** Brains the server said moved to GitHub sync (409 github_synced). */
	stoppedBrains: string[];
	/** New files the server refused (held / secret): path -> hash at the time. */
	blockedNew: Record<string, { hash: string; message: string }>;
	deviceId: string | null;
	lastSync: number | null;
	/** When the last full pass (no cursor) finished. */
	lastFullPass: number | null;
	lastError: ErrorInfo | null;
}

export interface PluginData {
	settings: Settings;
	state: SyncState;
}

export function defaultSettings(deviceName: string): Settings {
	return {
		serverUrl: DEFAULT_SERVER,
		rootFolder: "BlackOps",
		deviceName,
		askBeforeDelete: true,
		githubFolders: [],
		disabledBrains: [],
	};
}

export function emptyState(): SyncState {
	return {
		cursor: null,
		cursorKey: "",
		notes: {},
		brains: [],
		stoppedBrains: [],
		blockedNew: {},
		deviceId: null,
		lastSync: null,
		lastFullPass: null,
		lastError: null,
	};
}

/** Brains this device syncs: plugin-synced, switched on, not stopped. */
export function activeBrainIds(settings: Settings, state: SyncState): string[] {
	return state.brains
		.filter((b) => b.sync === "plugin" && !settings.disabledBrains.includes(b.id) && !state.stoppedBrains.includes(b.id))
		.map((b) => b.id)
		.sort();
}
