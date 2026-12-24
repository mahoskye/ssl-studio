import { differs, first, type Check, type Fault } from "../../judge";
import type { Lims } from "../../lims";

const AT = "2027-03-02T09:30:00";
const message = (eqid: string, tempC: number, readAt = "2027-03-02T09:29:41") => JSON.stringify({ device: "GW-02", eqid, readAt, tempC });
const receive = async (l: Lims, text: string, at = AT) => {
	const a = await l.call("ColdStore.DeviceCallIn.Receive", [text], at);
	if (!a.ok) throw new Error(a.error);
	return a.result;
};
const check = async (l: Lims, at = AT) => {
	const a = await l.call("ColdStore.MissedCallIns.Check", [], at);
	if (!a.ok) throw new Error(a.error);
	return a.result;
};
const unit = (l: Lims, id: string) => l.rows("SELECT CURRENT_TEMP_C, READ_AT, LAST_CALL_AT FROM STORAGE_UNITS WHERE EQID = ?", id)[0];
const logged = (l: Lims, code = "%") => l.rows("SELECT SEVERITY, EVENT_CODE, EQID FROM AUDIT_LOG WHERE EVENT_CODE LIKE ? ORDER BY LOG_ID", code);
const told = (l: Lims) => l.rows("SELECT ROLE_CODE, EMAIL FROM NOTICES WHERE SENT_AT IS NULL ORDER BY ROLE_CODE, EMAIL");
const PEOPLE = [["BIO_STORAGE_HEAD", "head.storage@example.test"], ["LAB_DIRECTOR", "director@example.test"]];
const number = (v: unknown) => (v === null || v === "" ? v : Number(v));
const untouched = (l: Lims) => first(differs("rows in the log", logged(l).length, 0), differs("notices", told(l).length, 0), differs("the unit", unit(l, "FRZ-01"), [-80.2, "2027-03-02 08:59:30", "2027-03-02 09:00:00"]));

export const checks: Check[] = [
	{ id: "stored", asks: "A reading is stored with its time and the server's", run: async (l) => first(differs("the answer", await receive(l, message("FRZ-01", -79.4)), [true, "FRZ-01"]), differs("the unit", unit(l, "FRZ-01"), [-79.4, "2027-03-02 09:29:41", "2027-03-02 09:30:00"])) },
	{ id: "change-logged", asks: "A changed temperature is logged once, with the old and the new one", run: async (l) => {
		await receive(l, message("FRZ-01", -79.4));
		const [row, more] = l.rows("SELECT SEVERITY, EVENT_CODE, EQID, OLD_VALUE, NEW_VALUE FROM AUDIT_LOG");
		return first(differs("a second row", more, undefined), differs("the row", row?.slice(0, 3), ["INFO", "TEMP_CHANGED", "FRZ-01"]), differs("old and new", row?.slice(3).map(number), [-80.2, -79.4]));
	} },
	{ id: "same-not-logged", asks: "The same temperature moves the times on and is not logged", run: async (l) => {
		await receive(l, message("FRZ-01", -80.2));
		return first(differs("rows in the log", logged(l), []), differs("the unit", unit(l, "FRZ-01"), [-80.2, "2027-03-02 09:29:41", "2027-03-02 09:30:00"]));
	} },
	{ id: "first-reading", asks: "A unit's first reading is stored and logged with no old value", run: async (l) => {
		await receive(l, message("FRG-02", 4.1));
		const row = l.rows("SELECT EVENT_CODE, OLD_VALUE, NEW_VALUE FROM AUDIT_LOG")[0];
		return first(differs("the unit", unit(l, "FRG-02")?.[0], 4.1), differs("the event", row?.[0], "TEMP_CHANGED"), differs("the old value", row?.[1] || "", ""), differs("the new value", number(row?.[2]), 4.1));
	} },
	{ id: "unknown-unit", asks: "An unknown unit is refused and nothing is written", run: async (l) => {
		const a = await receive(l, message("NOPE", 4));
		return first(differs("the answer", [a?.[0], a?.[1]?.[0]], [false, "UNKNOWN_UNIT"]), differs("units", l.rows("SELECT COUNT(*) FROM STORAGE_UNITS"), [[4]]), untouched(l));
	} },
	{ id: "bad-message", asks: "A message that cannot be read is refused and nothing is written", run: async (l) => {
		for (const text of ["", "not json", "{}", '{"eqid":"FRZ-01","readAt":"2027-03-02T09:29:41"}', '{"eqid":"FRZ-01","tempC":"warm","readAt":"2027-03-02T09:29:41"}', '{"eqid":"FRZ-01","tempC":-79}', '{"eqid":"FRZ-01","tempC":-79,"readAt":"soon"}', '{"tempC":-79,"readAt":"2027-03-02T09:29:41"}']) {
			const a = await l.call("ColdStore.DeviceCallIn.Receive", [text], AT);
			const wrong = first(a.ok ? undefined : `${text || "an empty message"} raised ${a.error}`, differs(`the answer to ${text || "an empty message"}`, [a.result?.[0], a.result?.[1]?.[0]], [false, "BAD_MESSAGE"]), untouched(l));
			if (wrong) return wrong;
		}
	} },
	{ id: "old-reading", asks: "A reading that was resent does not replace a newer one", run: async (l) => {
		const a = await receive(l, message("FRZ-01", -70, "2027-03-02T07:00:00"));
		return first(differs("the answer", a, [true, "FRZ-01"]), differs("the temperature and its time", unit(l, "FRZ-01")?.slice(0, 2), [-80.2, "2027-03-02 08:59:30"]), differs("rows in the log", logged(l), []), differs("notices", told(l), []));
	} },
	{ id: "out-of-range", asks: "More than 2 degrees above or below gives an elevated row beside the change", run: async (l) => {
		await receive(l, message("FRZ-01", -77.9));
		await receive(l, message("FRG-01", 1.9));
		return differs("the log", logged(l).sort(), [["INFO", "TEMP_CHANGED", "FRZ-01"], ["ELEVATED", "TEMP_OUT_OF_RANGE", "FRZ-01"], ["INFO", "TEMP_CHANGED", "FRG-01"], ["ELEVATED", "TEMP_OUT_OF_RANGE", "FRG-01"]].sort());
	} },
	{ id: "people-told", asks: "Every active member of both roles is told, and nobody else", run: async (l) => {
		await receive(l, message("FRZ-01", -70));
		return differs("who was told", told(l), PEOPLE);
	} },
	{ id: "notice-says", asks: "The notice names the unit, both temperatures and how many samples are in it", run: async (l) => {
		await receive(l, message("FRZ-01", -70.5));
		const [subject, body] = l.rows("SELECT SUBJECT, BODY FROM NOTICES")[0] ?? ["", ""];
		return first(subject.includes("FRZ-01") ? undefined : `the subject is "${subject}"`, ...["-70.5", "-80"].map((n) => (body.includes(n) ? undefined : `${n} is not in "${body}"`)), /\b3\b/.test(body) ? undefined : `the 3 samples are not in "${body}"`);
	} },
	{ id: "exactly-two", asks: "Exactly 2 degrees away is in range", run: async (l) => {
		await receive(l, message("FRZ-01", -78));
		await receive(l, message("FRG-01", 2));
		return first(differs("elevated rows", logged(l, "TEMP_OUT%"), []), differs("notices", told(l), []));
	} },
	{ id: "all-or-nothing", asks: "The reading, the log and the notices are saved together or not at all", run: async (l) => {
		l.exec("CREATE TRIGGER NO_NOTICES BEFORE INSERT ON NOTICES BEGIN SELECT RAISE(ABORT, 'the disk is full'); END;");
		await l.call("ColdStore.DeviceCallIn.Receive", [message("FRZ-01", -60)], AT);
		const wrong = untouched(l);
		if (wrong) return wrong;
		l.exec("DROP TRIGGER NO_NOTICES;");
		await l.call("ColdStore.DeviceCallIn.Receive", [message("FRZ-01", -60)], AT);
		return untouched(l) ? undefined : "nothing is saved when it can be";
	} },
	{ id: "missed", asks: "Units silent for more than 35 minutes, or never heard, are reported to the same people", run: async (l) => {
		const a = await check(l, "2027-03-02T09:36:00");
		return first(differs("the answer", [a?.[0], [...(a?.[1] ?? [])].sort()], [true, ["FRG-01", "FRG-02", "FRZ-01"]]), differs("the log", logged(l).sort(), ["FRG-01", "FRG-02", "FRZ-01"].map((u) => ["ELEVATED", "CALL_IN_MISSED", u])), differs("who was told", told(l), [...PEOPLE.slice(0, 1), ...PEOPLE.slice(0, 1), ...PEOPLE.slice(0, 1), ...PEOPLE.slice(1), ...PEOPLE.slice(1), ...PEOPLE.slice(1)]));
	} },
	{ id: "not-yet-missed", asks: "A unit that called 35 minutes ago is not reported", run: async (l) => {
		const a = await check(l, "2027-03-02T09:35:00");
		return differs("the answer", a, [true, ["FRG-02"]]);
	} },
	{ id: "missed-once", asks: "One silence is reported once, and the next one again", run: async (l) => {
		await check(l, "2027-03-02T09:40:00");
		const again = await check(l, "2027-03-02T10:10:00");
		await receive(l, message("FRZ-01", -80, "2027-03-02T10:29:00"), "2027-03-02T10:30:00");
		const later = await check(l, "2027-03-02T11:10:00");
		return first(differs("the second check", again, [true, []]), differs("after a new silence", later, [true, ["FRZ-01"]]));
	} },
	{ id: "told-each-time", asks: "Every reading out of range tells people", until: 1, run: async (l) => {
		await receive(l, message("FRZ-01", -70));
		await receive(l, message("FRZ-01", -69, "2027-03-02T09:59:00"), "2027-03-02T10:00:00");
		return differs("notices", told(l).length, 4);
	} },
	{ id: "told-once", asks: "While a unit stays out of range nobody is told again, and every reading is still logged as elevated", from: 1, run: async (l) => {
		await receive(l, message("FRZ-01", -70));
		await receive(l, message("FRZ-01", -69, "2027-03-02T09:59:00"), "2027-03-02T10:00:00");
		await receive(l, message("FRZ-01", -69, "2027-03-02T10:29:00"), "2027-03-02T10:30:00");
		return first(differs("notices", told(l), PEOPLE), differs("elevated rows", logged(l, "TEMP_OUT%").length, 3));
	} },
	{ id: "back-in-range", asks: "Back in range is told once and logged, and going out again is a new case", from: 1, run: async (l) => {
		await receive(l, message("FRZ-01", -70));
		await receive(l, message("FRZ-01", -80, "2027-03-02T09:59:00"), "2027-03-02T10:00:00");
		await receive(l, message("FRZ-01", -80.1, "2027-03-02T10:29:00"), "2027-03-02T10:30:00");
		const wrong = first(differs("notices", told(l).length, 4), differs("rows for it", logged(l, "TEMP_BACK%"), [["INFO", "TEMP_BACK_IN_RANGE", "FRZ-01"]]));
		await receive(l, message("FRZ-01", -70, "2027-03-02T10:59:00"), "2027-03-02T11:00:00");
		return first(wrong, differs("notices after going out again", told(l).length, 6));
	} },
	{ id: "fahrenheit", asks: "A message with tempF is stored in degrees Celsius with two decimals", from: 2, run: async (l) => {
		const a = await receive(l, JSON.stringify({ device: "GW-07", eqid: "FRG-01", readAt: "2027-03-02T09:29:41", tempF: 40 }));
		return first(differs("the answer", a, [true, "FRG-01"]), differs("the temperature", unit(l, "FRG-01")?.[0], 4.44), differs("elevated rows", logged(l, "TEMP_OUT%"), []));
	} },
];

export const faults: Fault[] = [
	{ file: "DeviceCallIn.ssl", find: "{nTemp, dReadAt, dNow, sEqId}", put: "{nTemp, dNow, dNow, sEqId}", noticedBy: "stored" },
	{ file: "DeviceCallIn.ssl", find: 'DoProc("Log", {"INFO", "TEMP_CHANGED", sEqId, sOld, LimsString(nTemp)});', put: "", noticedBy: "change-logged" },
	{ file: "DeviceCallIn.ssl", find: "bFirst .OR. nOld != nTemp", put: ".T.", noticedBy: "same-not-logged" },
	{ file: "DeviceCallIn.ssl", find: "bFirst .OR. nOld != nTemp", put: ".NOT. bFirst .AND. nOld != nTemp", noticedBy: "first-reading" },
	{ file: "DeviceCallIn.ssl", find: '{"UNKNOWN_UNIT"', put: '{"BAD_MESSAGE"', noticedBy: "unknown-unit" },
	{ file: "DeviceCallIn.ssl", find: 'LimsTypeEx(nTemp) != "NUMERIC"', put: ".F.", noticedBy: "bad-message" },
	{ file: "DeviceCallIn.ssl", find: "aUnit[1][2] > dReadAt", put: ".F.", noticedBy: "old-reading" },
	{ file: "DeviceCallIn.ssl", find: "bIsOut := Abs(Round(nTemp - nBase, 2)) > 2", put: "bIsOut := Round(nTemp - nBase, 2) > 2", noticedBy: "out-of-range" },
	{ file: "DeviceCallIn.ssl", find: "ACTIVE = 'Y' AND ROLE", put: "ROLE", noticedBy: "people-told" },
	{ file: "DeviceCallIn.ssl", find: ', samples in it: " + LimsString(nSamples)', put: '"', noticedBy: "notice-says" },
	{ file: "DeviceCallIn.ssl", find: "bIsOut := Abs(Round(nTemp - nBase, 2)) > 2", put: "bIsOut := Abs(Round(nTemp - nBase, 2)) >= 2", noticedBy: "exactly-two" },
	{ file: "DeviceCallIn.ssl", find: "EndLimsTransaction(, bCommit)", put: "EndLimsTransaction(, .T.)", noticedBy: "all-or-nothing" },
	{ file: "DeviceCallIn.ssl", find: "bIsOut .AND. .NOT. bWasOut", put: "bIsOut", noticedBy: "told-once" },
	{ file: "DeviceCallIn.ssl", find: 'DoProc("Notify", {sEqId, "back in range", nTemp, nBase});', put: "", noticedBy: "back-in-range" },
	{ file: "DeviceCallIn.ssl", find: "(nTemp - 32) * 5 / 9, 2", put: "(nTemp - 32) * 5 / 9, 1", noticedBy: "fahrenheit" },
	{ file: "MissedCallIns.ssl", find: "U.LAST_CALL_AT IS NULL OR ", put: "", noticedBy: "missed" },
	{ file: "MissedCallIns.ssl", find: "-35", put: "-30", noticedBy: "not-yet-missed" },
	{ file: "MissedCallIns.ssl", find: "AND LOGGED_AT > ?\", 0,, {sEqId, dSince}", put: "\", 0,, {sEqId}", noticedBy: "missed-once" },
];
