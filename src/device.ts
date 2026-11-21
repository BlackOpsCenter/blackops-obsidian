// Default device name from the platform flags (Obsidian's Platform object).

export interface PlatformFlags {
	isIosApp: boolean;
	isAndroidApp: boolean;
	isPhone: boolean;
	isTablet: boolean;
	isMacOS: boolean;
	isWin: boolean;
	isLinux: boolean;
}

export function defaultDeviceName(p: PlatformFlags): string {
	let where = "this device";
	if (p.isIosApp) where = p.isTablet ? "iPad" : "iPhone";
	else if (p.isAndroidApp) where = p.isTablet ? "Android tablet" : "Android";
	else if (p.isMacOS) where = "Mac";
	else if (p.isWin) where = "Windows";
	else if (p.isLinux) where = "Linux";
	return `Obsidian on ${where}`;
}

/** Trimmed, single-line, at most 80 chars (the server's limit). */
export function cleanDeviceName(name: string, fallback: string): string {
	const printable = Array.from(name, (ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch)).join("");
	const s = printable.replace(/\s+/g, " ").trim().slice(0, 80);
	return s || fallback;
}
