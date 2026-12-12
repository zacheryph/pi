/**
 * What Work needs from Jira, with no word of how it is read: twg today (`twg.ts`). A client
 * that talks OAuth to Atlassian directly can replace it without touching the service, the RPC
 * or any screen.
 */
import type { JiraSignIn, JiraTicket, JiraTicketDetail, SprintScope } from "../../shared/jira.ts";

/** One list of my tickets; `truncated` says the list reached the most a read brings. */
export interface JiraTickets {
  tickets: JiraTicket[];
  truncated: boolean;
}

export interface JiraClient {
  /**
   * How to sign in when Jira says you are signed out: a command a terminal can run. Shown by
   * the client, which never names the tool itself.
   */
  readonly signIn?: JiraSignIn;
  /**
   * The tickets assigned to me: `current` is in an open sprint, `next` in the future sprint
   * that starts first on its board, `any` is everything not done. Rejects with a `JiraError`;
   * aborting `signal` stops the read.
   */
  myTickets(query: { sprint: SprintScope; signal?: AbortSignal }): Promise<JiraTickets>;
  /** One ticket with its description (plain text) and comments. Rejects with a `JiraError`. */
  ticket(key: string, options?: { signal?: AbortSignal }): Promise<JiraTicketDetail>;
}

export type JiraFailure = "missing" | "signed-out" | "error";

/** Why Jira could not be read; `kind` is what the status shows. */
export class JiraError extends Error {
  readonly kind: JiraFailure;
  constructor(kind: JiraFailure, message: string) {
    super(message);
    this.name = "JiraError";
    this.kind = kind;
  }
}
