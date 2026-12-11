/**
 * The Attention reading pane and the pieces around it, shared by the Attention screen
 * (`attention-screen.tsx`: every agent's items) and the agent panel (`attention-panel.tsx`: one
 * agent's): one item in full with its actions, the reply box under it, a questionnaire's
 * questions, a detail loaded on request, and an inbox row. `attention-model.ts` decides what each
 * row is and offers; this file only draws it, with Paseo's theme.
 *
 * Replies, dismissals and answers go through the plugin's RPC (`actions.run`, `forms.answer`)
 * by agent id, so an item of a stopped agent reopens it first and then runs.
 */
import { useAgent } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";

import {
  canAnswer,
  canDismiss,
  canLoadDetail,
  canReply,
  categoryIcon,
  categoryLabel,
  choose,
  complete,
  emptyDrafts,
  outcomeText,
  replyArgs,
  rowMeta,
  stateText,
  toAnswer,
  type AttentionRow,
  type Draft,
  type FormAnswer,
  type FormQuestionnaire,
  type Outcome,
} from "./attention-model.js";
import { detailBlocks, lineText, type ActionRef } from "./model.js";
import { Blocks, LineText, Message, type Look } from "./panel.js";

/** What the pane asks the plugin to do: each is an RPC call, by agent id. */
export interface AttentionActions {
  run(input: { agentId: string; action: string; args?: unknown }): Promise<Outcome>;
  answer(
    input:
      | { agentId: string; questionnaireId: string; answer: FormAnswer }
      | { agentId: string; questionnaireId: string; cancel: true },
  ): Promise<Outcome>;
  openUrl(url: string): void;
}

/** The pane's widest content: Paseo's chat column. */
export const PANE_WIDTH = 760;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

// ---------------------------------------------------------------------------------------------
// A row of the list
// ---------------------------------------------------------------------------------------------

export function InboxRow(props: {
  look: Look;
  row: AttentionRow;
  now: number;
  selected: boolean;
  onPress(): void;
}) {
  const { look, row } = props;
  const { colors } = look;
  const agent = useAgentName(row.agentId);
  const preview = [agent, row.reason].filter(Boolean).join(" · ");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: props.selected }}
      testID={`personal-pi-attention-row-${row.key}`}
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
          name={categoryIcon(row.category)}
          size={16}
          color={row.kind === "blocking" ? colors.statusDanger : colors.foregroundMuted}
        />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 14 }}>
            {lineText(row.title)}
          </Text>
          <StatePill look={look} row={row} />
        </View>
        <Text numberOfLines={2} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {preview}
        </Text>
        {row.source === "saved" && !row.running ? (
          <Text numberOfLines={1} style={{ color: colors.statusWarning, fontSize: 11 }}>
            Pi stopped
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

function StatePill({ look, row }: { look: Look; row: AttentionRow }) {
  const { colors } = look;
  const text = stateText(row);
  const color =
    text === "Blocking"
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

export function AttentionPane(props: {
  look: Look;
  row: AttentionRow;
  now: number;
  actions: AttentionActions;
  onOpenAgent: ((agentId: string) => void) | undefined;
  onBack: (() => void) | undefined;
}) {
  const { look, row, actions } = props;
  const { colors } = look;
  const agent = useAgentName(row.agentId);
  const [note, setNote] = useState<{ text: string; error?: boolean } | undefined>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  /** One request at a time; a stopped agent is reopened first, which takes a while. */
  const act = async (start: string, request: () => Promise<Outcome>, done: string) => {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    setNote({ text: row.source === "saved" ? `${start} Reopening the agent first…` : start });
    try {
      const refused = outcomeText(await request());
      setNote(refused ? { text: refused, error: true } : { text: done });
      return !refused;
    } catch (error) {
      setNote({ text: errorText(error), error: true });
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const when = rowMeta(row, props.now);
  const dismiss = row.dismiss;
  return (
    <View style={{ flex: 1 }} testID="personal-pi-attention-pane">
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: look.inset }}>
        <View style={{ width: "100%", maxWidth: PANE_WIDTH, gap: 12 }}>
          {props.onBack ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to the list"
              testID="personal-pi-attention-back"
              onPress={props.onBack}
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
                alignSelf: "flex-start",
              }}
            >
              <Icon name="ChevronLeft" size={16} color={colors.foregroundMuted} />
              <Text style={{ color: colors.foregroundMuted, fontSize: 13 }}>Attention</Text>
            </Pressable>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <Icon name={categoryIcon(row.category)} size={14} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {`${categoryLabel(row.category)} · ${agent}`}
            </Text>
            <StatePill look={look} row={row} />
            {row.source === "saved" ? (
              <Text style={{ color: colors.statusWarning, fontSize: 12 }}>last known</Text>
            ) : null}
          </View>
          <LineText look={look} line={row.title} size={17} />
          {when ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{when}</Text>
          ) : null}
          {row.detail !== undefined ? (
            <Blocks look={look} blocks={detailBlocks(row.detail)} />
          ) : row.reason ? (
            <Text style={{ color: colors.foreground, fontSize: 14 }}>{row.reason}</Text>
          ) : null}
          {canLoadDetail(row) && row.loadDetail ? (
            <LoadedDetail look={look} row={row} action={row.loadDetail} run={actions.run} />
          ) : null}
          {row.questionnaire ? (
            <Questions
              look={look}
              questionnaire={row.questionnaire}
              live={canAnswer(row)}
              busy={busy}
              onSubmit={(answer) =>
                act(
                  "Sending your answers…",
                  () =>
                    actions.answer({ agentId: row.agentId, questionnaireId: row.itemId, answer }),
                  "Answers sent; Pi carries on.",
                )
              }
              onDecline={() =>
                act(
                  "Declining…",
                  () =>
                    actions.answer({
                      agentId: row.agentId,
                      questionnaireId: row.itemId,
                      cancel: true,
                    }),
                  "Declined; Pi carries on without answers.",
                )
              }
            />
          ) : null}
          {row.category === "waiting" ? (
            <Message look={look} text="Pi is waiting on a dialog: answer it in the agent." />
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {row.link ? (
              <Button
                look={look}
                primary
                label={`Open ${row.link.label}`}
                onPress={() => actions.openUrl(row.link!.url)}
              />
            ) : null}
            {props.onOpenAgent ? (
              <Button
                look={look}
                primary={!row.link && row.category === "waiting"}
                label="Open agent"
                testID="personal-pi-attention-open-agent"
                onPress={() => props.onOpenAgent?.(row.agentId)}
              />
            ) : null}
            {canDismiss(row) && dismiss ? (
              <Button
                look={look}
                label="Dismiss"
                disabled={busy}
                testID="personal-pi-attention-dismiss"
                onPress={() =>
                  void act(
                    "Dismissing…",
                    () => actions.run({ agentId: row.agentId, ...withArgs(dismiss) }),
                    "Dismissed.",
                  )
                }
              />
            ) : null}
          </View>
          {note ? (
            <Text
              accessibilityRole="text"
              testID="personal-pi-attention-note"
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
      {canReply(row) && row.reply ? (
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: colors.border,
            paddingHorizontal: look.inset,
            paddingVertical: 12,
          }}
        >
          <ReplyBox
            look={look}
            busy={busy}
            onSend={(text) =>
              act(
                "Sending your reply…",
                () =>
                  actions.run({
                    agentId: row.agentId,
                    action: row.reply!.action,
                    args: replyArgs(row.reply!, text),
                  }),
                "Reply sent.",
              )
            }
          />
        </View>
      ) : null}
    </View>
  );
}

const withArgs = (ref: ActionRef) => ({
  action: ref.action,
  ...(ref.args === undefined ? {} : { args: ref.args }),
});

function ReplyBox(props: { look: Look; busy: boolean; onSend(text: string): Promise<boolean> }) {
  const { colors } = props.look;
  const [text, setText] = useState("");
  const send = async () => {
    if (!text.trim()) return;
    if (await props.onSend(text)) setText("");
  };
  return (
    <View style={{ width: "100%", maxWidth: PANE_WIDTH, gap: 8 }}>
      <TextInput
        value={text}
        onChangeText={setText}
        placeholder="Reply to Pi…"
        placeholderTextColor={colors.foregroundMuted}
        multiline
        testID="personal-pi-attention-reply"
        style={{
          minHeight: 64,
          padding: 10,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface1,
          color: colors.foreground,
          fontSize: 14,
        }}
      />
      <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <Button
          look={props.look}
          primary
          label="Send reply"
          disabled={props.busy || !text.trim()}
          testID="personal-pi-attention-send"
          onPress={() => void send()}
        />
      </View>
    </View>
  );
}

function Questions(props: {
  look: Look;
  questionnaire: FormQuestionnaire;
  live: boolean;
  busy: boolean;
  onSubmit(answer: FormAnswer): Promise<boolean>;
  onDecline(): Promise<boolean>;
}) {
  const { look, questionnaire } = props;
  const { colors } = look;
  const [drafts, setDrafts] = useState<Draft[]>(() => emptyDrafts(questionnaire));
  const [sent, setSent] = useState(false);
  const edit = (index: number, change: (draft: Draft) => Draft) =>
    setDrafts((was) => was.map((draft, at) => (at === index ? change(draft) : draft)));
  const disabled = !props.live || props.busy || sent;
  return (
    <View style={{ gap: 16 }} testID="personal-pi-attention-questions">
      {questionnaire.questions.map((question, index) => {
        const draft = drafts[index] ?? { options: [], text: "" };
        return (
          <View key={index} style={{ gap: 8 }}>
            {question.header ? (
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                {question.header}
              </Text>
            ) : null}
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
                      disabled={disabled}
                      testID={`personal-pi-attention-option-${index}-${at}`}
                      onPress={() => edit(index, (d) => choose(d, at, !!question.multiSelect))}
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
              testID={`personal-pi-attention-text-${index}`}
              style={{
                padding: 8,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.surface1,
                color: colors.foreground,
                fontSize: 13,
              }}
            />
          </View>
        );
      })}
      {props.live ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            look={look}
            primary
            label="Send answers"
            disabled={disabled || !complete(drafts)}
            testID="personal-pi-attention-submit"
            onPress={() => void props.onSubmit(toAnswer(drafts)).then((ok) => ok && setSent(true))}
          />
          <Button
            look={look}
            label="Decline"
            disabled={disabled}
            onPress={() => void props.onDecline().then((ok) => ok && setSent(true))}
          />
        </View>
      ) : (
        <Message
          look={look}
          text="Pi isn't connected right now; the questions can't be answered until it is."
        />
      )}
    </View>
  );
}

function LoadedDetail(props: {
  look: Look;
  row: AttentionRow;
  action: ActionRef;
  run: AttentionActions["run"];
}) {
  const { look, row, run } = props;
  const request = JSON.stringify([
    row.agentId,
    props.action.action,
    props.action.args ?? null,
    row.rev ?? null,
  ]);
  const [state, setState] = useState<
    { kind: "loading" } | { kind: "blocks"; content: unknown } | { kind: "error"; text: string }
  >({ kind: "loading" });
  useEffect(() => {
    let current = true;
    const [agentId, action, args] = JSON.parse(request) as [string, string, unknown];
    setState({ kind: "loading" });
    run({ agentId, action, ...(args === null ? {} : { args }) }).then(
      (outcome) => {
        if (!current) return;
        setState(
          outcome.ok
            ? { kind: "blocks", content: outcome.result }
            : { kind: "error", text: outcomeText(outcome) ?? "" },
        );
      },
      (error: unknown) => current && setState({ kind: "error", text: errorText(error) }),
    );
    return () => {
      current = false;
    };
  }, [request, run]);
  if (state.kind === "loading") return <Message look={look} text="Loading the details…" />;
  if (state.kind === "error") return <Message look={look} tone="error" text={state.text} />;
  return <Blocks look={look} blocks={detailBlocks(state.content)} />;
}

// ---------------------------------------------------------------------------------------------
// Chrome
// ---------------------------------------------------------------------------------------------

function Button(props: {
  look: Look;
  label: string;
  primary?: boolean;
  disabled?: boolean;
  testID?: string;
  onPress(): void;
}) {
  const { colors } = props.look;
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
        borderColor: props.primary ? colors.accent : colors.border,
        backgroundColor: props.primary
          ? colors.accent
          : pressed
            ? colors.surface2
            : colors.surface1,
        opacity: props.disabled ? 0.5 : 1,
      })}
    >
      <Text
        style={{
          color: props.primary ? colors.accentForeground : colors.foreground,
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
