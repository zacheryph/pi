/**
 * The Work screen: what needs you across every agent and provider, as a list beside a reading
 * pane (a two-line preview per row; the selected row in full with what can be done about it).
 * On a phone the list comes first and the pane takes its place, with Back. `model.ts` decides
 * the order and how a row reads; `pane.tsx` draws the rows and the pane.
 */
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Text, View, type ScrollView as NativeScrollView } from "react-native";

import type { LinkLookups } from "../shared/links.ts";
import type { WorkRow } from "../shared/rows.ts";
import { requestedTicket } from "./links-model.ts";
import { foldedInto, nextSelection, prSections, summaryText } from "./model.ts";
import { InboxRow, Message, WorkPane, type Look, type WorkActions } from "./pane.tsx";
import type { WorkStore } from "./store.ts";
import { TicketsSection, type TicketActions } from "./tickets-section.tsx";

/** The screen's id: `openScreen({ screenId: "work", params: { item } })`. */
export const WORK_SCREEN = "work";

/** The list's width beside the pane. */
const LIST_WIDTH = 360;

export function createWorkScreen(store: WorkStore, actions: WorkActions, tickets: TicketActions) {
  return function WorkScreen(props: PluginScreenProps) {
    const snapshot = useSyncExternalStore(store.listen, store.get);
    const linked = useSyncExternalStore(tickets.links.listen, tickets.links.get).lookups;
    const compact = props.layout.compact;
    const look: Look = { colors: props.theme.colors, inset: compact ? 16 : 24 };
    const rows = snapshot.list.rows;
    const [selected, setSelected] = useState<string | null>(props.params.item ?? null);
    const requested = useRef<string | null>(props.params.item ?? null);
    // A review request folded into a pull request's row opens on that row.
    const asked = requested.current
      ? (foldedInto(snapshot.rows, requested.current) ?? requested.current)
      : null;
    useEffect(() => {
      if (props.params.item) {
        requested.current = props.params.item;
        setSelected(props.params.item);
      }
    }, [props.params.item]);
    const before = useRef<readonly WorkRow[]>(rows);
    const current = nextSelection(before.current, rows, selected, !compact, asked);
    useEffect(() => {
      before.current = rows;
      if (rows.some((row) => row.key === asked)) requested.current = null;
      if (current !== selected) setSelected(current);
    }, [rows, current, selected, asked]);
    const select = (key: string | null) => {
      requested.current = null;
      setSelected(key);
    };
    const row = rows.find((each) => each.key === current);

    // The ticket the screen was opened at, or chosen from a pull request: the Tickets section
    // marks it and the list scrolls to it.
    const [ticket, setTicket] = useState<string | null>(() => requestedTicket(props.params));
    const wanted = requestedTicket(props.params);
    useEffect(() => {
      if (wanted) setTicket(wanted);
    }, [wanted]);
    const scroll = useRef<NativeScrollView | null>(null);
    const reveal = (y: number) =>
      scroll.current?.scrollTo({ y: Math.max(0, y - 8), animated: true });
    const openTicket = (key: string) => {
      setTicket(key.toUpperCase());
      // On a phone the list and the pane take turns: the ticket is in the list.
      if (compact) select(null);
    };
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
      const timer = setInterval(() => setNow(Date.now()), 30_000);
      return () => clearInterval(timer);
    }, []);
    const navigation = props.navigation;
    const openAgent = navigation
      ? (agentId: string) => navigation.openAgent({ agentId })
      : undefined;
    const openWorkspace = navigation
      ? (workspaceId: string) => navigation.openWorkspace({ workspaceId })
      : undefined;

    // The sign-in terminal shows its workspace through the screen mounted last. Keyed on the
    // navigation object, not the closure made each render, and cleared only if still ours, so
    // closing an older Work screen leaves the newer one's in place.
    useEffect(() => {
      if (!navigation) return;
      const open = (workspaceId: string) => navigation.openWorkspace({ workspaceId });
      const openAgentById = (agentId: string) => navigation.openAgent({ agentId });
      tickets.navigation.openWorkspace = open;
      tickets.navigation.openAgent = openAgentById;
      return () => {
        if (tickets.navigation.openWorkspace === open) tickets.navigation.openWorkspace = undefined;
        if (tickets.navigation.openAgent === openAgentById)
          tickets.navigation.openAgent = undefined;
      };
    }, [navigation]);

    const list = (
      <Inbox
        look={look}
        needs={snapshot.list.needs}
        prs={snapshot.list.prs}
        selected={compact ? null : (current ?? null)}
        status={snapshot.status}
        error={snapshot.error}
        onSelect={select}
        tickets={tickets}
        linked={linked}
        ticket={ticket}
        scroll={scroll}
        onReveal={reveal}
        now={now}
      />
    );
    const pane = row ? (
      <WorkPane
        key={row.key}
        look={look}
        row={row}
        now={now}
        actions={actions}
        onOpenAgent={openAgent}
        onOpenWorkspace={openWorkspace}
        ticketKeys={row.pr ? linked.keysOfPr(row.workspaceId) : []}
        onOpenTicket={openTicket}
        onBack={compact ? () => select(null) : undefined}
      />
    ) : null;

    // Keep the pane in the same place in the React tree when the layout changes, so a
    // question's draft answers survive a resize or rotation.
    return (
      <View
        style={{ flex: 1, flexDirection: "row", backgroundColor: look.colors.surface0 }}
        testID="work-screen"
      >
        <View
          style={{
            display: compact && pane ? "none" : "flex",
            flex: compact ? 1 : undefined,
            width: compact ? undefined : LIST_WIDTH,
            borderRightWidth: compact ? 0 : 1,
            borderRightColor: look.colors.border,
          }}
        >
          {list}
        </View>
        <View style={{ display: compact && !pane ? "none" : "flex", flex: 1, minWidth: 0 }}>
          {pane ?? (
            <View style={{ padding: look.inset }}>
              <Message look={look} text={rows.length ? "Choose an item." : ""} />
            </View>
          )}
        </View>
      </View>
    );
  };
}

function Inbox(props: {
  look: Look;
  needs: readonly WorkRow[];
  prs: readonly WorkRow[];
  selected: string | null;
  status: string;
  error: Error | undefined;
  onSelect: (key: string) => void;
  tickets: TicketActions;
  /** The ticket to mark and scroll to. */
  ticket: string | null;
  linked: LinkLookups;
  scroll: { current: NativeScrollView | null };
  onReveal: (y: number) => void;
  now: number;
}) {
  const { look, needs, prs } = props;
  const rows = [...needs, ...prs];
  const { colors } = look;
  let empty: string | null = null;
  if (!needs.length)
    empty =
      props.status === "connecting"
        ? "Loading…"
        : props.status === "stale"
          ? "Can't reach Work's server right now."
          : "Nothing needs you.";
  return (
    <ScrollView
      ref={props.scroll}
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingVertical: look.inset, gap: 12 }}
      testID="work-list"
    >
      <View style={{ paddingHorizontal: look.inset, gap: 4 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
          {summaryText(rows) ?? "Every agent, every provider"}
        </Text>
        {props.status === "stale" ? (
          <Message
            look={look}
            text={`Lost the connection to Work's server${props.error ? ` (${props.error.message})` : ""}; reconnecting…`}
          />
        ) : null}
      </View>
      {empty !== null ? (
        <View style={{ paddingHorizontal: look.inset }}>
          <Message look={look} text={empty} />
        </View>
      ) : (
        <View>
          {needs.map((row) => (
            <InboxRow
              key={row.key}
              look={look}
              row={row}
              selected={row.key === props.selected}
              onPress={() => props.onSelect(row.key)}
            />
          ))}
        </View>
      )}
      {prs.length ? (
        <View testID="work-prs">
          <View style={{ paddingHorizontal: look.inset, paddingBottom: 4 }}>
            <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "700" }}>
              Pull requests
            </Text>
          </View>
          {prSections(prs).map((section) => (
            <View key={section.group} testID={`work-prs-${section.group}`}>
              <View
                style={{
                  paddingHorizontal: look.inset,
                  paddingTop: 8,
                  paddingBottom: 2,
                  flexDirection: "row",
                  gap: 6,
                }}
              >
                <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
                  {section.heading}
                </Text>
                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                  {section.rows.length}
                </Text>
              </View>
              {section.rows.map((row) => (
                <InboxRow
                  key={row.key}
                  look={look}
                  row={row}
                  tickets={props.linked.keysOfPr(row.workspaceId)}
                  selected={row.key === props.selected}
                  onPress={() => props.onSelect(row.key)}
                />
              ))}
            </View>
          ))}
        </View>
      ) : null}
      <TicketsSection
        look={look}
        now={props.now}
        actions={props.tickets}
        focus={props.ticket}
        onReveal={props.onReveal}
      />
    </ScrollView>
  );
}
