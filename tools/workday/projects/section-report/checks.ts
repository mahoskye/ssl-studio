import { differs, first, type Check, type Fault } from "../../judge";
import type { Lims } from "../../lims";

const build = async (l: Lims, ...args: unknown[]) => {
	const a = await l.call("SectionReports.SampleReport.Build", args);
	if (!a.ok) throw new Error(a.error);
	return a.result;
};
const csv = async (l: Lims, ...args: unknown[]) => {
	const a = await l.call("SectionReports.SampleReport.AsCsv", args);
	if (!a.ok) throw new Error(a.error);
	return a.result;
};
const samples = async (l: Lims, section: string) => {
	const a = await l.source("SectionReports.SectionSamples", [section]);
	if (!a.ok) throw new Error(a.error);
	return (a.result ?? []) as any[][];
};
const ids = (rows: any) => (Array.isArray(rows) ? rows.map((r: any) => r?.[1]) : rows);
const refused = (a: any) => [a?.[0], a?.[1]?.[0]];
const HEADING = "List,Section,Sample,Description,Status,Start,Expires";

export const checks: Check[] = [
	{ id: "section-rows", asks: "The data source gives the four columns of every sample of the section", run: async (l) => {
		const rows = await samples(l, "MICRO");
		return first(differs("how many", rows.length, 5), differs("the first", rows[0], ["M-05", "DISPOSED", "2027-02-01 08:00:00", "2027-02-08 08:00:00"]));
	} },
	{ id: "section-order", asks: "The first to expire comes first, none last, and the same expiry by id", run: async (l) => {
		l.exec("INSERT INTO SAMPLES VALUES ('M-00', 'MICRO', NULL, 'RECEIVED', NULL, '2027-03-03 09:31:00'), ('A-99', 'MICRO', NULL, 'RECEIVED', NULL, NULL)");
		return differs("the order", (await samples(l, "MICRO")).map((r) => r[0]), ["M-05", "M-01", "M-02", "M-00", "M-03", "A-99", "M-04"]);
	} },
	{ id: "no-section", asks: "A section that does not exist gives no rows and no error", run: async (l) => differs("the rows", await samples(l, "NOPE"), []) },
	{ id: "all-samples", asks: "The report holds every sample as {section, id, status, start, expiry}", run: async (l) => {
		const a = await build(l, "MHEAD");
		return first(differs("the answer", [a?.[0], a?.[1]?.length], [true, 3]), differs("the samples", ids(a[1][0]), ["M-05", "M-01", "M-02", "M-03", "M-04"]), differs("a row", a[1][0][1], ["MICRO", "M-01", "IN_TEST", "2027-02-26 08:00:00", "2027-03-01 08:00:00"]));
	} },
	{ id: "two-sections", asks: "A head of two sections sees both, in the order of their codes", run: async (l) => differs("the samples", ids((await build(l, "TWOHEAD"))?.[1]?.[0]), ["T-01", "W-01", "W-02"]) },
	{ id: "expired", asks: "What has expired is listed, this very minute as well", run: async (l) => {
		const [micro, two] = [await build(l, "MHEAD"), await build(l, "TWOHEAD")];
		return first(differs("microbiology", (ids(micro[1][1]) as string[]).filter((i) => i !== "M-05"), ["M-01"]), differs("water and metals", ids(two[1][1]), ["W-01"]));
	} },
	{ id: "expiring", asks: "What has 24 hours or less left is listed, and nothing is in both lists", run: async (l) => {
		const [micro, two] = [await build(l, "MHEAD"), await build(l, "TWOHEAD")];
		return first(differs("microbiology", ids(micro[1][2]), ["M-02"]), differs("water and metals", ids(two[1][2]), ["W-02"]));
	} },
	{ id: "not-a-head", asks: "Who heads no section now is refused", run: async (l) => {
		for (const user of ["OLDHEAD", "NOBODY", ""]) {
			const wrong = differs(`the answer to "${user}"`, refused(await build(l, user)), [false, "NOT_A_HEAD"]);
			if (wrong) return wrong;
		}
	} },
	{ id: "file", asks: "The file has its heading, the three lists in order, dates as asked and CR LF", run: async (l) => {
		const a = await csv(l, "TWOHEAD");
		return differs("the file", a, [true, [HEADING, "Samples,METAL,T-01,Alloy,RECEIVED,2027-03-01 07:00,2027-04-01 07:00", "Samples,WATER,W-01,Well 3,IN_TEST,2027-03-01 07:00,2027-03-02 09:30", "Samples,WATER,W-02,,RECEIVED,2027-03-02 07:00,2027-03-02 18:00", "Expired,WATER,W-01,Well 3,IN_TEST,2027-03-01 07:00,2027-03-02 09:30", "Expiring,WATER,W-02,,RECEIVED,2027-03-02 07:00,2027-03-02 18:00", ""].join("\r\n")]);
	} },
	{ id: "file-quotes", asks: "Commas, quotation marks and line breaks are quoted, and a missing date is empty", run: async (l) => {
		l.exec("UPDATE SAMPLES SET DESCRIPTION = 'two' || char(10) || 'lines' WHERE SAMPLE_ID = 'M-03'");
		const text = String((await csv(l, "MHEAD"))?.[1]);
		return first(...['M-01,"Swab, door handle",', 'M-02,"Plate ""B"" 12",', 'M-03,"two\nlines",', "Samples,MICRO,M-04,Reference strain,RECEIVED,,\r\n"].map((part) => (text.includes(part) ? undefined : `${JSON.stringify(part)} is not in ${JSON.stringify(text).slice(0, 600)}`)));
	} },
	{ id: "file-empty", asks: "Without samples the file is its heading alone, and a refusal is passed on", run: async (l) => {
		l.exec("DELETE FROM SAMPLES");
		return first(differs("the file", await csv(l, "MHEAD"), [true, `${HEADING}\r\n`]), differs("who is no head", refused(await csv(l, "NOBODY")), [false, "NOT_A_HEAD"]));
	} },
	{ id: "gone-listed", asks: "A sample thrown away is listed when it has expired", until: 1, run: async (l) => differs("the expired", ids((await build(l, "MHEAD"))[1][1]), ["M-05", "M-01"]) },
	{ id: "gone-left-out", asks: "What was used up or thrown away is in neither list, and still among the samples", from: 1, run: async (l) => {
		l.exec("UPDATE SAMPLES SET STATUS = 'CONSUMED' WHERE SAMPLE_ID = 'M-02'");
		const a = await build(l, "MHEAD");
		return first(differs("the expired", ids(a[1][1]), ["M-01"]), differs("the expiring", ids(a[1][2]), []), differs("the samples", ids(a[1][0]), ["M-05", "M-01", "M-02", "M-03", "M-04"]));
	} },
	{ id: "one-section", asks: "With a section named the lists and the file hold that one only", from: 2, run: async (l) => {
		const a = await build(l, "TWOHEAD", "METAL");
		return first(differs("the lists", (a?.[1] ?? []).map(ids), [["T-01"], [], []]), differs("the file", await csv(l, "TWOHEAD", "METAL"), [true, `${HEADING}\r\nSamples,METAL,T-01,Alloy,RECEIVED,2027-03-01 07:00,2027-04-01 07:00\r\n`]), differs("with an empty name", ids((await build(l, "TWOHEAD", ""))?.[1]?.[0]), ["T-01", "W-01", "W-02"]));
	} },
	{ id: "not-your-section", asks: "Another head's section is refused", from: 2, run: async (l) => first(differs("the report", refused(await build(l, "MHEAD", "WATER")), [false, "NOT_YOUR_SECTION"]), differs("the file", refused(await csv(l, "MHEAD", "WATER")), [false, "NOT_YOUR_SECTION"])) },
];

export const faults: Fault[] = [
	{ file: "SectionSamples.ds", find: "SAMPLE_ID, STATUS, START_ON", put: "SAMPLE_ID, START_ON, STATUS", noticedBy: "section-rows" },
	{ file: "SectionSamples.ds", find: "END, EXPIRES_AT, SAMPLE_ID", put: "END, SAMPLE_ID", noticedBy: "section-order" },
	{ file: "SectionSamples.ds", find: "WHERE SECTION_CODE = ?sSection?", put: "WHERE SECTION_CODE <= ?sSection?", noticedBy: "no-section" },
	{ file: "SampleReport.ssl", find: "aRows[nRow][3], aRows[nRow][4]}", put: "aRows[nRow][4], aRows[nRow][3]}", noticedBy: "all-samples" },
	{ file: "SampleReport.ssl", find: "ORDER BY SECTION_CODE", put: "ORDER BY SECTION_CODE DESC", noticedBy: "two-sections" },
	{ file: "SampleReport.ssl", find: "aRow[5] <= dNow", put: "aRow[5] < dNow", noticedBy: "expired" },
	{ file: "SampleReport.ssl", find: "aRow[5] <= dDay", put: "aRow[5] < dDay", noticedBy: "expiring" },
	{ file: "SampleReport.ssl", find: "AND ACTIVE = 'Y' ORDER", put: "ORDER", noticedBy: "not-a-head" },
	{ file: "SampleReport.ssl", find: "yyyy-MM-dd HH:mm", put: "yyyy-MM-dd", noticedBy: "file" },
	{ file: "SampleReport.ssl", find: "'\"\"'", put: "'\"'", noticedBy: "file-quotes" },
	{ file: "SampleReport.ssl", find: "Expires\" + sEnd", put: "Expires\"", noticedBy: "file-empty" },
	{ file: "SampleReport.ssl", find: '.AND. aRow[3] != "DISPOSED"', put: "", noticedBy: "gone-left-out" },
	{ file: "SampleReport.ssl", find: ".NOT. Empty(sSection)", put: ".F.", noticedBy: "one-section" },
	{ file: "SampleReport.ssl", find: '{"NOT_YOUR_SECTION"', put: '{"NOT_A_HEAD"', noticedBy: "not-your-section" },
];
