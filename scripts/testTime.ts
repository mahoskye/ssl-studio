/**
 * The longest a test may take, for every run of tests there is (scripts/test.ts, scripts/breaks.ts): what has time enough in one
 * of them has it in the other. Bun gives five seconds, which a test that writes 500 files does not always have beside three
 * others on Windows, nor one that times a call again on a busy machine (test/growth.ts).
 */
export const LONGEST = ["--timeout", "30000"];
