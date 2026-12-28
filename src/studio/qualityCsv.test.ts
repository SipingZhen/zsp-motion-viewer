import { expect, it } from "vitest";
import { still } from "../motion";
import { qualityCsv } from "./qualityCsv";
import type { Report } from "./quality";

it("exports inclusive frame ranges, clean files, failures and spreadsheet-safe relative paths", async () => {
	const csv = qualityCsv(false);
	const clip = { ...still(), name: '=test/"a,b".npz', times: [0, 0.2, 0.41] };
	const report: Report = {
		events: [],
		feet: [],
		total: 0,
		self: { frames: 0, pairs: 0, mode: "none" },
	};
	csv.add({ clip }, report);
	csv.add({ clip }, 'bad "track"');
	csv.add(
		{ clip },
		{
			...report,
			total: 1,
			events: [
				{ kind: "slide", name: "foot", frame: 1, end: 2, peak: 2, unit: "m/s" },
			],
		},
	);
	const lines = (await csv.blob().text()).trim().split("\r\n");
	expect(lines).toHaveLength(4);
	expect(lines[1]).toContain(`"'=test/""a,b"".npz","Pass"`);
	expect(lines[2]).toContain('"bad ""track"""');
	expect(lines[3]).toContain('"Slip","foot",1,2,0.2,0.41,2,"m/s"');
});
