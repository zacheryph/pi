/**
 * What Work needs from Jira, with no word of how it is read: twg today (`twg.ts`). A client
 * that talks OAuth to Atlassian directly can replace it without touching the service, the RPC
 * or any screen.
 */
import type { JiraTicket, JiraTicketDetail, SprintScope } from "../../shared/jira.ts";

export interface JiraClient {
  /**
   * The tickets assigned to me: `current` is in an open sprint, `next` in the future sprint
   * that starts first on its board, `any` is everything not done. Rejects with a `JiraError`.
   */
  myTickets(query: { sprint: SprintScope }): Promise<JiraTicket[]>;
  /** One ticket with its description (plain text) and comments. Rejects with a `JiraError`. */
  ticket(key: string): Promise<JiraTicketDetail>;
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
