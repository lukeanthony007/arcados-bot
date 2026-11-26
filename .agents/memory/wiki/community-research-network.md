# Community research network

Design of 26 November 2026. Status: proposed, nothing built. Agreed in outline by Luke the same day ("yes write the design to the wiki"); every part below is open to change until its slice is built.

## 1. Purpose

Luke's brief, in his words (26 November):

> "we need to build a system for asyncronious realtime community analysis the main use of this is to use the animus intelligence engine for research and analysis"

> "we need to design a nested delegation network of agents to run everything / the idea is for the system to build understanding that helps make better decisions / the idea is to basically let agents run free for research and drawing connections and threads etc"

Asked what the understanding is for, he answered:

> "purely community dynamics and network analysis, reverse engineering from context. for research"

So the network's job is to infer the hidden state of the community (relationships, histories, roles, norms, offscreen events) from the traces it leaves in the server, as research. It does not drive the bot's chat, moderation or anyone's moves.

The brief matches, nearly word for word, the one given the same morning for `~/Source/markets` (market research and paper trading). That design exists only in its session transcript (`~/.omp/agent/sessions/-Source-markets/2026-11-26T09-16-10-308Z_*.jsonl`). The supervisor, the hypothesis ledger and backtest scoring below are the core both need; they are built here first and lifted out once proven.

## 2. Facts this design rests on

Measured 26 November, read-only, unless marked.

**The bot (Layer 0) is live and already does the deterministic work.**

- `ariya-bot.service` runs `bun run src/main.ts`. Postgres `arcados` holds 122,352 messages from 2024-06-24 to 2026-11-26, from 291 authors in 100 channels; nearly all are the Arcados guild. The last 30 days: about 4,700 messages from 39 authors, roughly 60 to 430 a day, about 6 to 10 conversations a day.
- Messages are stored as they arrive (`LiveEventSync`); conversations are re-segmented every 2 minutes (`ConversationSegmenter`), and attention (`episode_attention`, `conversation_segments.focus`) is computed on every pass. See `CLAUDE.md` for the rules.
- **Enrichment is paused.** `.env:135` sets `ENRICHMENT_AUTO=false`, so `Bot.ts:80-83` never starts the scheduler. No summary or dossier has been written since 2 November. Segments: 368 `completed`, 821 `pending`, 843 `skipped`; about 820 of the pending ones meet the summary rule.
- `message_reactions` has 0 rows although `LiveEventSync` listens for reactions, so the reactions term of closeness is empty. Cause not traced.
- `vc-log` holds about 67,000 messages, over half the table. Contents not inspected.
- Nothing analytical persists over time: no threads, hypotheses or stored structure. `getSocialStructure` takes `{ sinceDays, asOf }` but its results are never stored. `conversations/storylines.ts` links conversations into storylines but runs only from the `rnd` harness and saves nothing. `detectDramaEvents` is a keyword heuristic.
- There are no push events, no HTTP surface and no job table; an outside process can only poll Postgres. The database is local with no password and superuser access.
- The repository pushes to `git@github.com:ln64-git/arcados-bot.git`.

**Animus is a memory, continuity and trust layer inside OMP, not a runtime** (read in `~/Source/dev/animus`, 26 November).

- No daemon: consolidation, dreaming and the understanding pass run only in an attended TUI session (`attended(ctx)`, `packages/animus-omp/src/consolidation.ts:67`).
- `delegate` (`packages/animus-omp/src/delegate.ts`) runs a child agency or specialist as its own `omp -p` process, with `max_usd` (default 2, at most 10) and `max_minutes` (default 30, at most 120) under `ANIMUS_DELEGATION_CEILING`, which only narrows going down. It blocks the caller and returns text; there is no queue or callback.
- `remember`, `open_thread`, `settle_thread`, `review_result` are main-session only. Print-mode children are not indexed into recall; whether `remember` holds in print mode is unverified.
- A claim needs byte-verified quotes from session entries: the person's words, files read, pages, search results, command output. A Postgres row is not a source; a file rendered from it is.
- Specialist bundles get their own Home with a run ledger and a track-record card (`dev/animus/.agents/memory/wiki/sovereign-agency.md`). Cross-agency memory reads, helpers of helpers and depth or concurrency limits are designed, not built.
- `ANIMUS_MODEL_SPEND_PER_DAY` defaults to 1 USD per Home per day.

## 3. The method: hidden state, tested by what follows

An inference about hidden state ("A and B fell out around mid-October", "C brokers between two groups") has observable implications: low reciprocity that persists, C carrying messages between the sides. The attention network measures those. So every serious inference is held as a **hypothesis**:

| Field | Meaning |
|---|---|
| statement | The claim about hidden state |
| mechanism | Why it would be so |
| implications | What should be observed if it holds, in measures the case file has |
| falsifier | What would show it wrong |
| rivals | The alternative explanations the contrarian raised, and why they were set aside or kept |
| confidence | 0, 25, 50, 75 or 100 |
| horizon | When the implications should show |
| receipts | Conversation ids (`conv_<channel>_<first message id>`), message ids, measured figures |

Hypotheses are scored when their horizon passes, whatever happened, and each desk keeps a calibration record.

**Backtesting.** The data goes back to June 2024. A desk given the case file as of a past date T reasons with nothing after T, and its hypotheses are scored against what followed. This measures whether the network's inference is any good before its read of the present is trusted.

**Rules of evidence.**

- Missing data is never a clean negative. Voice chat, DMs and life outside the server are unobservable; a desk says "unobservable", not "nothing happened".
- Every hypothesis names at least one rival: time zones, a move to another channel, `vc-log` artifacts, someone being busy, absence read as conflict.
- Exact figures are cited from the data objects, not from the banded wording the bot's text layer uses.
- Inferences about people stay in the research layer: never in the bot's database, chat, or a tracked file.

## 4. The shape

```mermaid
flowchart TB
  Bot["Layer 0: the bot (live)<br/>ingest, segment, attention, enrichment"] --> Bridge
  Bridge["Layer 1: case file (deterministic, no model)<br/>evidence files, detectors, structure snapshots, as-of views"] --> Agenda
  Agenda["Agenda: detector events, open threads, weakest-known entities, backtests"] --> Sup
  Sup["Layer 2: supervisor (outside Animus)<br/>queue, budget, starts agency sessions"] --> Lead
  Lead["Community lead (this Home)<br/>holds claims, settles threads, writes entity pages"] --> Desks
  Desks["Desks (child agencies)<br/>People, Ties, Groups, Culture, Chronicle"] --> Spec["Specialists<br/>reader, contrarian, quant, recheck"]
  Desks -- findings and hypotheses --> Lead
  Conn["Connections desk<br/>contradictions and links across desks"] --> Lead
  Lead -- scored hypotheses --> Agenda
```

### Layer 0: the bot

Kept as built. Before anything rests on it:

- trace why `message_reactions` is empty;
- decide whether `vc-log` is excluded from analysis, after looking at what it holds;
- a read-only Postgres role for every research reader;
- a budget decision on restarting enrichment (Luke's): the model-written layer (summaries, dynamics, exchanges) covers 368 conversations and stops at 2 November.

### Layer 1: the case file

A script set in this repository, no model, that renders the database into Markdown under a gitignored `research/casefile/`:

- **Daily digest** per channel: conversations of the day with participants, topic, size and focus.
- **Conversation record** per `conv_*` id: the messages, the attention matrix, bids and structures.
- **Member sheet** and **pair sheet**: facts (`getMemberFacts`, `getConnections`, `getAttentionProfile`, `getAttentionEdge`, closeness) with exact figures.
- **Structure snapshot**, weekly: `getSocialStructure` and closeness stored as of each week's end, so change over time can be read.
- **Detectors**, comparing snapshots and recent conversations: a tie rising or falling, a member going quiet or returning, a newcomer drawn in or left unattended, a clique splitting or merging, a new running bit, a change in who opens and who answers. Each event is a file with its measures and receipts, and an agenda item.
- **As of T**: every sheet and snapshot can be rendered with nothing after a given date, for backtests.

Files are what let Animus hold claims on this data: a quote from a case file read in a session gets a `file:` receipt.

### Layer 2: the supervisor

A small Bun process (a systemd user unit beside the bot's) that owns the agenda and the budget:

- The agenda draws from detector events, open threads in the lead's Home, entities whose pages show the least grounding or the most tension, and scheduled backtests.
- It starts agency sessions (`animus <dir> --no-app -- -p --mode json`) within a daily spend cap and a delegation ceiling, and logs each run: task, agency, cost, duration, outcome, transcript path.
- It never writes claims. Findings return to the lead, which judges them (`review_result`) and holds what passes.

It lives outside Animus because Animus has no daemon or queue.

### Layer 3: the agencies

**The Community lead** is this Home (`ariya-bot/.agents`). It holds the shared picture of the community (the world, in `sovereign-agency.md` terms), opens and settles threads, judges desk findings, and keeps an Animus entity page per member and group, whose pressure feeds the agenda.

**Desks** are child agencies, each a folder with its own Home under `research/`:

| Desk | What it reverse engineers |
|---|---|
| People | Each member's role, position, trajectory, what they are after |
| Ties | Each pair's history, asymmetries, ruptures and repairs |
| Groups | Cliques, cores and periphery, brokers, standing, how structure shifts: the network analysis proper |
| Culture | Norms, running bits, shared vocabulary, status markers, how norms are enforced |
| Chronicle | The timeline, including events inferred from offscreen activity (voice chat, DMs, life outside the server) |
| Connections | Contradictions and links across the other desks; needs cross-agency reads |

**Specialists** are bundles in `.agents/agents/`, spawned by desks and reused across them. The `dev/.agents/agents` bundles do not reach `study/`, so these are this agency's own, modelled on `researcher`, `contrarian` and `recheck` there:

- **reader**: close-reads a conversation record and returns what it shows, with message ids.
- **contrarian**: argues the strongest rival explanation of a hypothesis; may downgrade, never adds findings.
- **quant**: tests a hypothesis's implications with SQL or the facts functions, read-only.
- **recheck**: verifies every receipt against the case file.

**Cadence** follows the data (about 150 messages and 6 to 10 conversations a day): detectors within minutes of a conversation finalizing, desk work over hours, the lead's synthesis daily, snapshots and hypothesis scoring weekly.

### Layout

```
ariya-bot/
  .agents/                 Community lead Home (tracked: SOUL, wiki design pages, specialist bundles)
    agents/                reader, contrarian, quant, recheck
  research/                gitignored: everything holding community data or inferences about people
    casefile/              Layer 1 output
    people/.agents/        desk Homes (delegate scans three levels down)
    ties/.agents/
    groups/.agents/
    culture/.agents/
    chronicle/.agents/
  src/features/research/   case file, detectors, supervisor (code only, no data)
```

Entity pages about members hold inferences about people, so they must not land in the tracked `.agents/memory/wiki/`. Where the lead keeps them (a gitignored path, or `wiki/entities/` ignored) is decided when the lead is built.

## 5. What Animus would need

The full reflection, with code references, a shape for each need and the probes, is [Animus reflection](animus-reflection.md). In short:

1. **Unattended agencies that keep what they read** (N1). Print-mode sessions are written unattended and their reads are never indexed; the claims tools are not attendance-gated, so a desk can probably hold claims on file quotes (probe P1). Background passes need an attended TUI.
2. **Evidence from a changing world** (N2): a case-file sheet observed over time is either a stable path whose receipts go stale or a dated path whose changes become disputes; Animus needs a series source.
3. **Hypotheses, scored, with calibration per actor** (N3), and **time fences for backtests** (N4).
4. **Entities at population scale, kept private** (N5) and **privacy separate from seals** (N9).
5. **Async delegation, a host for many Homes and one spend ledger** (N6); the supervisor carries this until Animus has it.
6. **Cross-agency reads** (N7) for the Connections desk; until then it reads desk outputs as files.
7. **Settling source-backed disputes within a domain** (N8) and **a view of the network** (N10).

## 6. Slices

Deterministic first; each proven on real data before the next spends on models.

1. **Substrate and case file.** The Layer 0 fixes, the case file, snapshots, detectors and as-of rendering. No model. Proof: a real week rendered, detector events read by Luke as true and worth pursuing.
2. **Ties desk and the hypothesis ledger, backtested.** One desk, the ledger, scoring. Proof: the desk given the case file as of one month (for example October 2025) is scored against the next; the calibration record is the first measure of whether agent inference works here.
3. **Supervisor, lead and the other desks.** The Animus probes of section 5 run first.
4. **Connections desk.** When cross-agency reads exist, or on files before then.

## 7. Open

- The daily research budget, and whether enrichment restarts (and at what spend).
- What `vc-log` holds and whether it is excluded.
- Where entity pages about members live (section 4, Layout).
- When the shared core (supervisor, ledger, scoring) moves out for `markets` to use, and where it lives.
