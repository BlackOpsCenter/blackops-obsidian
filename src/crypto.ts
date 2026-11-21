// Hashing, random secrets and the device link code.
// Web Crypto only (crypto.subtle / crypto.getRandomValues), so it runs on mobile.

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function toHex(bytes: Uint8Array): string {
	let out = "";
	for (const b of bytes) out += b.toString(16).padStart(2, "0");
	return out;
}

/** SHA-256 of the UTF-8 bytes of `text`, as raw bytes. */
export async function sha256Bytes(text: string): Promise<Uint8Array> {
	const data = new TextEncoder().encode(text);
	const digest = await crypto.subtle.digest("SHA-256", data);
	return new Uint8Array(digest);
}

/** SHA-256 of the UTF-8 bytes of `text`, as 64 lowercase hex chars. */
export async function sha256Hex(text: string): Promise<string> {
	return toHex(await sha256Bytes(text));
}

/** 32 random bytes as 64 lowercase hex chars. */
export function makeSecret(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return toHex(bytes);
}

export function isValidSecret(value: unknown): value is string {
	return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** First 8 Crockford base32 chars (MSB first) of `bytes`, formatted XXXX-XXXX. Port of the server's reference code. */
export function crockfordCode(bytes: Uint8Array): string {
	let bits = 0;
	let value = 0;
	let out = "";
	for (const b of bytes) {
		value = (value << 8) | b;
		bits += 8;
		while (bits >= 5 && out.length < 8) {
			out += CROCKFORD[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
		if (out.length >= 8) break;
		value &= (1 << bits) - 1;
	}
	return `${out.slice(0, 4)}-${out.slice(4, 8)}`;
}

/** The matching code both the plugin and the BlackOps page show for a link request. */
export async function linkCode(secretHash: string): Promise<string> {
	return crockfordCode(await sha256Bytes("blackops-obsidian-link:" + secretHash));
}
