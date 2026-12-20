# Attention for Paseo

Everything your Paseo agents need from you, agent by agent: the questions they are
stopped for, the tasks waiting on you and the pull requests to review. Answer all of
an agent's in one go.

![The Attention screen: two agents on the left, one of them stopped; on the right its question with each choice explained, the tasks to answer when you can, and one box and Send button for all of it](../../docs/images/paseo/attention.png)

## At a glance

- **Attention** sits at the top of the sidebar with a count, red while a
  question blocks an agent. **Open Attention** in the Command Center opens it
  too.
- **An agent that needs you** has a pill above its composer ("1 question",
  "2 need you") that opens the screen at that agent.
- **On the left, your agents,** the stopped ones first. On a phone the agent you
  pick takes the list's place.
- **On the right, what that agent needs,** in three parts: what it is stopped
  for, what you can answer while it carries on, and what there is to review.
- **Answer** by picking a choice or in your own words. Every choice shows its
  whole explanation. A task that only needs doing has **Done**. An answered
  question folds to a line, with **Change** to open it again.
- **Tick pull requests** to write one message about all of them.
- **Send** sends everything at once; until then nothing leaves the screen. It
  waits until you have answered what the agent is stopped for, or declined it.
- **A working agent keeps working.** It reads your answers at its next step, and
  a stopped agent is opened again to read them.
- **Plans and permission requests** are answered in the agent: **Open agent**
  takes you there.
- **Install** it with plugins on in Paseo (0.20.3 or later):
  `paseo plugin install <checkout>/paseo/attention`.

Reloading this plugin stops no agent. It is client code only, with no server
part, so `paseo plugin reload attention` is all a change to it needs.

## Where items come from

```mermaid
flowchart LR
  todo["pi-todo<br/>todo.attention"] --> pi["Personal Pi<br/>paseo/pi-provider"]
  git["pi-git<br/>git.attention"] --> pi
  pi -- "attention.todo<br/>attention.git" --> meta[("Paseo agent<br/>metadata")]
  other["any other plugin"] -- "attention.&lt;name&gt;" --> meta
  any["any provider's agent"] -- "questions, permissions" --> pending[("Paseo agent<br/>pending requests")]
  meta --> screen["Attention"]
  pending --> screen
```

- **Questions and permission requests** are Paseo's own, so they show for every
  provider with nothing to set up.
- **Everything else** is a list some plugin put in the agent's metadata under
  `attention.<name>`. [Personal Pi](../pi-provider/README.md#what-is-owed) does it
  for pi-todo's waiting tasks (`attention.todo`) and pi-git's review requests
  (`attention.git`).

## Add items from your own plugin

Write a list under a key of your own, from a server or client plugin. The name
is lowercase letters, digits and hyphens, starting with a letter:

```ts
await paseo.agents.ref(agentId).setMetadata({
  "attention.deploy": {
    version: 1,
    items: [
      {
        id: "staging",
        title: "Approve the staging deploy",
        reason: "Migrations change the orders table",
        since: Date.now(),
        link: { url: "https://ci.example.com/runs/42", label: "run 42" },
      },
    ],
  },
});

// Nothing left: remove the key.
await paseo.agents.ref(agentId).setMetadata({ "attention.deploy": null });
```

| Item field  | Required | Meaning                                                                                                                        |
| ----------- | :------: | ------------------------------------------------------------------------------------------------------------------------------ |
| `id`        |   yes    | Stable while the item lasts, unique in its list                                                                                |
| `title`     |   yes    | What is asked                                                                                                                  |
| `category`  |          | `task`, `review`, `findings` or a word of your own: the icon and label                                                         |
| `reason`    |          | Why it needs the user, in a line                                                                                               |
| `detail`    |          | The whole of it, line breaks kept                                                                                              |
| `state`     |          | `ready` (default), or `stale` when what it is about has changed since                                                          |
| `since`     |          | When it was raised, in epoch milliseconds                                                                                      |
| `link`      |          | `{ url, label }`; a link that is not `https:` is dropped                                                                       |
| `ask`       |          | Makes it a question to answer here; see below                                                                                  |
| `shortened` |          | `true` when you left out `detail` or what the choices mean, to keep the list small: the screen says to open the agent for them |

Beside `items`, a list may have `total`, the true count when `items` does not
hold everything, and `source`, so a writer can recognise its own keys. All text
is plain, not Markdown. At most 100 items are read from a list, and a list or
item that cannot be read is left out. The types are in
[`client/items.ts`](client/items.ts).

### Ask a question

An item with `ask` is a question: its `detail`, or else its `reason`, is what is
asked, and the user answers it with the agent's other questions.

```ts
{
  id: "retention",
  title: "Keep failed jobs",
  reason: "How long do we keep failed jobs?",
  ask: {
    ref: "deploy:retention@3",
    options: [
      { label: "30 days (Recommended)", description: "Costs about 4 GB in Postgres." },
      { label: "14 days", description: "An incident found late can't be replayed." },
    ],
  },
}
```

`options` (at most 8 are read) and `multiSelect` are optional; the user can always
answer in their own words. Every answer is a line of the one message the agent
gets, with your `ref` in brackets, then what else the user had to say:

```text
- Keep failed jobs [deploy:retention@3]: 30 days (Recommended)
- Dead-letter limit [todo:limit@12]: 5, but 8 in staging
  until the migration is done

About #412 Retry with backoff (https://github.com/acme/queue/pull/412):

Merge it once CI is green.
```

The agent can act on that as it reads. To record the answer yourself, look for
your `ref` in the message, as pi-todo does, and change the `ref` whenever the
question changes, so an old answer is not taken for a new one. Further lines of an
answer are indented by two spaces.

Two things to know before you write:

- **Keep lists small and write only changes.** Paseo sends an agent's metadata
  to every client with each update of the agent, and a write updates the agent.
- **A provider must not await a write while it opens or closes a session.**
  Paseo runs both in one queue per agent, so the wait would never end.

## How it reads them

`client/store.ts` follows every agent with `paseo.agents.list({ subscribe })`,
so an item appears and clears as its agent changes. If the subscription ends it
keeps what it had and subscribes again after 1, 2, 5, then every 10 seconds.
`client/model.ts` sorts what it finds by agent.

## How it sends

`client/desk.ts` keeps your unsent answers while the app runs, also when you
leave the screen. On **Send** it answers the agent's own questions first, as
Paseo's question card does, then sends the rest as one message
(`client/compose.ts`). That order matters: Paseo declines an agent's open
questions when a message arrives.

The message joins the running turn (`activeTurnBehavior: "steer"`), where Paseo's
default would interrupt it. If that turn ends first, Paseo refuses the message
and it is sent once more, as a new turn. When something could not be sent the
screen says why and keeps it.
