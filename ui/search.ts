export type Result = {
	type: string;
	label: string;
	alias?: string;
	id?: string;
	seq?: number;
};
export function searchText(r: Result) {
	return (
		r.alias && r.alias !== r.label ? `${r.alias} ${r.label}` : r.label
	).toLowerCase();
}
type Group = { rows: Result[]; keys?: string[] };
export function rank(rows: Result[], input: string) {
	return rankGroups([{ rows }], input);
}
export function rankGroups(groups: Group[], input: string) {
	const q = input.toLowerCase().replace(/\s/g, "");
	const hits: { r: Result; s: number }[] = [];
	for (const { rows, keys } of groups) {
		for (let n = 0; n < rows.length; n++) {
			const r = rows[n];
			if (!q) {
				hits.push({ r, s: 0 });
				if (hits.length === 60) return hits.map((h) => h.r);
				continue;
			}
			const t = keys?.[n] ?? searchText(r);
			if (q.length > t.length) continue;
			let pos = 0,
				s = 0;
			for (let j = 0; j < q.length; j++) {
				const i = t.indexOf(q[j], pos);
				if (i < 0) {
					pos = -1;
					break;
				}
				s +=
					(i === pos ? 8 : 0) +
					(!i || "/ ._-".includes(t[i - 1]) ? 6 : 0) -
					Math.min(12, i - pos);
				pos = i + 1;
			}
			s -= t.length / 500;
			if (pos < 0 || (hits.length === 60 && hits[59].s >= s)) continue;
			// Stable insertion into the bounded top 60 only.
			let i = hits.length;
			while (i && hits[i - 1].s < s) i--;
			hits.splice(i, 0, { r, s });
			if (hits.length > 60) hits.pop();
		}
	}
	return hits.map((h) => h.r);
}
