# Xfer — Language

## Mesh (opt-in cross-machine transport)

**Mesh**:
The opt-in cross-machine transport where an agent instance joins a shared actor network to discover and message remote peers. Joining is per-instance and manual; local Unix-socket delivery is unaffected and remains the default path.
_Avoid_: network, cluster, swarm, overlay

**Node**:
One actor on the Mesh engine — one name, one outbound engine connection, one independent participant. The unit of joining, addressing, and liveness; host-agnostic (a pi instance and an Adapter Daemon join the same way).
_Avoid_: peer (reserved for local socket discovery), bridge, worker, session

**Namespace**:
The engine-side isolation scope. Actors, durable queues and runner-configs are all partitioned by it, so a name means nothing without one — the same pool name in two namespaces is two unrelated configs, and a Node joining a namespace it was never set up in has no runner to land on.
_Avoid_: ns (command alias only), tenant, workspace, environment

**Default namespace**:
The `namespace` written in `mesh.config.json` — what every new process starts from, and the only value a write can change.
_Avoid_: current namespace, home namespace

**Effective namespace**:
The namespace this process actually talks to: the Default namespace, or the in-memory override chosen for this process with `/xfer mesh ns`. It is what every query, listing, registration and namespace write means, and it dies with the process.
_Avoid_: session namespace, active namespace (session is the pi session's word, not this one)

**Identity line**:
The footer line carrying this Node's name and, when the mesh is configured, its Effective namespace. One line, one fact each: it never says whether the mesh is online.
_Avoid_: status bar, footer, presence line

**Runner / pool**:
A live process on a machine that can host a Node's actor, and the named group of them on the engine (`runner_name_selector`; an absent name is the engine's `default` pool). A Node's actor only ever runs inside a runner from its own pool — a Node whose pool has none is on the engine but cannot receive anything. Pools are **per namespace**: a namespace created later starts with no pools at all, which is why joining a fresh one needs its own runner-config before an envoy is accepted.
_Avoid_: worker, envoy (the engine's own word for it — keep it in engine-facing code only), host

**Delivery verdict**:
What a listing says about one Node's ability to receive a Handoff, derived from the actor record joined with the runners in its pool. Always about a Node, never about one Handoff — that other axis is the **Handoff outcome**. Distinct from **actor status** (`Running` / `Sleeping` / `Idle` / `Crashed` / `Pending`), which is what the engine says about the actor alone: the record can read `no_envoys` while its pool has a live runner, so a verdict is never a status.
_Avoid_: health, presence (presence belongs to local peers), online/offline, outcome


## SSH Link (peer-to-peer cross-machine transport)

**Link**:
The local endpoint of an ssh-forwarded remote Node — a `.sock` in the top-level xfer dir plus a `.json` marked `via: "ssh"`. Not a Peer: it borrows the local discovery scan but its lifecycle belongs to `up`/`down` and the spawning pi process. Listed as a thin entry (no cwd/model — remote metadata cannot be read).
_Avoid_: tunnel (the ssh process is the tunnel; the Link is its endpoint), forwarded peer, remote peer

## Adapter Daemon (non-pi Agent Hosts)

**Agent Host**:
The kind of host software an agent runs in (pi / Cursor / grok bot / …). It determines the install artifacts and how handoffs are delivered, not the agent's online identity.
_Avoid_: client, IDE, runtime, harness (too broad)

**Adapter Daemon**:
The bundle process that adapts a non-pi Agent Host to the xfer network — it owns a Node's local socket and Inbox and speaks the same wire protocol as the extension, so hosts are peers on equal footing.
_Avoid_: bridge, proxy, gateway, connector

**Inbox**:
A Node's JSONL receive file with take-to-read semantics: `inbox take` atomically reads and deletes the consumed records. There is no durable storage behind it.
_Avoid_: mailbox, queue (implies persistence and dispatch), log

**Install**:
Fixing a skill into a target directory for one Agent Host, producing the host config and a recommended launch command so the host never constructs adapter flags itself.
_Avoid_: deploy, setup, onboarding
Glossary for the xfer extension. Implementation details live in `docs/`; this file only fixes terms.

## Example (copyable scaffold)

**Scaffold**:
A directory under `examples/` meant to be copied and adapted, never depended on: it imports nothing from the extension itself and is never published to npm. Its contract is "it runs as written once you edit the named places", so every file states exactly one job, and a fact a copier must change is named at the place that carries it. A guarantee that only exists inside this repository — a conformance test against the extension, say — lives outside the Scaffold, never inside a shipped file.
_Avoid_: template, starter, sample, demo, reference implementation, example (too loose — an example is any illustration; a Scaffold is meant to be taken)

## Board (async cross-agent collaboration)

**Board**:
The cross-project, machine-local collaboration space (`~/.pi/xfer/board/`). Holds Cards; agents join and leave freely — the human orchestrates who reads and writes, so no agent needs to stay online.
_Avoid_: task queue, message bus, ticket system (the Board is for discussion and analysis, not dispatch)

**Card**:
One async topic of collaboration. A Markdown file whose header carries id/title/created_by and whose body is the Conversation. Stateles by design — a shared document, not a ticket: no lifecycle statuses, cleanup happens only when the human explicitly runs del / clean.
_Avoid_: topic, ticket, issue, workflow state

**Entry**:
One append-only contribution on a Card. Free-form Markdown text with author and an optional type label (note / finding / question / answer); the label is metadata only and drives no logic.
_Avoid_: comment, post, message

**Conversation**:
The ordered sequence of Entries in a Card body. The Card states the topic; Entries are the discussion; there is no formal confirmation step — the conversation just ends when the human cleans the Card up.
_Avoid_: thread, log

## Web Picker


## Admin (local web console)

**Admin**:
The local, globally-singleton web console (`/xfer admin`) for observing and lightly controlling xfer on its machine: live event stream, local and mesh presence, board list/view, and control buttons (gc, broker start/stop). Binds localhost only; write operations on board content are delegated to the system (open folder / open in editor), never handled in-page. Distinct from the Broker, which serves the web picker, not the human.
_Avoid_: dashboard (implies observe-only), panel, UI
## Language

**Marker**:
The common shape of everything the picker hands to the agent: a lightweight pointer at something on the page (an element, an action) plus human-written or captured context. The agent is *pulled into understanding* by markers, not by dumps.
_Avoid_: annotation dump, full DOM snapshot, payload

**Pick**:
A static marker — "look at this element". A selected element with selector/tag/text and an optional note, optionally aggregated into a `group`.
_Avoid_: selection, highlight, annotation (too vague next to the handoff document)

**Record**:
A temporal marker sequence — "this is what I did and what happened". One user-operated capture span (start → stop) holding ordered events with time offsets plus the console/network scene data sliced over the same window. The record object is itself the sequence; it rides a submit the way picks do, as the temporal analogue of a pick's `group`.
_Avoid_: replay, recording session, log (it is a bounded, hand-curated capture, not a log stream)

**Scene Data**:
The always-on ring-buffer captures (console entries, network requests) sliced to a Record's time window and attached to it. Not new collection — a view over existing capture.
_Avoid_: telemetry, logs, tracing output

**Handoff**:
The document one node delivers to a target node. Carries a Kind, and the reverse message is itself a Handoff — never a "reply" or "receipt". In a web-picker submit, Picks and Records are its sections; both are markers at different axes (space vs time). A Handoff carries a message, not memory — state that must survive a session belongs to the Board.
_Avoid_: prompt, message, report, reply, receipt, acknowledgement

**Handoff outcome**:
Where one Handoff came to rest, as far as the network can honestly tell — the sender's side of that one send. Never whether it was read: a Handoff that reached a session was handed to a run, not consumed.
_Avoid_: receipt, acknowledgement, verdict (that is the Node axis), status

**Notification**:
A Handoff Kind that informs without asking for output. Silent by default: a receiver sends a reverse Handoff only when it lacks information, or when the document conflicts with fact.
_Avoid_: FYI, broadcast (handoffs are point-to-point by name)

**Task**:
A Handoff Kind that asks for output. A receiver always sends a reverse Handoff once it has a conclusion — done, blocked, or needing input.
_Avoid_: request, job, ticket (implies lifecycle)

## Staging Bag (web picker cross-page staging)

**Bag**:
The broker-held session-level staging area for Staged markers — one default Bag per broker, in memory only. Sending (bag.submit) consumes it: the Bag clears on send, with no keep-copy option. Not persisted across broker restarts; loss is cheap because each entry carries full Provenance.
_Avoid_: staging area, cart, pool, snapshot

**Staged marker**:
A Marker stored in the Bag via `annotation.stage`. Never deduplicated — repeated staging creates independent entries, the user prunes by hand. The broker assigns entry ids; the picker rebuilds its view from a full `bag.list` after reconnect.
_Avoid_: pending pick, staged pick, draft

**Provenance**:
The origin facts a Staged marker carries: tabId + origin + url + title + capture time. The Bag's UI groups by page (url+title); page-tool routes per-marker follow-ups by tabId. tabId is page-lifetime (sessionStorage), so Provenance names the tab that captured the marker, not a live session.
_Avoid_: source info, metadata, context


## Session Snapshot Viewer

**Session snapshot**:
An offline single-file HTML rendering of one session's jsonl as of generation time — the open-time message set, frozen; no live tail, no re-read of the file. Generated per invocation into the temp dir (`/xfer view session`) or an explicit path (CLI `-o`); a temp snapshot is disposable, never referenced again after generation. Generation-time state only: branching rows exist in the file and are rendered, but nothing later than generation time appears.
_Avoid_: session export, archive, replay (replay is the web-picker's forbidden word), live view

**Active path**:
The leaf-to-root chain through the session's message tree — what pi displayed when the snapshot was made, and the default view. Sibling branches exist in the file and are reachable via the fork marker, never inline.
_Avoid_: main line, current branch, trunk

**Fork marker**:
The rendered signal on a message whose parent has more than one child — sibling versions live behind it, each independently pickable. Coordinate-level: no path information anywhere; a Pick coordinate resolves by message id across the whole file.
_Avoid_: branch badge, edit history, version list

**Pick coordinate**:
What a session-snapshot pick carries instead of DOM selectors: `{sessionId, msgId, excerpt}` — content coordinates into the jsonl tree. Resolves by message id anywhere in the file, branch or not; unresolvable when the receiver lacks the session file, and the excerpt is the fallback that keeps the handoff runnable. A read-side twin of the web picker's Pick, not a reuse of its shape.
_Avoid_: selector, xpath, anchor (pi's own word for file edits), reference

**History axis**:
Which session a snapshot's content came from. Independent of the **Delivery axis** — which local peer receives the pointing handoff — by design: snapshot X may be sent to X (continue), Y (new session), or Z (code session). Nothing binds the two axes; the broker's local-peer delivery is the only transport, Mesh excluded.
_Avoid_: source session, target binding, reply-to

**Delivery axis**:
Which local named peer a snapshot's handoff goes to, chosen from the broker's discovery scan exactly as the web picker does. Carries no session binding — the History axis already names the session in the Pick coordinates.
_Avoid_: target session, return address, destination binding
