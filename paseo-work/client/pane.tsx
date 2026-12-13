/**
 * The Work screen's pieces: a row of the list, and the reading pane that shows one row in full
 * with what can be done about it. The look is Personal Pi's Attention screen
 * (`paseo-pi/client/attention-pane.tsx`), copied: plugins cannot import each other.
 *
 * - A question is answered inline with a Questions form: options (one, or several for a
 *   multi-select question), words of your own, a note per question and one for the whole.
 * - A permission request gets its own buttons, or Allow and Deny.
 * - Reply, dismiss, open and load-details controls follow the row's `capabilities`
 *   (`rowControls`). An owed item whose source cannot both reply and dismiss falls back to its
 *   `row.deepLink`: Personal Pi's attention panel, where it can.
 * - Every row can open its agent.
 * - A pull request row (`kind: "pr"`) has no agent: its pane (`PrPane`) opens the PR, its
 *   workspace, the workspace's agents and any Personal Pi review request folded into it.
 */
import { useAgent, type PluginHostProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";

import type {
  PrGroup,
  WorkDeepLink,
  WorkOutcome,
  WorkQuestion,
  WorkResponse,
  WorkRow,
} from "../shared/rows.ts";
import {
  choose,
  complete,
  detailText,
  emptyDrafts,
  checksText,
  draftText,
  kindLabel,
  outcomeText,
  permissionButtons,
  prName,
  reviewText,
  replyArgs,
  rowControls,
  rowIcon,
  rowMeta,
  stateText,
  toResponse,
  type Draft,
} from "./model.ts";

export type Colors = PluginHostProps["theme"]["colors"];

export interface Look {
  colors: Colors;
  /** The inset from the screen's edges: 16 on phones, as Paseo's chat has, 24 on desktop. */
  inset: number;
}

/** What the pane asks the plugin to do. */
export interface WorkActions {
  answer(key: string, response: WorkResponse): Promise<WorkOutcome>;
  /** Run one of the row's source actions (`reply`, `dismiss`, `open`, `loadDetail`). */
  run(key: string, action: string, args?: unknown): Promise<WorkOutcome>;
  openUrl(url: string): void;
  /** Open a deep link in a workspace: the row's own, or a folded review request's. */
  openDeepLink(target: { workspaceId: string; deepLink: WorkDeepLink }): void;
}

/** The pane's widest content: Paseo's chat column. */
export const PANE_WIDTH = 760;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

// ---------------------------------------------------------------------------------------------
// A row of the list
// ---------------------------------------------------------------------------------------------

interface InboxRowProps {
  look: Look;
  row: WorkRow;
  selected: boolean;
  onPress: () => void;
  /** A pull request row's tickets, from the link index. */
  tickets?: readonly string[];
  /** Why the row is listed when it would not be: replaces "Review requested" in its status. */
  note?: string | undefined;
}

export function InboxRow(props: InboxRowProps) {
  return props.row.pr ? <PrListRow {...props} /> : <AgentListRow {...props} />;
}

/** The colour of a pull request group: red for what is failing, green for what can merge. */
function groupColor(look: Look, group: PrGroup): string {
  const { colors } = look;
  switch (group) {
    case "failing":
      return colors.statusDanger;
    case "changes":
    case "conflicting":
      return colors.statusWarning;
    case "ready":
    case "merged":
      return colors.statusSuccess;
    default:
      return colors.foregroundMuted;
  }
}

/** A pull request in the list: its title, then which it is, then how its checks and review stand. */
function PrListRow(props: InboxRowProps) {
  const { look, row } = props;
  const { colors } = look;
  const pr = row.pr!;
  const status = [
    props.tickets?.length ? props.tickets.join(", ") : null,
    draftText(pr),
    checksText(pr),
    reviewText(pr),
    // A row listed only for its review request says so (its own state's chip is off).
    props.note ?? (pr.reviews.length ? "Review requested" : null),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: props.selected }}
      testID={`work-row-${row.key}`}
      onPress={props.onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        gap: 12,
        paddingHorizontal: look.inset,
        paddingVertical: 10,
        backgroundColor: props.selected || pressed ? colors.surface2 : "transparent",
        borderLeftWidth: 3,
        borderLeftColor: props.selected ? colors.accent : "transparent",
      })}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon name={rowIcon(row)} size={16} color={groupColor(look, pr.group)} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 14 }}>
          {row.title}
        </Text>
        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {prName(pr)}
        </Text>
        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {status}
        </Text>
      </View>
    </Pressable>
  );
}

function AgentListRow(props: InboxRowProps) {
  const { look, row } = props;
  const { colors } = look;
  const agent = useAgentName(row.agentId);
  const preview = [agent, row.reason].filter(Boolean).join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: props.selected }}
      testID={`work-row-${row.key}`}
      onPress={props.onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        gap: 12,
        paddingHorizontal: look.inset,
        paddingVertical: 10,
        backgroundColor: props.selected || pressed ? colors.surface2 : "transparent",
        borderLeftWidth: 3,
        borderLeftColor: props.selected ? colors.accent : "transparent",
      })}
    >
      <View style={{ paddingTop: 2 }}>
        <Icon
          name={rowIcon(row)}
          size={16}
          color={
            row.blocking
              ? colors.statusDanger
              : row.kind === "error"
                ? colors.statusWarning
                : colors.foregroundMuted
          }
        />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 14 }}>
            {row.title}
          </Text>
          <StatePill look={look} row={row} />
        </View>
        <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {preview}
        </Text>
      </View>
    </Pressable>
  );
}

function StatePill({ look, row }: { look: Look; row: WorkRow }) {
  const { colors } = look;
  const text = stateText(row);
  const color = row.pr
    ? groupColor(look, row.pr.group)
    : text === "Blocking"
      ? colors.statusDanger
      : text === "Stale"
        ? colors.foregroundMuted
        : colors.statusWarning;
  return (
    <View
      style={{
        paddingHorizontal: 6,
        borderRadius: 4,
        backgroundColor: colors.surface1,
        borderWidth: 1,
        borderColor: colors.border,
      }}
    >
      <Text style={{ color, fontSize: 11, fontWeight: "600" }}>{text}</Text>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// The reading pane
// ---------------------------------------------------------------------------------------------

interface WorkPaneProps {
  look: Look;
  row: WorkRow;
  now: number;
  actions: WorkActions;
  onOpenAgent: ((agentId: string) => void) | undefined;
  onOpenWorkspace: ((workspaceId: string) => void) | undefined;
  /** A pull request's tickets (from the link index), and what a tap on one does. */
  ticketKeys?: readonly string[];
  onOpenTicket?: ((key: string) => void) | undefined;
  onBack: (() => void) | undefined;
}

export function WorkPane(props: WorkPaneProps) {
  return props.row.pr ? <PrPane {...props} /> : <AgentPane {...props} />;
}

/** A pull request: how it stands, and where to go from it (the PR, its workspace, its agents). */
function PrPane(props: WorkPaneProps) {
  const { look, row, actions } = props;
  const { colors } = look;
  const pr = row.pr!;
  const facts = [
    draftText(pr),
    reviewText(pr),
    checksText(pr),
    pr.conflicting ? "Has merge conflicts" : null,
  ].filter((fact): fact is string => !!fact);
  return (
    <View style={{ flex: 1 }} testID="work-pane">
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: look.inset }}>
        <View style={{ width: "100%", maxWidth: PANE_WIDTH, gap: 12 }}>
          {props.onBack ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to the list"
              testID="work-back"
              onPress={props.onBack}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                alignSelf: "flex-start",
              }}
            >
              <Icon name="ChevronLeft" size={16} color={colors.foregroundMuted} />
              <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>Work</Text>
            </Pressable>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <Icon name={rowIcon(row)} size={14} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {`${kindLabel(row)} · ${prName(pr)}`}
            </Text>
            <StatePill look={look} row={row} />
          </View>
          <Text style={{ color: colors.foreground, fontSize: 17 }}>{row.title}</Text>
          {rowMeta(row, props.now) ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {rowMeta(row, props.now)}
            </Text>
          ) : null}
          <View style={{ gap: 2 }} testID="work-pr-status">
            {facts.map((fact) => (
              <Text key={fact} style={{ color: colors.foreground, fontSize: 14 }}>
                {fact}
              </Text>
            ))}
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {row.link ? (
              <Button
                look={look}
                primary
                label="Open PR"
                testID="work-open-pr"
                onPress={() => actions.openUrl(row.link!.url)}
              />
            ) : null}
            {props.onOpenWorkspace && row.workspaceId ? (
              <Button
                look={look}
                label="Open workspace"
                testID="work-open-workspace"
                onPress={() => props.onOpenWorkspace?.(row.workspaceId)}
              />
            ) : null}
          </View>
          {props.ticketKeys?.length && props.onOpenTicket ? (
            <View style={{ gap: 8 }} testID="work-pr-tickets">
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                Ticket
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {props.ticketKeys.map((key) => (
                  <Button
                    key={key}
                    look={look}
                    label={key}
                    testID={`work-open-ticket-${key}`}
                    onPress={() => props.onOpenTicket?.(key)}
                  />
                ))}
              </View>
            </View>
          ) : null}
          {pr.reviews.length ? (
            <View style={{ gap: 8 }} testID="work-pr-reviews">
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                Review requested
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {pr.reviews.map((review) => (
                  <ReviewButton
                    key={review.key}
                    look={look}
                    review={review}
                    onOpen={() => {
                      if (review.deepLink && review.workspaceId) {
                        actions.openDeepLink({
                          workspaceId: review.workspaceId,
                          deepLink: review.deepLink,
                        });
                        props.onOpenWorkspace?.(review.workspaceId);
                      } else props.onOpenAgent?.(review.agentId);
                    }}
                  />
                ))}
              </View>
            </View>
          ) : null}
          {pr.agentIds.length && props.onOpenAgent ? (
            <View style={{ gap: 8 }} testID="work-pr-agents">
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                Agents in this workspace
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {pr.agentIds.map((agentId) => (
                  <AgentButton
                    key={agentId}
                    look={look}
                    agentId={agentId}
                    onOpen={() => props.onOpenAgent?.(agentId)}
                  />
                ))}
              </View>
            </View>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

function AgentButton(props: { look: Look; agentId: string; onOpen: () => void }) {
  const name = useAgentName(props.agentId);
  return (
    <Button
      look={props.look}
      label={name}
      testID={`work-open-agent-${props.agentId}`}
      onPress={props.onOpen}
    />
  );
}

function ReviewButton(props: {
  look: Look;
  review: { key: string; agentId: string; title: string };
  onOpen: () => void;
}) {
  const name = useAgentName(props.review.agentId);
  return (
    <Button
      look={props.look}
      label={`${props.review.title} · ${name}`}
      testID="work-open-review"
      onPress={props.onOpen}
    />
  );
}

function AgentPane(props: WorkPaneProps) {
  const { look, row, actions } = props;
  const { colors } = look;
  const agent = useAgentName(row.agentId);
  const [note, setNote] = useState<{ text: string; error?: boolean } | undefined>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [detail, setDetail] = useState("");
  const [reply, setReply] = useState("");
  /** One request at a time. */
  const perform = async (
    start: string,
    call: () => Promise<WorkOutcome>,
    done: string,
  ): Promise<WorkOutcome | null> => {
    if (pending.current) return null;
    pending.current = true;
    setBusy(true);
    setNote({ text: start });
    try {
      const outcome = await call();
      const refused = outcomeText(outcome);
      setNote(refused ? { text: refused, error: true } : { text: done });
      return refused ? null : outcome;
    } catch (error) {
      setNote({ text: errorText(error), error: true });
      return null;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const answer = async (start: string, response: WorkResponse, done: string) =>
    (await perform(start, () => actions.answer(row.key, response), done)) !== null;
  const run = (start: string, action: string, done: string, args?: unknown) =>
    perform(start, () => actions.run(row.key, action, args), done);
  // Every control follows what the row's source says it can do.
  const controls = rowControls(row);
  const canAnswer = controls.answer;
  const deepLink = controls.deepLink ? row.deepLink : undefined;
  const inlineOwed = controls.reply || controls.dismiss;
  return (
    <View style={{ flex: 1 }} testID="work-pane">
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: look.inset }}>
        <View style={{ width: "100%", maxWidth: PANE_WIDTH, gap: 12 }}>
          {props.onBack ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to the list"
              testID="work-back"
              onPress={props.onBack}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                alignSelf: "flex-start",
              }}
            >
              <Icon name="ChevronLeft" size={16} color={colors.foregroundMuted} />
              <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>Work</Text>
            </Pressable>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <Icon name={rowIcon(row)} size={14} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {`${kindLabel(row)} · ${agent}`}
            </Text>
            <StatePill look={look} row={row} />
          </View>
          <Text style={{ color: colors.foreground, fontSize: 17 }}>{row.title}</Text>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {rowMeta(row, props.now)}
          </Text>
          {row.reason ? (
            <Text
              style={{
                color: row.kind === "error" ? colors.statusDanger : colors.foreground,
                fontSize: 14,
              }}
            >
              {row.reason}
            </Text>
          ) : null}
          {row.kind === "question" && row.questions && canAnswer ? (
            <Questions
              look={look}
              questions={row.questions}
              busy={busy}
              onSubmit={(response) =>
                answer("Sending your answers…", response, "Answers sent; the agent carries on.")
              }
              onDecline={() =>
                answer(
                  "Declining…",
                  { type: "decision", behavior: "deny" },
                  "Declined; the agent carries on without answers.",
                )
              }
            />
          ) : null}
          {row.kind === "permission" && canAnswer ? (
            <View
              style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}
              testID="work-permission"
            >
              {permissionButtons(row).map((button, index) => (
                <Button
                  key={button.id ?? index}
                  look={look}
                  primary={button.variant === "primary"}
                  danger={button.variant === "danger"}
                  label={button.label}
                  disabled={busy}
                  testID={`work-permission-${button.id ?? button.behavior}`}
                  onPress={() =>
                    void answer(
                      `${button.label}…`,
                      {
                        type: "decision",
                        behavior: button.behavior,
                        ...(button.id === undefined ? {} : { actionId: button.id }),
                      },
                      button.behavior === "allow" ? "Allowed." : "Denied.",
                    )
                  }
                />
              ))}
            </View>
          ) : null}
          {row.kind === "owed" && !deepLink && !inlineOwed ? (
            <Message look={look} text="Reply to it or dismiss it in its agent." />
          ) : null}
          {controls.reply ? (
            <View style={{ gap: 8 }} testID="work-reply">
              <TextInput
                value={reply}
                editable={!busy}
                onChangeText={setReply}
                placeholder="Reply…"
                placeholderTextColor={colors.foregroundMuted}
                multiline
                testID="work-reply-text"
                style={{
                  padding: 8,
                  minHeight: 48,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: colors.surface1,
                  color: colors.foreground,
                  fontSize: 13,
                }}
              />
              <View style={{ flexDirection: "row", gap: 8 }}>
                <Button
                  look={look}
                  primary
                  label="Send reply"
                  disabled={busy || !reply.trim()}
                  testID="work-reply-send"
                  onPress={() =>
                    void run("Sending your reply…", "reply", "Reply sent.", replyArgs(reply)).then(
                      (outcome) => outcome && setReply(""),
                    )
                  }
                />
              </View>
            </View>
          ) : null}
          {detail ? (
            <Text
              selectable
              testID="work-detail"
              style={{ color: colors.foreground, fontSize: 13 }}
            >
              {detail}
            </Text>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {controls.open ? (
              <Button
                look={look}
                label="Open"
                disabled={busy}
                testID="work-open"
                onPress={() => void run("Opening…", "open", "Opened.")}
              />
            ) : null}
            {controls.loadDetail ? (
              <Button
                look={look}
                label="Load details"
                disabled={busy}
                testID="work-load-detail"
                onPress={() =>
                  void run("Loading details…", "loadDetail", "Details loaded.").then(
                    (outcome) => outcome?.ok && setDetail(detailText(outcome.result)),
                  )
                }
              />
            ) : null}
            {controls.dismiss ? (
              <Button
                look={look}
                label="Dismiss"
                disabled={busy}
                testID="work-dismiss"
                onPress={() => void run("Dismissing…", "dismiss", "Dismissed.")}
              />
            ) : null}
            {deepLink ? (
              <Button
                look={look}
                primary
                label="Open in agent"
                testID="work-open-in-agent"
                onPress={() => {
                  actions.openDeepLink({ workspaceId: row.workspaceId, deepLink: row.deepLink! });
                  props.onOpenWorkspace?.(row.workspaceId);
                }}
              />
            ) : null}
            {row.link ? (
              <Button
                look={look}
                primary={!deepLink}
                label={`Open ${row.link.label}`}
                onPress={() => actions.openUrl(row.link!.url)}
              />
            ) : null}
            {props.onOpenAgent ? (
              <Button
                look={look}
                primary={row.kind === "error"}
                label="Open agent"
                testID="work-open-agent"
                onPress={() => props.onOpenAgent?.(row.agentId)}
              />
            ) : null}
          </View>
          {note ? (
            <Text
              accessibilityRole="text"
              testID="work-note"
              style={{
                color: note.error ? colors.statusDanger : colors.foregroundMuted,
                fontSize: 13,
              }}
            >
              {note.text}
            </Text>
          ) : null}
        </View>
      </ScrollView>
    </View>
  );
}

function Questions(props: {
  look: Look;
  questions: readonly WorkQuestion[];
  busy: boolean;
  onSubmit: (response: WorkResponse) => Promise<boolean>;
  onDecline: () => Promise<boolean>;
}) {
  const { look, questions } = props;
  const { colors } = look;
  const [drafts, setDrafts] = useState<Draft[]>(() => emptyDrafts(questions));
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  const edit = (index: number, change: (draft: Draft) => Draft) =>
    setDrafts((was) => was.map((draft, at) => (at === index ? change(draft) : draft)));
  const disabled = props.busy || sent;
  const input = {
    padding: 8,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface1,
    color: colors.foreground,
    fontSize: 13,
  } as const;
  return (
    <View style={{ gap: 16 }} testID="work-questions">
      {questions.map((question, index) => {
        const draft = drafts[index] ?? { options: [], text: "", note: "" };
        return (
          <View key={index} style={{ gap: 8 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
              {question.multiSelect ? `${question.header} · choose any` : question.header}
            </Text>
            <Text style={{ color: colors.foreground, fontSize: 14 }}>{question.question}</Text>
            {question.options.length ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {question.options.map((option, at) => {
                  const chosen = draft.options.includes(at);
                  return (
                    <Pressable
                      key={at}
                      accessibilityRole={question.multiSelect ? "checkbox" : "radio"}
                      accessibilityState={{ checked: chosen, disabled }}
                      accessibilityHint={option.description}
                      disabled={disabled}
                      testID={`work-option-${index}-${at}`}
                      onPress={() => edit(index, (d) => choose(d, at, question.multiSelect))}
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 6,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: chosen ? colors.accent : colors.border,
                        backgroundColor: chosen ? colors.surface2 : "transparent",
                      }}
                    >
                      <Text style={{ color: colors.foreground, fontSize: 13 }}>{option.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
            <TextInput
              value={draft.text}
              editable={!disabled}
              onChangeText={(text) => edit(index, (d) => ({ ...d, text }))}
              placeholder={question.options.length ? "Or in your own words…" : "Your answer…"}
              placeholderTextColor={colors.foregroundMuted}
              testID={`work-text-${index}`}
              style={input}
            />
            <TextInput
              value={draft.note}
              editable={!disabled}
              onChangeText={(text) => edit(index, (d) => ({ ...d, note: text }))}
              placeholder="Note for this answer (optional)"
              placeholderTextColor={colors.foregroundMuted}
              testID={`work-note-${index}`}
              style={{ ...input, fontSize: 12 }}
            />
          </View>
        );
      })}
      <TextInput
        value={note}
        editable={!disabled}
        onChangeText={setNote}
        placeholder="A note for the whole (optional)"
        placeholderTextColor={colors.foregroundMuted}
        multiline
        testID="work-global-note"
        style={{ ...input, minHeight: 48 }}
      />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button
          look={look}
          primary
          label="Send answers"
          disabled={disabled || !complete(drafts)}
          testID="work-submit"
          onPress={() =>
            void props
              .onSubmit(toResponse(questions, drafts, note))
              .then((ok) => ok && setSent(true))
          }
        />
        <Button
          look={look}
          label="Decline"
          disabled={disabled}
          testID="work-decline"
          onPress={() => void props.onDecline().then((ok) => ok && setSent(true))}
        />
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// Chrome
// ---------------------------------------------------------------------------------------------

export function Message(props: { look: Look; text: string; tone?: "error" }) {
  return (
    <Text
      style={{
        color:
          props.tone === "error"
            ? props.look.colors.statusDanger
            : props.look.colors.foregroundMuted,
        fontSize: 13,
      }}
    >
      {props.text}
    </Text>
  );
}

export function Button(props: {
  look: Look;
  label: string;
  primary?: boolean;
  danger?: boolean;
  disabled?: boolean;
  testID?: string;
  onPress: () => void;
}) {
  const { colors } = props.look;
  const filled = props.primary || props.danger;
  const fill = props.danger ? colors.statusDanger : colors.accent;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!props.disabled }}
      disabled={props.disabled}
      testID={props.testID}
      onPress={props.onPress}
      style={({ pressed }) => ({
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: filled ? fill : colors.border,
        backgroundColor: filled ? fill : pressed ? colors.surface2 : colors.surface1,
        opacity: props.disabled ? 0.5 : 1,
      })}
    >
      <Text
        style={{
          color: filled ? colors.accentForeground : colors.foreground,
          fontSize: 13,
          fontWeight: "500",
        }}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

/** The agent's title, or a short id while the client does not know it. */
function useAgentName(agentId: string): string {
  const title = useAgent(agentId, (agent) => agent.title);
  return title || `Agent ${agentId.slice(0, 8)}`;
}
