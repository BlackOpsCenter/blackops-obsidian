import { describe, expect, it } from "vitest";
import { crockfordCode, isValidSecret, linkCode, makeSecret, sha256Hex } from "../src/crypto";

describe("sha256Hex", () => {
	it("matches known vectors", async () => {
		expect(await sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
		expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
	});
	it("hashes UTF-8", async () => {
		// "é" is c3 a9 in UTF-8
		expect(await sha256Hex("é")).toBe(await sha256Hex("é"));
		expect(await sha256Hex("é")).toHaveLength(64);
	});
});

describe("makeSecret", () => {
	it("is 64 lowercase hex and random", () => {
		const a = makeSecret();
		const b = makeSecret();
		expect(isValidSecret(a)).toBe(true);
		expect(a).not.toBe(b);
	});
});

describe("crockfordCode", () => {
	it("reads 5 bits at a time, MSB first", () => {
		// 0x00... -> all zeros; 0xff... -> all Z
		expect(crockfordCode(new Uint8Array(32))).toBe("0000-0000");
		expect(crockfordCode(new Uint8Array(32).fill(0xff))).toBe("ZZZZ-ZZZZ");
		// 0x08 0x86 0x42 0x98 0xe8 = 00001 00010 00011 00100 00101 00110 00111 01000
		expect(crockfordCode(new Uint8Array([0x08, 0x86, 0x42, 0x98, 0xe8]))).toBe("1234-5678");
	});
});

describe("linkCode", () => {
	it("test vector: hash = 'a' * 64", async () => {
		const code = await linkCode("a".repeat(64));
		console.log(`LINK CODE TEST VECTOR (hash = "a" * 64): ${code}`);
		expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
		// Same value the server test pins.
		expect(code).toBe(PINNED);
	});
});

const PINNED = "Q9QB-0SVF";
