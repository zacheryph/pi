# Ideas for Paseo

Capture an idea without losing your current agent's composer, then edit its
prompt and settings before starting an agent. Ideas and acknowledged drafts
follow you across Paseo clients; the app works independently of Pi or Personal Pi.

![Ideas in Paseo, with server-owned ideas ready to review](../../docs/images/paseo/ideas-list.png)

## At a glance

- Open **Ideas** by its seedling icon in the sidebar or choose **New idea** on the Ideas screen.
- Use Command Center's **Ideas: New idea without a workspace** for an unassigned
  idea, or **Ideas: New idea for this workspace** to remember the current placement.
- Capture in a native modal while the active agent's composer stays in place.
- **Save idea** returns to that composer; **Save and review** opens the editable
  launch form. **Close** saves the unfinished capture draft before dismissing it.
- Browse **Not started**, **Started** and **Archived**; archived ideas load ten
  at a time. Archive and restore ideas, and open their linked agents.
- Edit the server-owned launch draft before submitting. Choose a concrete
  workspace and the provider settings that Paseo currently offers.
- Choose **Start agent** from a list row to review its draft; nothing starts
  until **Start agent** in the form is submitted. A linked idea offers
  **Open agent**; an unsettled attempt offers **Recover saved launch**.

![Native capture keeps the current agent's unsent composer text](../../docs/images/paseo/ideas-capture.png)

The supported baseline uses Command Center and on-screen controls. Ideas does
not register a global keyboard shortcut or embed Paseo's new-agent composer.

![Native capture in Paseo's phone layout](../../docs/images/paseo/ideas-phone-capture.png)

## Drafts and server storage

Ideas stores its versioned state in
`$PASEO_HOME/plugin-data/ideas/state.json`, falling back to
`$HOME/.paseo/plugin-data/ideas/state.json`. Capture drafts are keyed by global
or workspace context; every idea has its own editable launch draft. Clients
subscribe to server snapshots and send revision-checked operations. Browser
storage is not the source of ideas, drafts or launch state.

Only acknowledged edits survive the loss of a client or process. Conflicting
writes preserve local edits and offer **Reload server draft** or **Reapply my
edits**. A save failure leaves the text available for retry; closing a capture
flushes its draft and refuses to discard an unresolved failed or conflicting write.
**Retry saving** retries a failed write after reconnection. **Back to ideas**
also flushes launch edits and stays in the form when saving fails.

One repository instance serializes mutations in the plugin process. It validates
schema version 1, creates the data directory with mode 0700 and a temporary
file with mode 0600, flushes the file, atomically replaces the canonical file and flushes
the directory before acknowledgement. An existing invalid or corrupt file
prevents startup and is preserved. An uncertain storage write failure blocks
further mutations until the repository is reopened. Multiple plugin processes
writing the same file are not supported.

## Launch and recovery

![Review the prompt, title, workspace and host provider settings before starting](../../docs/images/paseo/ideas-launch.png)

The native form seeds from the idea's saved launch draft. It fills missing
provider/model choices from ready, enabled host defaults, and shows modes,
thinking choices and discrete options when the provider exposes them. Stale
saved selections require a choice; **Refresh choices** reloads current controls
and **Reset provider options** clears rejected saved options. An unassigned or
deleted workspace requires explicit selection.

The server checks the selected workspace, enabled provider, model and supported
mode/options against Paseo's current capabilities. Submission requires the
acknowledged draft revision. Before creating an agent, it persists one launch
intent with a stable agent identity, idempotency key and frozen request. A retry
uses that same identity and request. An unsupported host is refused.

A pending or uncertain launch keeps its identity reserved and blocks a second
launch and manual archive. Recovery checks that known identity and retries the
saved request only when appropriate; a timeout alone never clears an intent.
Host archive and workspace archive events reconcile linked ideas. Startup and
explicit refresh look up known agents, including deletion cases without a host
delete event. A missing linked agent is recorded rather than replaced.

The same form scrolls on a phone. During starting, status checks or recovery,
the submitted fields stay read-only; a second client cannot start another agent.

![The editable launch form in Paseo's phone layout](../../docs/images/paseo/ideas-phone-launch.png)

Manually archiving an idea leaves its agent alone. Restoring an idea preserves
its linked agent and launch intent, so it does not create another agent or undo
the host's archive. The baseline is verified against Paseo 0.18.2; repeatable
server and host probes live in the
[Paseo screenshot skill](../../.agents/skills/paseo-screenshot/SKILL.md).

Install and development commands are in
[CONTRIBUTING.md](../../CONTRIBUTING.md#paseo-plugins).
