# Work for Paseo

One screen for everything an agent needs from you, across every agent on the
daemon and every provider: questions and permission requests you answer in
place, agents stopped on an error, and what Personal Pi agents owe you. It runs
beside Personal Pi's Attention screen for now, and needs no Pi.

![The Work screen: two questions waiting (one from another provider's agent, one from a Personal Pi agent) and a task a Personal Pi agent owes, with the first question's form open](../docs/images/paseo/work.png)

## At a glance

- **Work** in the sidebar, with a count of everything listed. The count turns
  red while an agent waits on you. Command Center's **Open Work** opens it too.
- The list sits beside a reading pane; on a phone, the pane replaces the list,
  with Back.
- **Questions** from any provider's agent are answered inline: pick one option
  or several for a multi-select question, type your own words, and add a note
  to each answer or one for the whole. **Send answers** or **Decline**.
- **Permission requests** get their own buttons (Allow once, Deny, …), or Allow
  and Deny.
- **Errors**: an agent that stopped on an error, with the error.
- **Owed items** (a pull request to review, a task waiting on you) come from
  Personal Pi agents, running or stopped. **Open in agent** opens Personal Pi's
  Attention panel on the item in its workspace, where you reply or dismiss.
- Every row has **Open agent**.

![After Open in agent: the owed task in Personal Pi's Attention panel beside its agent, with the reply box](../docs/images/paseo/work-open-in-agent.png)

## Where the rows come from

Work reads only Paseo's own channels, through one agent-list subscription its
server holds while any client watches:

| Row          | Source                                                                          | Acted on                                    |
| ------------ | ------------------------------------------------------------------------------- | ------------------------------------------- |
| `question`   | an agent's pending permission request of kind `question`                        | `respondToPermission` from Work's server    |
| `permission` | any other pending permission request                                            | `respondToPermission`                       |
| `error`      | `requiresAttention` with `attentionReason: "error"`                             | open the agent                              |
| `owed`       | Personal Pi's `pi.attention` agent metadata (`shared/pi-attention-metadata.ts`) | Personal Pi's `personal-pi/attention` panel |

A waiting permission request does not set `requiresAttention`, so questions
come from `pendingPermissions` only. Answers go back as Paseo's chat sends
them, `updatedInput.answers` keyed by each question's `header` (a multi-select
answer is the chosen labels and then your words, joined with `", "`), plus
`notes` per header and one `note`, which Paseo passes to the provider
untouched. Personal Pi turns them back into pi-ask's answers, notes included.

```mermaid
flowchart LR
  paseo["Paseo daemon<br/>agent list"] -->|"pendingPermissions,<br/>requiresAttention, metadata"| feed["Work server<br/>one subscription"]
  feed --> native["paseoNativeSource"]
  feed --> pi["piMetadataSource"]
  native --> hub["hub: merged rows"]
  pi --> hub
  hub -->|"work.watch"| clients["Work screens"]
  clients -->|"work.answer"| hub
  hub -->|"respondToPermission"| paseo
```

## Plugin RPC

| Name          | Kind         | Does                                                                  |
| ------------- | ------------ | --------------------------------------------------------------------- |
| `work.watch`  | subscription | a `snapshot` of every row, then `changed` events (`upsert`, `remove`) |
| `work.answer` | RPC          | `{ key, response }`: answers or a decision, sent to the row's source  |
| `work.run`    | RPC          | `{ key, action, args }`: an action a source declares (none do yet)    |

`shared/rows.ts` holds the row shape (`WorkRow`) and these contracts; the screen
reads nothing else. Each source (`server/sources/`) implements `AttentionSource`:
it produces rows, declares what it can do (`answer`, `reply`, `dismiss`, `open`,
`loadDetail`) and implements only that. A row its source cannot act on carries
a `deepLink` to the panel that can. A source that replies to owed items inline
over another transport can join without changing the screen.

`shared/pi-attention-metadata.ts` is a byte-identical copy of Personal Pi's
contract; a test fails when the two differ.
