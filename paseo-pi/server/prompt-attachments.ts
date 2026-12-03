// Copied from getpaseo/paseo v0.18.2 (Apache-2.0),
// packages/server/src/server/agent/prompt-attachments.ts: renderPromptAttachmentAsText and its
// helpers. Changed: it reads the provider protocol's attachments, and names a forge by its id
// in place of the protocol's forge manifest.
import type { ProviderContent } from "@getpaseo/plugin/server/provider";

/** A prompt block other than an image: text, or one of Paseo's attachments. */
export type PromptAttachment = Exclude<ProviderContent, { type: "image" }>;

const REVIEW_LINE_MARKERS = { add: "+", remove: "-", context: " " } as const;

const FORGE_LABELS: Record<string, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  gitea: "Gitea",
  forgejo: "Forgejo",
  bitbucket: "Bitbucket",
};

export function renderPromptAttachmentAsText(attachment: PromptAttachment): string {
  switch (attachment.type) {
    case "forge_change_request":
      return renderChangeRequestAttachment({ ...attachment, forge: attachment.forge ?? "github" });
    case "github_pr":
      return renderChangeRequestAttachment({ ...attachment, forge: "github" });
    case "forge_issue":
      return renderIssueAttachment({ ...attachment, forge: attachment.forge ?? "github" });
    case "github_issue":
      return renderIssueAttachment({ ...attachment, forge: "github" });
    case "text":
      return attachment.text;
    case "review": {
      const lines = [`Paseo review attachment (${attachment.mode})`, `CWD: ${attachment.cwd}`];
      if (attachment.baseRef) {
        lines.push(`Base: ${attachment.baseRef}`);
      }
      attachment.comments.forEach((comment, index) => {
        lines.push(
          "",
          `Comment ${index + 1}: ${comment.filePath}:${comment.side}:${comment.lineNumber}`,
          comment.body,
          comment.context.hunkHeader,
        );
        const target = comment.context.targetLine;
        for (const line of comment.context.lines) {
          const isTarget =
            line.oldLineNumber === target.oldLineNumber &&
            line.newLineNumber === target.newLineNumber &&
            line.type === target.type &&
            line.content === target.content;
          const prefix = isTarget ? "> " : "  ";
          const oldLn = padLineNumber(line.oldLineNumber);
          const newLn = padLineNumber(line.newLineNumber);
          lines.push(`${prefix}${oldLn} ${newLn} ${REVIEW_LINE_MARKERS[line.type]}${line.content}`);
        }
      });
      return lines.join("\n");
    }
    case "uploaded_file":
      return [
        `Uploaded file: ${attachment.fileName}`,
        `Path: ${attachment.path}`,
        `MIME: ${attachment.mimeType}`,
        `Size: ${attachment.size} bytes`,
      ].join("\n");
  }
}

function renderChangeRequestAttachment(input: {
  forge: string;
  number: number;
  title: string;
  url: string;
  body?: string | null;
  projectPath?: string;
  baseRefName?: string | null;
  headRefName?: string | null;
}): string {
  const abbrev = input.forge === "gitlab" ? "MR" : "PR";
  const prefix = input.forge === "gitlab" ? "!" : "#";
  const lines = [
    `${forgeLabel(input.forge)} ${abbrev} ${prefix}${input.number}: ${input.title}`,
    input.url,
  ];
  if (input.projectPath) lines.push(`Project: ${input.projectPath}`);
  if (input.baseRefName) lines.push(`Base: ${input.baseRefName}`);
  if (input.headRefName) lines.push(`Head: ${input.headRefName}`);
  if (input.body) lines.push("", input.body);
  return lines.join("\n");
}

function renderIssueAttachment(input: {
  forge: string;
  number: number;
  title: string;
  url: string;
  body?: string | null;
  projectPath?: string;
}): string {
  const lines = [`${forgeLabel(input.forge)} Issue #${input.number}: ${input.title}`, input.url];
  if (input.projectPath) lines.push(`Project: ${input.projectPath}`);
  if (input.body) lines.push("", input.body);
  return lines.join("\n");
}

function forgeLabel(forge: string): string {
  return FORGE_LABELS[forge] ?? forge;
}

function padLineNumber(lineNumber: number | null): string {
  return (lineNumber?.toString() ?? "-").padStart(2);
}
