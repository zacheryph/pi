/**
 * Work's plugin RPC: `work.watch` (every row, then each change), `work.answer` and `work.run`,
 * each served by the hub with the `paseo` its handler context lends; and `work.tickets` (my Jira
 * tickets and their status) with `work.jira.refresh`, served by the Jira service, which needs
 * no `paseo`.
 */
import type { PluginServerContext } from "@getpaseo/plugin/server";

import { workAnswer, workRun, workWatch } from "../shared/rows.ts";
import { workJiraRefresh, workTickets } from "../shared/jira.ts";
import type { WorkHub } from "./hub.ts";
import type { JiraService } from "./jira/service.ts";

export type WorkRpcServer = Pick<PluginServerContext, "handle">;

export function serveWork(server: WorkRpcServer, hub: WorkHub, jira?: JiraService): void {
  server.handle(workWatch, (_input, context) => {
    const { paseo, signal } = context;
    if (signal.aborted) return;
    const held = hub.watch(paseo, (event) => {
      // An event pushed after the subscriber left is dropped; nothing to report.
      context.push(event).catch(() => undefined);
    });
    // Settling closes the subscription: only a failed start does, with its error.
    return new Promise<void>((resolve, reject) => {
      held.ready.catch((error: unknown) => {
        held.release();
        reject(error instanceof Error ? error : new Error(String(error)));
      });
      signal.addEventListener(
        "abort",
        () => {
          held.release();
          resolve();
        },
        { once: true },
      );
    });
  });
  server.handle(workAnswer, ({ key, response }, { paseo }) => hub.answer(paseo, key, response));
  server.handle(workRun, ({ key, action, args }, { paseo }) => hub.run(paseo, key, action, args));
  if (!jira) return;
  server.handle(workTickets, (_input, context) => {
    const { signal } = context;
    if (signal.aborted) return;
    const release = jira.watch((state) => {
      context.push(state).catch(() => undefined);
    });
    return new Promise<void>((resolve) => {
      signal.addEventListener(
        "abort",
        () => {
          release();
          resolve();
        },
        { once: true },
      );
    });
  });
  server.handle(workJiraRefresh, () => jira.refresh());
}
