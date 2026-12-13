/**
 * Scrolling the Work list to the ticket it was opened at, as plain code with no React.
 *
 * Positions arrive from `onLayout` (the Tickets section's offset in the list, and each ticket
 * row's offset in the section), and a focus arrives when Work is opened at a ticket or a ticket
 * is chosen from a pull request. A scroll happens once per focus, as soon as the section and the
 * focused row are both known: right away when a tap names a row that is already laid out (no new
 * layout will come for it), or when its layout arrives. A row's offset is looked up by its own
 * key, so a focus never scrolls to where the previous one was.
 */
export interface Focus {
  /** Changes with every request, even for the same ticket: a second tap scrolls again. */
  id: string;
  /** The ticket, in upper case. */
  key: string;
}

export interface Reveal {
  /** The Tickets section's offset in the list. */
  section(y: number): void;
  /** A ticket row's offset in the section. */
  row(key: string, y: number): void;
  /** Where to scroll to now, or `null` for nothing: a new id scrolls once more. */
  focus(next: Focus | null): void;
  /** The rows moved (another filter): scroll again once their new offsets are in. */
  moved(): void;
}

export function createReveal(scrollTo: (y: number) => void): Reveal {
  let section: number | undefined;
  const rows = new Map<string, number>();
  let focus: Focus | null = null;
  let done: string | null = null;
  const attempt = () => {
    if (!focus || section === undefined || done === focus.id) return;
    const row = rows.get(focus.key);
    if (row === undefined) return;
    done = focus.id;
    scrollTo(section + row);
  };
  return {
    section(y) {
      section = y;
      attempt();
    },
    row(key, y) {
      rows.set(key, y);
      attempt();
    },
    focus(next) {
      focus = next;
      done = null;
      attempt();
    },
    moved() {
      rows.clear();
      done = null;
    },
  };
}
