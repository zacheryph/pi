// How the page names bb's Mod key: ⌘ on Apple platforms, Ctrl elsewhere.

const apple = () =>
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** "⌘" or "Ctrl+", ready to put in front of a key name. */
export const modKey = () => (apple() ? "⌘" : "Ctrl+");
