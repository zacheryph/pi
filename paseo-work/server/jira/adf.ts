/**
 * Jira's rich text (Atlassian Document Format) as plain text for a prompt: block nodes become
 * lines, list items get a dash or a number, links keep their address, mentions and emoji keep
 * their text.
 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const attrsOf = (node: Record<string, unknown>): Record<string, unknown> =>
  isRecord(node.attrs) ? node.attrs : {};

/** Deeper than any real document nests: what is below is left out, so a hostile one cannot overflow the stack. */
export const MAX_DEPTH = 32;

function inline(node: unknown, depth = 0): string {
  if (!isRecord(node) || depth > MAX_DEPTH) return "";
  const attrs = attrsOf(node);
  switch (node.type) {
    case "text": {
      const text = typeof node.text === "string" ? node.text : "";
      const link = Array.isArray(node.marks)
        ? node.marks.find((mark) => isRecord(mark) && mark.type === "link")
        : undefined;
      const href = isRecord(link) ? attrsOf(link).href : undefined;
      return typeof href === "string" && href !== text ? `${text} (${href})` : text;
    }
    case "hardBreak":
      return "\n";
    case "mention":
      return typeof attrs.text === "string" ? attrs.text : "@user";
    case "emoji":
      return typeof attrs.text === "string"
        ? attrs.text
        : typeof attrs.shortName === "string"
          ? attrs.shortName
          : "";
    case "inlineCard":
      return typeof attrs.url === "string" ? attrs.url : "";
    case "status":
      return typeof attrs.text === "string" ? `[${attrs.text}]` : "";
    default:
      return inlineChildren(node, depth);
  }
}

const inlineChildren = (node: Record<string, unknown>, depth: number): string =>
  Array.isArray(node.content) ? node.content.map((child) => inline(child, depth + 1)).join("") : "";

function lines(node: unknown, prefix = "", depth = 0): string[] {
  if (!isRecord(node) || depth > MAX_DEPTH) return [];
  const content: unknown[] = Array.isArray(node.content) ? node.content : [];
  switch (node.type) {
    case "doc":
    case "tableCell":
    case "tableHeader":
    case "panel":
    case "blockquote":
    case "listItem":
      return content.flatMap((child) => lines(child, prefix, depth + 1));
    case "bulletList":
    case "orderedList":
      return content.flatMap((item, index) => {
        const mark = node.type === "orderedList" ? `${index + 1}. ` : "- ";
        const inner = lines(item, `${prefix}  `, depth + 1);
        return inner.length ? [`${prefix}${mark}${inner[0]!.trimStart()}`, ...inner.slice(1)] : [];
      });
    case "tableRow":
      return [
        `${prefix}${content.map((cell) => lines(cell, "", depth + 1).join(" ")).join(" | ")}`,
      ];
    case "rule":
      return [`${prefix}---`];
    case "paragraph":
    case "heading":
    case "codeBlock":
      return inlineChildren(node, depth)
        .split("\n")
        .map((line) => prefix + line);
    default: {
      if (content.length && !["text", "mention", "emoji"].includes(String(node.type)))
        return content.flatMap((child) => lines(child, prefix, depth + 1));
      const text = inline(node, depth);
      return text ? text.split("\n").map((line) => prefix + line) : [];
    }
  }
}

/** Plain text of an ADF document; a string passes through; anything else is empty. */
export function adfToText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (!isRecord(value)) return "";
  return lines(value)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
