# Attention for Paseo

One list in Paseo's sidebar of everything your agents need from you: questions
they are blocked on, tasks waiting on you and pull requests to review, whichever
agent raised them.

![The Attention screen: the sidebar's inbox row with its count, a blocking question and a waiting task, and the task's details beside the list](../docs/images/paseo/attention.png)

## At a glance

- **Attention** sits at the top of the sidebar with a count, red while a
  question blocks an agent. **Open Attention** in the Command Center opens it
  too.
- **An agent that needs you** has a pill above its composer ("1 question",
  "2 need you") that opens its first item.
- **The list** has questions first, then everything else, across all agents.
  Pick an item to read it; **Open agent** takes you there to answer, and an item
  with a link has a button for it. On a phone the item takes the list's place.
- **Stopped agents stay listed.** Their items are kept with the agent until
  something clears them. A question ends with its agent's process.
- **Install** it with plugins on in Paseo (0.20.3 or later):
  `paseo plugin install <checkout>/paseo-attention`.

You answer in the agent, not here: the screen has no reply or dismiss.

Reloading this plugin stops no agent. It is client code only, with no server
part, so `paseo plugin reload attention` is all a change to it needs.

## Where items come from

```mermaid
flowchart LR
  todo["pi-todo<br/>todo.attention"] --> pi["Personal Pi<br/>paseo-pi"]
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
  `attention.<name>`. [Personal Pi](../paseo-pi/README.md#what-is-owed) does it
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

| Item field | Required | Meaning                                                                |
| ---------- | :------: | ---------------------------------------------------------------------- |
| `id`       |   yes    | Stable while the item lasts, unique in its list                        |
| `title`    |   yes    | What is asked                                                          |
| `category` |          | `task`, `review`, `findings` or a word of your own: the icon and label |
| `reason`   |          | Why it needs the user, in a line                                       |
| `detail`   |          | The whole of it, line breaks kept                                      |
| `state`    |          | `ready` (default), or `stale` when what it is about has changed since  |
| `since`    |          | When it was raised, in epoch milliseconds                              |
| `link`     |          | `{ url, label }`; a link that is not `https:` is dropped               |

Beside `items`, a list may have `total`, the true count when `items` does not
hold everything, and `source`, so a writer can recognise its own keys. All text
is plain, not Markdown. At most 100 items are read from a list, and a list or
item that cannot be read is left out. The types are in
[`client/items.ts`](client/items.ts).

Two things to know before you write:

- **Keep lists small and write only changes.** Paseo sends an agent's metadata
  to every client with each update of the agent, and a write updates the agent.
- **A provider must not await a write while it opens or closes a session.**
  Paseo runs both in one queue per agent, so the wait would never end.

## How it reads them

`client/store.ts` follows every agent with `paseo.agents.list({ subscribe })`,
so an item appears and clears as its agent changes. If the subscription ends it
keeps what it had and subscribes again after 1, 2, 5, then every 10 seconds.
`client/model.ts` makes the rows and counts, and `client/screen.tsx` draws them.
