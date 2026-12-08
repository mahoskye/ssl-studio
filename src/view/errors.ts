// Shared uncaught-error log populated by `src/view/main.tsx` and read by `src/view/selftest.ts`.
// Kept in a side-effect-free module so importing `selftest.ts` in tests does not boot `main.tsx`.
export const errors: string[] = [];
