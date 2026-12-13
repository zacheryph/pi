/**
 * The Tickets section of the Work screen: my Jira tickets under Current sprint, Next sprint and
 * All mine, each row showing its key, summary, status and priority and opening in Jira. The
 * logic is in `tickets-model.ts` (what to show) and `sign-in.ts` (the login); this draws it.
 * **Start agent** (the launch sheet, `start-sheet.tsx`) is in `TicketRow`, under its meta line,
 * with the ticket's linked agents (a tap opens one) and pull requests (a tap opens it on GitHub)
 * from the link index; a pull request opens on its row in Work (the pane has **Open PR**), the
 * same place an agent's PR pill opens. Work opens at a ticket with the screen's `ticket` param:
 * the section switches to a filter that holds it (once the saved filter is known), marks the row
 * and has the screen scroll to it (`reveal.ts`), once for each request.
 */
import { useSettings } from "@getpaseo/plugin/client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View, type LayoutChangeEvent } from "react-native";

import type { JiraState, JiraTicket, SprintScope } from "../shared/jira.ts";
import type { LinkAgent, LinkPr } from "../shared/links.ts";
import { DEFAULT_FILTER, ticketView } from "../shared/ticket-view.ts";
import type { LinkStore } from "./links.ts";
import { agentStatusLabel, entryFor, decideSwitch, prLabel, prStateLabel } from "./links-model.ts";
import { Button, Message, type Look } from "./pane.tsx";
import { createReveal, type Focus } from "./reveal.ts";
import type { SignIn } from "./sign-in.ts";
import type { StartSheet } from "./start.ts";
import { StartSheetModal } from "./start-sheet.tsx";
import type { TicketSource } from "./tickets.ts";
import {
  asFilter,
  TICKET_FILTERS,
  ticketDetail,
  ticketsView,
  UPKEEP_HINT,
  type TicketsProblem,
} from "./tickets-model.ts";

/** What the section asks the plugin to do. */
export interface TicketActions {
  source: TicketSource;
  signIn: SignIn;
  /** `work.jira.refresh`: read Jira now. */
  refresh(): Promise<JiraState>;
  openUrl(url: string): void;
  /** The launch sheet behind **Start agent**. */
  start: StartSheet;
  /** Which agents and pull requests belong to a ticket. */
  links: LinkStore;
  /**
   * What the screen can navigate with: it sets these while it is open (a screen's navigation is
   * its own prop). A sign-in terminal is shown by opening its workspace, and an agent started
   * from a ticket is shown by opening it.
   */
  navigation: {
    openWorkspace?: ((workspaceId: string) => void) | undefined;
    openAgent?: ((agentId: string) => void) | undefined;
  };
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function TicketsSection(props: {
  look: Look;
  now: number;
  actions: TicketActions;
  /** The ticket Work was opened at, if any; each request has its own id. */
  focus?: Focus | null;
  /** Called once per request with the row's offset in the screen's scroll content. */
  onReveal?: (y: number) => void;
  /** A pull request on a ticket was tapped: show its row in Work. */
  onOpenPr: (pr: LinkPr) => void;
}) {
  const { look, actions } = props;
  const focusRequest = props.focus ?? null;
  const focus = focusRequest?.key ?? null;
  const { colors } = look;
  // The section is why the server reads Jira: hold the subscription while it is on screen. A
  // login in progress is not stopped when the screen goes: signing in happens in the terminal's
  // workspace, and the tickets are read when that terminal ends, wherever the user is.
  useEffect(() => actions.source.acquire(), [actions]);
  const snapshot = useSyncExternalStore(actions.source.listen, actions.source.get);
  const signIn = useSyncExternalStore(actions.signIn.listen, actions.signIn.get);
  const links = useSyncExternalStore(actions.links.listen, actions.links.get).lookups;

  // The filter is this client's own: chosen here at once, saved as a device setting for next time.
  const settings = useSettings(ticketView);
  const saved = settings.status === "ready" ? asFilter(settings.values.filter) : undefined;
  const [chosen, setChosen] = useState<SprintScope | undefined>();
  const filter = chosen ?? saved ?? DEFAULT_FILTER;
  const choose = (next: SprintScope) => {
    setChosen(next);
    if (settings.status === "ready" && next !== saved)
      void settings.save({ filter: next }, settings.revision);
  };

  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const refresh = async () => {
    setRefreshing(true);
    setRefreshError(null);
    try {
      await actions.refresh();
    } catch (error) {
      if (mounted.current) setRefreshError(errorText(error));
    } finally {
      if (mounted.current) setRefreshing(false);
    }
  };

  // Work opened at a ticket: show the filter that holds it, once for each request, when the
  // tickets are in and the saved filter is known (the default stands in for it until then, and
  // would judge the ticket against the wrong list).
  const entries = snapshot.jira?.tickets;
  const filterKnown = settings.status !== "loading";
  const switched = useRef<string | null>(null);
  const onReveal = useRef(props.onReveal);
  onReveal.current = props.onReveal;
  const reveal = useRef(createReveal((y) => onReveal.current?.(y))).current;
  useEffect(() => {
    if (!focusRequest) {
      switched.current = null;
      return;
    }
    if (switched.current === focusRequest.id) return;
    const decision = decideSwitch(entries, focusRequest.key, filter, filterKnown);
    if (decision === "wait" || decision === "none") return;
    switched.current = focusRequest.id;
    if (decision.to) {
      setChosen(decision.to);
      // The rows are about to change: scroll to where the ticket lands.
      reveal.moved();
    }
  }, [focusRequest?.id, entries, filter, filterKnown]);
  // Scroll when a request arrives, as well as when a row is laid out: a tap on a ticket that is
  // already on screen lays nothing out again.
  useEffect(() => {
    reveal.focus(focusRequest);
  }, [focusRequest?.id]);

  const view = ticketsView(snapshot.jira, snapshot.status, filter, props.now);
  if (!view.visible) return null;
  const onlyLinked =
    focus !== null &&
    entries !== undefined &&
    snapshot.jira?.status.state !== "loading" &&
    !entryFor(entries, focus);
  return (
    <View
      testID="work-tickets"
      onLayout={(event: LayoutChangeEvent) => reveal.section(event.nativeEvent.layout.y)}
    >
      <View
        style={{
          paddingHorizontal: look.inset,
          paddingBottom: 4,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "700" }}>Tickets</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Refresh tickets"
          disabled={refreshing}
          testID="work-tickets-refresh"
          onPress={() => void refresh()}
        >
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {refreshing ? "Refreshing…" : "Refresh"}
          </Text>
        </Pressable>
      </View>
      <View
        style={{
          paddingHorizontal: look.inset,
          paddingBottom: 6,
          flexDirection: "row",
          flexWrap: "wrap",
          gap: 6,
        }}
        accessibilityRole="tablist"
      >
        {TICKET_FILTERS.map((each) => {
          const active = each.id === filter;
          return (
            <Pressable
              key={each.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              testID={`work-tickets-filter-${each.id}`}
              onPress={() => choose(each.id)}
              style={({ pressed }) => ({
                paddingHorizontal: 10,
                paddingVertical: 4,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: active ? colors.accent : colors.border,
                backgroundColor: active || pressed ? colors.surface2 : "transparent",
              })}
            >
              <Text
                style={{
                  color: active ? colors.foreground : colors.foregroundMuted,
                  fontSize: 12,
                  fontWeight: active ? "600" : "400",
                }}
              >
                {each.label}
                {view.counted ? ` ${view.counts[each.id]}` : ""}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <View style={{ paddingHorizontal: look.inset, gap: 8, paddingBottom: 4 }}>
        {view.loading ? <Message look={look} text="Loading tickets…" /> : null}
        {view.problem ? (
          <Problem
            look={look}
            problem={view.problem}
            signIn={signIn}
            actions={actions}
            onRetry={() => void refresh()}
            retrying={refreshing}
          />
        ) : null}
        {refreshError ? <Message look={look} tone="error" text={refreshError} /> : null}
        {view.empty ? <Message look={look} text={view.empty} /> : null}
        {view.note ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{view.note}</Text>
        ) : null}
      </View>
      {onlyLinked ? (
        <LinkedOnly
          look={look}
          ticketKey={focus}
          agents={links.agentsOf(focus)}
          prs={links.prsOf(focus)}
          actions={actions}
          onOpenPr={props.onOpenPr}
          onLayout={(y) => reveal.row(focus, y)}
        />
      ) : null}
      {view.tickets.map((ticket) => (
        <TicketRow
          key={ticket.key}
          look={look}
          ticket={ticket}
          filter={filter}
          focused={focus !== null && ticket.key.toUpperCase() === focus}
          agents={links.agentsOf(ticket.key)}
          prs={links.prsOf(ticket.key)}
          onPress={() => actions.openUrl(ticket.url)}
          onStart={() => actions.start.open(ticket)}
          onOpenAgent={(agentId) => actions.navigation.openAgent?.(agentId)}
          onOpenPr={props.onOpenPr}
          onLayout={(y) => reveal.row(ticket.key.toUpperCase(), y)}
        />
      ))}
      <StartSheetModal look={look} sheet={actions.start} />
    </View>
  );
}

function Problem(props: {
  look: Look;
  problem: TicketsProblem;
  signIn: ReturnType<SignIn["get"]>;
  actions: TicketActions;
  onRetry: () => void;
  retrying: boolean;
}) {
  const { look, problem, actions } = props;
  if (problem.kind === "error")
    return (
      <View style={{ gap: 8, alignItems: "flex-start" }}>
        <Message look={look} tone="error" text={problem.text} />
        <Button
          look={look}
          label={props.retrying ? "Retrying…" : "Retry"}
          disabled={props.retrying}
          testID="work-tickets-retry"
          onPress={props.onRetry}
        />
      </View>
    );
  if (problem.kind !== "signed-out") return <Message look={look} text={problem.text} />;
  const { signIn } = problem;
  const phase = props.signIn;
  return (
    <View style={{ gap: 8, alignItems: "flex-start" }} testID="work-tickets-signed-out">
      <Message look={look} text={problem.text} />
      {signIn ? (
        <Button
          look={look}
          primary
          label={signIn.label}
          disabled={phase.phase === "opening" || phase.phase === "waiting"}
          testID="work-tickets-sign-in"
          onPress={() => void actions.signIn.start(signIn.command)}
        />
      ) : null}
      {phase.phase === "opening" ? <Message look={look} text="Opening a terminal…" /> : null}
      {phase.phase === "waiting" ? (
        <Message
          look={look}
          text={
            phase.hiddenIn
              ? `The sign-in terminal is running in ${phase.hiddenIn}, but its tab could not be opened: find it there and finish signing in. Your tickets appear here when you are done.`
              : "Finish signing in in the terminal. Your tickets appear here when you are done."
          }
        />
      ) : null}
      {phase.phase === "unfinished" ? (
        <Message look={look} tone="error" text="Still signed out. Try signing in again." />
      ) : null}
      {phase.phase === "failed" ? <Message look={look} tone="error" text={phase.message} /> : null}
      <Message look={look} text={UPKEEP_HINT} />
    </View>
  );
}

/** One ticket: its key and status, its summary, then its priority. Opens in Jira. */
function TicketRow(props: {
  look: Look;
  ticket: JiraTicket;
  filter: SprintScope;
  /** Work was opened at this ticket. */
  focused: boolean;
  agents: readonly LinkAgent[];
  prs: readonly LinkPr[];
  onPress: () => void;
  onStart: () => void;
  onOpenAgent: (agentId: string) => void;
  onOpenPr: (pr: LinkPr) => void;
  /** The row's offset in the section: every row reports, the reveal looks up the focused one. */
  onLayout: (y: number) => void;
}) {
  const { look, ticket } = props;
  const { colors } = look;
  const category = ticket.status.category;
  const statusColor =
    category === "done"
      ? colors.statusSuccess
      : category === "indeterminate"
        ? colors.accent
        : colors.foregroundMuted;
  const detail = ticketDetail(ticket, props.filter);
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${ticket.key}: ${ticket.summary}`}
      accessibilityState={{ selected: props.focused }}
      testID={`work-ticket-${ticket.key}`}
      onPress={props.onPress}
      onLayout={(event: LayoutChangeEvent) => props.onLayout(event.nativeEvent.layout.y)}
      style={({ pressed }) => ({
        paddingHorizontal: look.inset,
        paddingVertical: 10,
        gap: 2,
        backgroundColor: props.focused || pressed ? colors.surface2 : "transparent",
        borderLeftWidth: 3,
        borderLeftColor: props.focused ? colors.accent : "transparent",
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text
          numberOfLines={1}
          style={{ flex: 1, color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}
        >
          {ticket.key}
        </Text>
        <View
          style={{
            borderRadius: 999,
            borderWidth: 1,
            borderColor: statusColor,
            paddingHorizontal: 8,
            paddingVertical: 1,
          }}
        >
          <Text numberOfLines={1} style={{ color: statusColor, fontSize: 11, fontWeight: "600" }}>
            {ticket.status.name}
          </Text>
        </View>
      </View>
      <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 14 }}>
        {ticket.summary}
      </Text>
      {detail ? (
        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {detail}
        </Text>
      ) : null}
      <Links
        look={look}
        ticketKey={ticket.key}
        agents={props.agents}
        prs={props.prs}
        onOpenAgent={props.onOpenAgent}
        onOpenPr={props.onOpenPr}
      />
      <View style={{ flexDirection: "row", paddingTop: 6 }}>
        <Button
          look={look}
          label="Start agent"
          testID={`work-ticket-start-${ticket.key}`}
          onPress={props.onStart}
        />
      </View>
    </Pressable>
  );
}

/** A ticket Work was opened at that is not among my tickets: only what is linked to it. */
function LinkedOnly(props: {
  look: Look;
  ticketKey: string;
  agents: readonly LinkAgent[];
  prs: readonly LinkPr[];
  actions: TicketActions;
  onOpenPr: (pr: LinkPr) => void;
  onLayout: (y: number) => void;
}) {
  const { look } = props;
  const { colors } = look;
  return (
    <View
      testID={`work-ticket-${props.ticketKey}`}
      onLayout={(event: LayoutChangeEvent) => props.onLayout(event.nativeEvent.layout.y)}
      style={{
        paddingHorizontal: look.inset,
        paddingVertical: 10,
        gap: 2,
        backgroundColor: colors.surface2,
        borderLeftWidth: 3,
        borderLeftColor: colors.accent,
      }}
    >
      <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
        {props.ticketKey}
      </Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
        Not one of your tickets, or not read yet.
      </Text>
      <Links
        look={look}
        ticketKey={props.ticketKey}
        agents={props.agents}
        prs={props.prs}
        onOpenAgent={(agentId) => props.actions.navigation.openAgent?.(agentId)}
        onOpenPr={props.onOpenPr}
      />
    </View>
  );
}

/** A ticket's agents (with their status) and pull requests: one tap opens each. */
function Links(props: {
  look: Look;
  ticketKey: string;
  agents: readonly LinkAgent[];
  prs: readonly LinkPr[];
  onOpenAgent: (agentId: string) => void;
  onOpenPr: (pr: LinkPr) => void;
}) {
  const { look } = props;
  const { colors } = look;
  if (!props.agents.length && !props.prs.length) return null;
  return (
    <View style={{ gap: 4, paddingTop: 6 }} testID={`work-ticket-links-${props.ticketKey}`}>
      {props.agents.map((agent) => (
        <Pressable
          key={agent.id}
          accessibilityRole="button"
          accessibilityLabel={`Open agent ${agent.title}, ${agentStatusLabel(agent.status)}`}
          testID={`work-ticket-agent-${agent.id}`}
          onPress={() => props.onOpenAgent(agent.id)}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingVertical: 2,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>Agent</Text>
          <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 13 }}>
            {agent.title || agent.id}
          </Text>
          <Text
            style={{
              color: agent.status === "error" ? colors.statusDanger : colors.foregroundMuted,
              fontSize: 11,
            }}
          >
            {agentStatusLabel(agent.status)}
          </Text>
        </Pressable>
      ))}
      {props.prs.map((pr) => (
        <Pressable
          key={pr.workspaceId}
          accessibilityRole="link"
          accessibilityLabel={`Show ${prLabel(pr.number)}, ${prStateLabel(pr.state)}: ${pr.title}`}
          testID={`work-ticket-pr-${pr.workspaceId}`}
          onPress={() => props.onOpenPr(pr)}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
            paddingVertical: 2,
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{prLabel(pr.number)}</Text>
          <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 13 }}>
            {pr.title}
          </Text>
          <Text
            style={{ color: colors.foregroundMuted, fontSize: 11 }}
            testID={`work-ticket-pr-state-${pr.workspaceId}`}
          >
            {prStateLabel(pr.state)}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
