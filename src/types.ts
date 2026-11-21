export interface Brain {
	id: string;
	name: string;
	site_id: string;
	site_name: string;
	sync: "plugin" | "github";
	folder: string;
}

export interface RemoteNote {
	id: string;
	brain_id: string;
	title: string;
	deleted: boolean;
	updated_at: string;
	file_name: string;
	content: string;
}

/** What the plugin remembers about one synced note (kept in data.json). */
export interface NoteRecord {
	brainId: string;
	/** Vault path of the file, always under the root folder. */
	path: string;
	/** updated_at of the server copy last seen. */
	updatedAt: string;
	/** sha256 hex of the content last synced. */
	hash: string;
	/** Content last synced: the base for a three-way merge. */
	base: string;
	/** File base name (without a clash suffix) at the last sync; a change means a rename. */
	syncedName: string;
	/** Set when the server refused a write (held / secret); cleared once the text changes. */
	blocked?: { hash: string; code: string; message: string };
}

export interface ErrorInfo {
	message: string;
	code?: string;
	fixUrl?: string;
}
