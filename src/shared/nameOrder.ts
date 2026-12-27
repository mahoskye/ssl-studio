/**
 * The order in which files, folders, scripts and procedures are listed: as one counts (`Script2` before `Script10`, 2.9
 * before 2.10) and whatever their capitals, as VS Code's Explorer has it. One collator for every comparison:
 * `localeCompare` with options makes one for each pair it is given.
 */
const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Orders two names. Two that a person reads alike still have an order, so that a list is the same each time. */
export const byName = (a: string, b: string): number => order.compare(a, b) || (a < b ? -1 : Number(a > b));
