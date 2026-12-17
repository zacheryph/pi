# pi-ask

Lets the agent stop and ask. Up to four questions open in a window under the
transcript, each with choices and room for your own words; a subagent asks the
agent that delegated to it instead of you.

![Two questions waiting in the inline window, the first with three choices](../../docs/images/ask.png)

## At a glance

- **You see** a window in place of the editor with the questions as tabs.
  `↑`/`↓` and `enter` pick a choice (or type a number), **Type something…**
  takes free text, `←`/`→` switch questions, `esc` declines.
- **Elsewhere:** [Personal Pi for Paseo](../../paseo-pi/README.md) can answer the same questions; the first answer wins.
- **The agent calls** `ask` with 1–4 questions and gets your answers back. In a
  subagent the question goes to the parent, the subagent waits
  (`waiting: answer`), and the parent's `subagent_send` answers it.
- **Inside cmux** an open question also raises a notification, cleared when it
  is answered.

```mermaid
flowchart LR
  ask["ask { questions }"] --> route{Which session?}
  route -- "main, terminal" --> window["Inline window<br/>(Paseo can answer too)"]
  route -- "main, RPC host" --> dialogs["Form for Paseo, or the host's dialogs"]
  route -- subagent --> parent["Question for the parent<br/>answered by subagent_send"]
  route -- "print / json" --> hidden["Tool hidden"]
```

## The tool

```json
{
  "questions": [
    {
      "question": "Which database should the service use?",
      "header": "Storage",
      "options": [
        { "label": "Postgres (Recommended)", "description": "Already in production" },
        { "label": "SQLite", "description": "No server to run" }
      ]
    },
    { "question": "Anything else I should know?" }
  ]
}
```

| Field                     | Limit           | Notes                                                  |
| ------------------------- | --------------- | ------------------------------------------------------ |
| `questions`               | 1-4             | Independent questions, answered in one window          |
| `questions[].header`      | 16 characters   | Optional tag shown beside the question                 |
| `questions[].options`     | 0-4             | Optional choices; without them the question takes text |
| `options[].label`         | 60 characters   | Labels must be distinct within a question              |
| `options[].description`   | none            | What the choice means, in a sentence or two            |
| `questions[].multiSelect` | default `false` | Allows several choices                                 |

Every question also takes a free-text answer, so the model never needs an
"Other" option. `ask` is `model-only`: codemode scripts and `job_watch` checks
cannot call it.

## Routes

The route is chosen when the session starts. In an RPC session, whether a form or Pi's
own dialogs ask is decided for each question (see
[Answering from outside the terminal](#answering-from-outside-the-terminal)).

| Session                          | Route  | What happens                                                                                                |
| -------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------- |
| A subagent                       | parent | The subagent waits on a question item and its turn ends; the parent is told once and answers with a message |
| Interactive terminal             | user   | An inline window opens under the transcript and waits for your answer; a live form consumer can answer too  |
| RPC host with a form consumer    | user   | The questionnaire is published as a form for the consumer to answer                                         |
| RPC host (editor integrations)   | user   | One host dialog per question                                                                                |
| No UI and no parent (print/json) | none   | The tool is hidden                                                                                          |

While the inline window is open, the todo and subagent widgets above it shrink
to their heading rule so the question keeps its rows. Scrolling the transcript
minimizes the window to three rows; any key or scrolling back to the end
restores it.

The tool's description and guidelines differ by route, because the two behave
differently: asking you blocks and returns your answer, while a subagent's
question does not block. The subagent's turn ends (the tool returns
`terminate: true`, so Pi stops after the tool batch; call `ask` on its own, since
a batch that mixes it with other tools continues), the subagent is idle and
waiting, and the parent's next message to it is the answer.

A subagent asks through the session's work host ([pi-work](../../packages/pi-work/README.md)):

1. `ask` opens an item of kind `question` (owner `pi-ask`, label `answer`, data
   `{ toolCallId, questions, text }`) in the subagent's own host. An open item keeps
   a session from being released, so the question holds the subagent's session like
   a running job does.
2. It tells the parent once, through the `work:parent` service the delegating
   extension offers under the child's session id before the child's extensions
   load (pi-subagent does for every child). Another delegating extension can offer
   the same service:

   ```ts
   provide(childSessionId, "work:parent", {
     question(text: string) {
       /* tell the delegator, once */
     },
   });
   ```

3. The delegator answers by closing the question item (`cancelOpen` on the child's
   host, for items of kind `question`) and giving the subagent its answer as the next
   prompt. pi-subagent does both in `subagent_send`.

pi-ask adopts its open question items at `session_start`, so a question survives a
reload or restart of the subagent's session: it stays open, the delegator is not
told again, and the host does not report it lost. A parent `/reload` or restart
reopens a waiting subagent without a model run (pi-subagent does it at its own
`session_start`), which is what gives pi-ask this chance to adopt. A question item found in a
session that asks the user is not adopted.

The root session's route is unchanged. A subagent's question is never published as a
form, even when something on its bus advertises a form consumer.

## Answering in the terminal

The window replaces the editor while it waits and keeps focus.

- `↑`/`↓` move, `enter` chooses, a number picks directly.
- Multi-select: `space` toggles, `enter` confirms.
- The last row, **Type something…**, takes your own words.
- `←`/`→` (or `tab`) switch questions; answering moves to the next unanswered one,
  and the last answer submits.
- `esc` dismisses the questions; the model is told you declined.

In fullscreen mode, scrolling the transcript (mouse wheel or `PageUp`) shrinks
the window to three rows (its title, the waiting question and a hint) so you can
review the session. The next key scrolls
back to the end and restores the window; that key is not used as an answer. In
regular mode your terminal owns scrollback, so the window stays inline at the
bottom.

## Answering from outside the terminal

pi-ask owns every questionnaire waiting for the user. One pending record per asking tool
call is shared by whatever shows it, and one completion path settles it: the first valid
answer or cancellation wins, every other display withdraws it, and a later answer is
refused.

While a questionnaire is published, it is listed in the `ask.questions` form view
([pi-surface](../../packages/pi-surface/README.md#session-summary-and-form-models)), oldest
first, under the asking tool call's id. Each entry carries two action references:

| Action       | Arguments                                                                                                  | Result                        |
| ------------ | ---------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `ask.submit` | `{ id }` plus a `FormAnswer`: `answers: [{ questionIndex, optionIndexes?, text?, notes? }]`, `globalNote?` | `{ id, status: "answered" }`  |
| `ask.cancel` | `{ id }`                                                                                                   | `{ id, status: "cancelled" }` |

Both refuse anything else in the arguments. The answer is checked against pi-surface's
`isFormAnswer` and then against the questionnaire, all or nothing: every question answered
once, a single-select with exactly one choice or text. The first answer wins. A refused
answer rejects the dispatch with
`Not accepted (<code>): <reason>`. An `invalid_answer` leaves the questionnaire waiting;
`closed` means it was already answered or cancelled (a duplicate or stale answer), and
`not_found` that no questionnaire with that id is open for answers from outside.

Where it is published depends on the session:

- **Terminal.** The inline window opens and the same record is published, so a live
  consumer (Paseo) can answer it as well. When the consumer answers first,
  the window closes; when you answer in the terminal, the form withdraws it.
- **RPC with a form consumer.** A consumer advertises with pi-surface's
  `advertiseFormConsumer` once it can render and answer forms. pi-ask then publishes the
  questionnaire instead of opening dialogs. When the last consumer withdraws before an
  answer, the questionnaire leaves the form for good and Pi's own dialogs ask it instead;
  from then on only the dialog answers it, even if a consumer returns. Where Pi has no
  dialog to show (its context is gone), the questions are withdrawn and the model is told
  so.
- **RPC without one.** Pi's own dialogs, exactly as before: nothing is published and nothing
  outside the dialog can answer. Paseo advertises while connected, so this
  is the route of a plain RPC host.

A form holds at most `MAX_FORM_QUESTIONNAIRES` (8) questionnaires within pi-surface's text
bounds and its 256 KiB view limit. A question that would not fit is refused before anything
is shown, with a message telling the model why, so no tool call waits behind a form nobody
can draw. Pi's own dialogs are not part of the form and are not limited by it.

Questions withdrawn before anyone answered say why, in the tool result (`details.reason`)
and in the transcript row:

| `reason`      | When                                                                     |
| ------------- | ------------------------------------------------------------------------ |
| `aborted`     | The asking call was aborted                                              |
| `unavailable` | The last form consumer went and Pi had no dialog to ask the questions in |
| `ended`       | The session was reloaded or shut down while they waited                  |

A cancellation without a reason is the user declining, in the terminal or through
`ask.cancel`.

## Optional cmux notifications

Inside cmux, opening a root terminal questionnaire also sends a native notification
with a generic message (never the questions or answers). The inline UI is unchanged.
Answering, cancelling or encountering an error dismisses only that questionnaire's
notification, including when its creation receipt arrives after closing. RPC dialogs
and questions routed to a parent agent do not notify.

This uses the public `cmux` CLI automatically when `CMUX_SURFACE_ID` (or legacy
`CMUX_PANEL_ID`) is set, with an optional `CMUX_WORKSPACE_ID`/`CMUX_TAB_ID` target.
It prefers `CMUX_BUNDLED_CLI_PATH`, then `cmux` on PATH, and preserves the inherited
socket environment. Set `CMUX_PI_HOOKS_DISABLED=1` to opt out; no settings are needed.
The CLI wrapper is `CmuxNotifications` in `packages/pi-foundations/src/cmux.ts`.
Without cmux, or if the CLI fails or times out, questions work exactly as before.
Creation and dismissal never wait on the question's interaction path; shutdown
briefly drains pending work. If cmux creates a notification but its receipt is lost,
pi-ask cannot safely identify it to dismiss it and will not clear other notifications.

cmux may suppress native banners while its target pane is focused; its own
notification settings control this behavior.

## Configuration

None.

A remote host may request native dialogs for a single question through its
pi-surface form-consumer preference. Paseo uses that for its own question prompt;
questionnaires and multi-select questions go to it as a form, which it shows as
one question card in the agent.
