import { createMemo, type Accessor } from "solid-js";

/**
 * A value for a view that stays mounted while another one is shown: it follows `read` while the view is in sight.
 * Out of sight it stays as it was and nothing behind it is asked, so that a save elsewhere costs the hidden view
 * nothing. Shown again, it is read anew. `none` stands for it until the view is shown for the first time.
 */
export function whileShown<T>(shown: Accessor<boolean>, read: Accessor<T>, none: T): Accessor<T> {
	return createMemo<T>((before) => (shown() ? read() : before === undefined ? none : before));
}
