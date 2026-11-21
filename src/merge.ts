// Line-based three-way merge (diff3), written here so it needs no Node APIs.

/**
 * For each line of `a`, the index of the line in `b` it is matched to in a
 * longest common subsequence, or -1. Myers' O(ND) algorithm with common
 * prefix/suffix trimmed first.
 */
export function matchLines(a: string[], b: string[]): Int32Array {
	const match = new Int32Array(a.length).fill(-1);
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) {
		match[start] = start;
		start++;
	}
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA--;
		endB--;
		match[endA] = endB;
	}
	const n = endA - start;
	const m = endB - start;
	if (n === 0 || m === 0) return match;

	const max = n + m;
	const off = max + 1;
	const v = new Int32Array(2 * max + 3);
	// trace[d] holds v[-d-1 .. d+1] as it was before step d.
	const trace: Int32Array[] = [];
	let found = -1;
	for (let d = 0; d <= max && found < 0; d++) {
		trace.push(v.slice(off - d - 1, off + d + 2));
		for (let k = -d; k <= d; k += 2) {
			let x: number;
			if (k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!)) x = v[off + k + 1]!;
			else x = v[off + k - 1]! + 1;
			let y = x - k;
			while (x < n && y < m && a[start + x] === b[start + y]) {
				x++;
				y++;
			}
			v[off + k] = x;
			if (x >= n && y >= m) {
				found = d;
				break;
			}
		}
	}

	let x = n;
	let y = m;
	for (let d = found; d >= 0; d--) {
		const t = trace[d]!;
		const at = (k: number): number => t[k + d + 1]!;
		const k = x - y;
		const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
		const prevX = at(prevK);
		const prevY = prevX - prevK;
		while (x > prevX && y > prevY) {
			x--;
			y--;
			match[start + x] = start + y;
		}
		if (d > 0) {
			x = prevX;
			y = prevY;
		}
	}
	return match;
}

export type MergeResult = { clean: true; text: string } | { clean: false };

function sameLines(a: string[], b: string[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}

/**
 * Three-way merge of `local` and `server`, both edited from `base`.
 * Clean when every region changed on only one side, or changed the same way on both.
 */
export function merge3(base: string, local: string, server: string): MergeResult {
	if (local === server) return { clean: true, text: local };
	if (local === base) return { clean: true, text: server };
	if (server === base) return { clean: true, text: local };

	const o = base.split("\n");
	const a = local.split("\n");
	const b = server.split("\n");
	const ma = matchLines(o, a);
	const mb = matchLines(o, b);
	const out: string[] = [];
	let io = 0;
	let ia = 0;
	let ib = 0;
	for (;;) {
		while (io < o.length && ma[io] === ia && mb[io] === ib) {
			out.push(o[io]!);
			io++;
			ia++;
			ib++;
		}
		if (io >= o.length && ia >= a.length && ib >= b.length) break;
		let j = io;
		while (j < o.length && (ma[j] === -1 || mb[j] === -1)) j++;
		const ea = j < o.length ? ma[j]! : a.length;
		const eb = j < o.length ? mb[j]! : b.length;
		const os = o.slice(io, j);
		const as = a.slice(ia, ea);
		const bs = b.slice(ib, eb);
		if (sameLines(as, os)) out.push(...bs);
		else if (sameLines(bs, os)) out.push(...as);
		else if (sameLines(as, bs)) out.push(...as);
		else return { clean: false };
		io = j;
		ia = ea;
		ib = eb;
	}
	return { clean: true, text: out.join("\n") };
}
