/**
 * The Attention screen: every agent that needs something, beside all that the selected one needs.
 * On a phone the list comes first and the agent takes its place, with Back. What an agent is
 * stopped for is on top, then what it asked but goes on without, then what else it owes, and one
 * Send for all of it. `model.ts` decides what there is, `desk.ts` keeps and sends the answers;
 * this file draws it, with Paseo's theme.
 */
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { outgoing, sendLabel } from "./compose.ts";
import type { Desk, Work } from "./desk.ts";
import { Button, Card, GrowingInput, Heading, Mark, TextButton, type Look } from "./look.tsx";
import {
  ago,
  categoryLabel,
  nextSelection,
  summaryOf,
  type Ask,
  type Owed,
  type Request,
  type Session,
} from "./model.ts";
import { QuestionCard } from "./question.tsx";
import type { AttentionSnapshot, AttentionStore } from "./store.ts";

/** The screen's id: `openScreen({ screenId: "attention", params: { agent } })`. */
export const ATTENTION_SCREEN = "attention";

/** The list's width beside the pane. */
const LIST_WIDTH = 300;
/** The pane's widest content: Paseo's chat column. */
const PANE_WIDTH = 760;

export function createAttentionScreen(
  store: AttentionStore,
  desk: Desk,
  actions: { openUrl: (url: string) => void },
) {
  return function AttentionScreen(props: PluginScreenProps) {
    const snapshot = useSyncExternalStore(store.listen, store.get);
    const compact = props.layout.compact;
    const look: Look = { colors: props.theme.colors, inset: compact ? 14 : 24, compact };
    const { sessions } = snapshot.list;
    const asked = props.params.agent ?? null;
    const [selected, setSelected] = useState<string | null>(asked);
    const requested = useRef<string | null>(asked);
    // A pill pressed while the screen is open names another agent.
    useEffect(() => {
      if (asked) {
        requested.current = asked;
        setSelected(asked);
      }
    }, [asked]);
    const before = useRef<readonly Session[]>(sessions);
    const current = nextSelection(before.current, sessions, selected, !compact, requested.current);
    useEffect(() => {
      before.current = sessions;
      // Found, or every agent is read and it is not there: stop waiting for it.
      if (snapshot.status === "ready" || sessions.some(({ key }) => key === requested.current))
        requested.current = null;
      if (current !== selected) setSelected(current);
    }, [sessions, current, selected, snapshot.status]);
    const select = (key: string | null) => {
      requested.current = null;
      setSelected(key);
    };
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
      const timer = setInterval(() => setNow(Date.now()), 30_000);
      return () => clearInterval(timer);
    }, []);
    const session = sessions.find(({ key }) => key === current);
    const { navigation } = props;

    return (
      <View
        style={{ flex: 1, flexDirection: "row", backgroundColor: look.colors.surface0 }}
        testID="attention"
      >
        <View
          style={{
            display: compact && session ? "none" : "flex",
            flex: compact ? 1 : undefined,
            width: compact ? undefined : LIST_WIDTH,
            borderRightWidth: compact ? 0 : 1,
            borderRightColor: look.colors.border,
          }}
        >
          <Sessions
            look={look}
            snapshot={snapshot}
            selected={compact ? null : current}
            onSelect={select}
          />
        </View>
        <View style={{ display: compact && !session ? "none" : "flex", flex: 1, minWidth: 0 }}>
          {session ? (
            <Pane
              key={session.key}
              look={look}
              session={session}
              desk={desk}
              now={now}
              openUrl={actions.openUrl}
              onOpenAgent={
                navigation ? () => navigation.openAgent({ agentId: session.key }) : undefined
              }
              onBack={compact ? () => select(null) : undefined}
            />
          ) : null}
        </View>
      </View>
    );
  };
}

function Sessions(props: {
  look: Look;
  snapshot: AttentionSnapshot;
  selected: string | null;
  onSelect: (key: string) => void;
}) {
  const { look, snapshot } = props;
  const { sessions } = snapshot.list;
  const blocked = sessions.filter(({ requests }) => requests.length).length;
  const muted = { color: look.colors.foregroundMuted, fontSize: 12 };
  const summary = sessions.length
    ? [
        `${sessions.length} agent${sessions.length === 1 ? "" : "s"}`,
        ...(blocked ? [`${blocked} stopped for you`] : []),
      ].join(" · ")
    : snapshot.status === "ready"
      ? "Nothing needs you."
      : snapshot.status === "loading"
        ? "Loading…"
        : "";
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingVertical: 14, gap: 10 }}
      testID="attention-list"
    >
      <View style={{ paddingHorizontal: 16, gap: 4 }}>
        {summary ? <Text style={muted}>{summary}</Text> : null}
        {snapshot.status === "error" ? (
          <Text style={{ ...muted, color: look.colors.statusDanger }}>
            {`Can't read the agents: ${snapshot.error}. Trying again…`}
          </Text>
        ) : null}
      </View>
      <View>
        {sessions.map((session) => (
          <SessionRow
            key={session.key}
            look={look}
            session={session}
            selected={session.key === props.selected}
            onPress={() => props.onSelect(session.key)}
          />
        ))}
      </View>
    </ScrollView>
  );
}

function SessionRow(props: {
  look: Look;
  session: Session;
  selected: boolean;
  onPress: () => void;
}) {
  const { session, selected } = props;
  const { colors } = props.look;
  const blocked = session.requests.length > 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      testID={`attention-session-${session.key}`}
      onPress={props.onPress}
      style={({ pressed }) => ({
        gap: 2,
        paddingLeft: 13,
        paddingRight: 16,
        paddingVertical: 10,
        backgroundColor: selected || pressed ? colors.surface2 : "transparent",
        borderLeftWidth: 3,
        borderLeftColor: selected ? colors.accent : "transparent",
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text
          numberOfLines={1}
          style={{
            flex: 1,
            color: colors.foreground,
            fontSize: 14,
            fontWeight: selected ? "600" : "400",
          }}
        >
          {session.agent}
        </Text>
        <View
          style={{
            minWidth: 20,
            paddingHorizontal: 6,
            borderRadius: 999,
            alignItems: "center",
            backgroundColor: blocked ? colors.statusDanger : colors.surface2,
          }}
        >
          <Text
            style={{
              color: blocked ? colors.accentForeground : colors.foreground,
              fontSize: 11,
              fontWeight: "600",
            }}
          >
            {session.count}
          </Text>
        </View>
      </View>
      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
        {summaryOf(session)}
      </Text>
    </Pressable>
  );
}

function Pane(props: {
  look: Look;
  session: Session;
  desk: Desk;
  now: number;
  openUrl: (url: string) => void;
  onOpenAgent: (() => void) | undefined;
  onBack: (() => void) | undefined;
}) {
  const { look, session, desk, now } = props;
  const { colors } = look;
  const work = useSyncExternalStore(desk.listen, () => desk.get(session.key));
  const column = { width: "100%", maxWidth: PANE_WIDTH } as const;
  return (
    <View style={{ flex: 1 }}>
      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingHorizontal: look.inset, paddingVertical: 16 }}
        keyboardShouldPersistTaps="handled"
        testID="attention-pane"
      >
        <View style={{ ...column, gap: 10 }}>
          {props.onBack ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back to the list"
              testID="attention-back"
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
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text
                numberOfLines={2}
                style={{ color: colors.foreground, fontSize: 16, fontWeight: "600" }}
              >
                {session.agent}
              </Text>
              {session.stopped || session.more ? (
                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                  {[
                    ...(session.stopped ? ["Not running: a message starts it again"] : []),
                    ...(session.more ? [`${session.more} more in the agent`] : []),
                  ].join(" · ")}
                </Text>
              ) : null}
            </View>
            {props.onOpenAgent ? (
              <Button
                look={look}
                label="Open agent"
                testID="attention-open-agent"
                onPress={props.onOpenAgent}
              />
            ) : null}
          </View>
          {session.requests.length ? (
            <Heading look={look} text="Agent is stopped until you answer" />
          ) : null}
          {session.requests.map((request) => (
            <RequestCards
              key={request.key}
              look={look}
              session={session}
              request={request}
              desk={desk}
              work={work}
              onOpenAgent={props.onOpenAgent}
            />
          ))}
          {session.asks.length ? (
            <Section>
              <Heading
                look={look}
                text={
                  session.requests.length || session.stopped || look.compact
                    ? "Answer when you can"
                    : "Answer when you can · the agent carries on"
                }
              />
            </Section>
          ) : null}
          {session.asks.map((ask) => (
            <QuestionCard
              key={ask.key}
              look={look}
              question={ask.question}
              work={work}
              meta={ask.since === undefined ? undefined : ago(ask.since, now)}
              onPick={(index) => desk.pick(session, ask.question, index)}
              onType={(text) => desk.type(session, ask.question, text)}
              onChange={() => desk.change(session, ask.question)}
            >
              <More look={look} item={ask} openUrl={props.openUrl} />
            </QuestionCard>
          ))}
          {session.owed.length ? (
            <Section>
              <Heading
                look={look}
                text={session.owed.every(isReview) ? "To review" : "Also waiting on you"}
              />
            </Section>
          ) : null}
          {session.owed.map((item) => (
            <OwedRow
              key={item.key}
              look={look}
              item={item}
              now={now}
              ticked={work.ticked.has(item.key)}
              replied={work.sent.has(item.key)}
              openUrl={props.openUrl}
              onTick={() => desk.tick(session, item.key)}
            />
          ))}
        </View>
      </ScrollView>
      <Composer look={look} session={session} desk={desk} work={work} column={column} />
    </View>
  );
}

const isReview = ({ category }: Owed) => category === "review";

/** Room above a heading that follows cards. */
const Section = ({ children }: { children: ReactNode }) => (
  <View style={{ paddingTop: 8 }}>{children}</View>
);

/** What an agent is stopped for: its questions, or a way to the agent for anything else. */
function RequestCards(props: {
  look: Look;
  session: Session;
  request: Request;
  desk: Desk;
  work: Work;
  onOpenAgent: (() => void) | undefined;
}) {
  const { look, session, request, desk, work } = props;
  const { colors } = look;
  if (!request.questions.length)
    return (
      <Card look={look} danger testID={`attention-request-${request.key}`}>
        <Text style={{ color: colors.statusDanger, fontSize: 12, fontWeight: "600" }}>
          {categoryLabel(request.kind)}
        </Text>
        <Text selectable style={{ color: colors.foreground, fontSize: 14, fontWeight: "500" }}>
          {request.title}
        </Text>
        {request.detail ? (
          <Text
            selectable
            numberOfLines={12}
            style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}
          >
            {request.detail}
          </Text>
        ) : null}
        {props.onOpenAgent ? (
          <View style={{ flexDirection: "row" }}>
            <Button
              look={look}
              primary
              label="Answer in the agent"
              testID="attention-answer-in-agent"
              onPress={props.onOpenAgent}
            />
          </View>
        ) : null}
      </Card>
    );
  const sent = request.questions.every(({ key }) => work.sent.has(key));
  return (
    <View style={{ gap: 8 }}>
      {request.questions.map((question, index) => (
        <QuestionCard
          key={question.key}
          look={look}
          danger
          question={question}
          work={work}
          meta={
            request.questions.length > 1 ? `${index + 1} of ${request.questions.length}` : undefined
          }
          onPick={(at) => desk.pick(session, question, at)}
          onType={(text) => desk.type(session, question, text)}
          onChange={() => desk.change(session, question)}
        />
      ))}
      {sent ? null : (
        <View style={{ alignItems: "flex-end", paddingHorizontal: 14 }}>
          <TextButton
            look={look}
            label={request.questions.length > 1 ? "Decline these questions" : "Decline to answer"}
            disabled={work.sending}
            testID="attention-decline"
            onPress={() => void desk.decline(session, request)}
          />
        </View>
      )}
    </View>
  );
}

/** Where to read more: the item's page, or the agent when the list had no room for all of it. */
function More(props: { look: Look; item: Ask | Owed; openUrl: (url: string) => void }) {
  const { link, shortened } = props.item;
  const { colors } = props.look;
  if (!link && !shortened) return null;
  return (
    <View style={{ gap: 4, alignItems: "flex-start" }}>
      {shortened ? (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          Open the agent to see the full explanation.
        </Text>
      ) : null}
      {link ? (
        <Pressable
          accessibilityRole="link"
          testID="attention-open-link"
          onPress={() => props.openUrl(link.url)}
          hitSlop={6}
          style={{ flexDirection: "row", alignItems: "center", gap: 4 }}
        >
          <Text style={{ color: colors.accent, fontSize: 13, fontWeight: "500" }}>
            {`Open ${link.label}`}
          </Text>
          <Icon name="ExternalLink" size={12} color={colors.accent} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** Something to tick and tell the agent about: a review, or an item that asks nothing. */
function OwedRow(props: {
  look: Look;
  item: Owed;
  now: number;
  ticked: boolean;
  /** A message about it has gone out. */
  replied: boolean;
  openUrl: (url: string) => void;
  onTick: () => void;
}) {
  const { look, item, ticked } = props;
  const { colors } = look;
  const body = item.detail ?? item.reason;
  const meta = [
    ...(isReview(item) ? [] : [categoryLabel(item.category)]),
    ...(item.stale ? ["Changed since"] : []),
    ...(item.since === undefined ? [] : [ago(item.since, props.now)]),
    ...(props.replied ? ["Replied"] : []),
  ].join(" · ");
  return (
    <Card look={look} testID={`attention-owed-${item.key}`}>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: ticked }}
        accessibilityLabel={`Reply about ${item.title}`}
        testID={`attention-tick-${item.key}`}
        onPress={props.onTick}
        style={{ flexDirection: "row", gap: 10 }}
      >
        <Mark look={look} on={ticked} box />
        <Text style={{ flex: 1, color: colors.foreground, fontSize: 14, lineHeight: 20 }}>
          {item.title}
        </Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 20 }}>{meta}</Text>
      </Pressable>
      {body || item.link || item.shortened ? (
        <View style={{ paddingLeft: 26, gap: 6 }}>
          {body ? (
            <Text
              selectable
              style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}
            >
              {body}
            </Text>
          ) : null}
          <More look={look} item={item} openUrl={props.openUrl} />
        </View>
      ) : null}
    </Card>
  );
}

/** One box and one button for the whole session. */
function Composer(props: {
  look: Look;
  session: Session;
  desk: Desk;
  work: Work;
  column: { width: "100%"; maxWidth: number };
}) {
  const { look, session, desk, work } = props;
  const { colors } = look;
  const out = outgoing(session, work);
  const ticked = session.owed.filter(({ key }) => work.ticked.has(key));
  const ready = out.locked === undefined && (out.responses.length > 0 || out.message !== "");
  return (
    <View
      style={{
        paddingHorizontal: look.inset,
        paddingVertical: 12,
        borderTopWidth: 1,
        borderTopColor: colors.border,
        backgroundColor: colors.surface0,
      }}
      testID="attention-composer"
    >
      <View style={{ ...props.column, gap: 8 }}>
        {work.error ? (
          <Text style={{ color: colors.statusDanger, fontSize: 12 }} testID="attention-error">
            {`Not sent: ${work.error}`}
          </Text>
        ) : null}
        {ticked.length ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {ticked.map((item) => (
              <Pressable
                key={item.key}
                accessibilityRole="button"
                accessibilityLabel={`Leave out ${item.title}`}
                onPress={() => desk.tick(session, item.key)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  maxWidth: 240,
                  paddingHorizontal: 8,
                  paddingVertical: 3,
                  borderRadius: 4,
                  backgroundColor: colors.surface2,
                }}
              >
                <Text
                  numberOfLines={1}
                  style={{ flexShrink: 1, color: colors.foreground, fontSize: 12 }}
                >
                  {item.title}
                </Text>
                <Icon name="X" size={11} color={colors.foregroundMuted} />
              </Pressable>
            ))}
          </View>
        ) : null}
        <View
          style={{
            flexDirection: "row",
            alignItems: "flex-end",
            gap: 10,
            paddingLeft: 12,
            paddingRight: 7,
            paddingVertical: 7,
            borderRadius: 8,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, paddingVertical: 6 }}>
            <GrowingInput
              bare
              look={look}
              value={work.note}
              disabled={work.sending}
              label={`Message to ${session.agent}`}
              placeholder={
                out.locked ??
                (ticked.length
                  ? `What about ${ticked.length === 1 ? "it" : `these ${ticked.length}`}?`
                  : "Anything else…")
              }
              testID="attention-note"
              onChange={(text) => desk.note(session, text)}
            />
          </View>
          <Button
            look={look}
            primary
            disabled={!ready || work.sending}
            label={work.sending ? "Sending…" : sendLabel(out, work.note)}
            testID="attention-send"
            onPress={() => void desk.send(session)}
          />
        </View>
        {out.locked && work.note.trim() ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{`${out.locked}.`}</Text>
        ) : null}
      </View>
    </View>
  );
}
