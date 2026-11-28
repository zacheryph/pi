import { customEntries, type BranchSource } from "#session-state";
import { readTodoActivity, type TodoActivity } from "#src/activity";
import { applyTodoArchive, TODO_ARCHIVE_TYPE, type TodoArchive } from "#src/archive";
import {
  applyTodoClaims,
  applyTodoHolders,
  applyTodoOutcomes,
  TODO_CLAIMS_TYPE,
  type TodoClaim,
  type TodoHolders,
  type TodoOutcomes,
} from "#src/claims";
import { applyTodoLink, TODO_LINK_TYPE, type TodoLinks } from "#src/links";
import { createEmptyTodoState, readTodoState, type TodoState } from "#src/state";

/** Local journals are authoritative; direct results may arrive after newer edits. */
export const TODO_JOURNAL_TYPE = "todo:journal";

export interface TodoSessionSnapshot {
  state: TodoState;
  activity: TodoActivity;
  /** Live subagent claims on this branch, by agent id. */
  claims: Map<string, TodoClaim>;
  /** Every agent that has held each task key on this branch, released ones included. */
  holders: TodoHolders;
  /** How each released agent's run ended, by agent id. */
  outcomes: TodoOutcomes;
  /** Task links announced on this branch, by agent id. */
  links: TodoLinks;
  /** Completed tasks moved off the list, oldest first. */
  archive: TodoArchive;
}

/** Other entry types, including ones an older pi-todo wrote, are skipped. */
export function replayTodoSession(ctx: BranchSource): TodoSessionSnapshot {
  let state = createEmptyTodoState();
  let activity: TodoActivity = new Map();
  let claims = new Map<string, TodoClaim>();
  let holders: TodoHolders = new Map();
  let outcomes: TodoOutcomes = new Map();
  let links: TodoLinks = new Map();
  let archive: TodoArchive = new Map();
  const types = [TODO_CLAIMS_TYPE, TODO_ARCHIVE_TYPE, TODO_JOURNAL_TYPE, TODO_LINK_TYPE];
  for (const record of customEntries(ctx.sessionManager.getBranch(), types)) {
    if (record.customType === TODO_ARCHIVE_TYPE) {
      archive = applyTodoArchive(archive, record.data);
      continue;
    }
    if (record.customType === TODO_CLAIMS_TYPE) {
      claims = applyTodoClaims(claims, record.data);
      holders = applyTodoHolders(holders, record.data);
      outcomes = applyTodoOutcomes(outcomes, record.data);
      continue;
    }
    if (record.customType === TODO_LINK_TYPE) {
      // Validated again: the journal is a file anyone could have edited.
      links = applyTodoLink(links, record.data).links;
      continue;
    }
    // The journal is the only todo state replayed; a malformed entry keeps the last valid one.
    const next = readTodoState(record.data);
    if (!next) continue;
    state = next;
    activity = readTodoActivity((record.data as { activity?: unknown }).activity, state);
  }
  return { state, activity, claims, holders, outcomes, links, archive };
}

export function replayTaskState(ctx: BranchSource): TodoState {
  return replayTodoSession(ctx).state;
}
