# Animus reflection: what the community research network needs

Written 26 November 2026 at Luke's request ("now lets write out an animus reflection document based on what the animus would need to really make this work"). It reads Animus from the side of one agency that wants to use it: the [community research network](community-research-network.md). It is a list of needs with evidence, for the Animus repository (`~/Source/dev/animus`) to judge and design against, not a design of Animus.

The `markets` design of the same morning has the same shape (a lead, research desks, a Connections desk, pre-registered predictions scored against outcomes), so nearly every need below is markets' too. Luke said of that work: "animus is still in prototype, after we work out the design we'll work out what animus would need to make it fit". This page is that step for the community network.

Code references are to `~/Source/dev/animus` at `78023d60ac` (26 November). Each need separates what was read in the code from what is inferred and still needs a probe.

## 1. The ask, in one paragraph

The network is a lead and a handful of desks that run without a person at the terminal, read a world that changes every few minutes (a Discord server rendered to files), infer hidden state (relationships, histories, roles, norms, offscreen events), hold those inferences as testable hypotheses, score them against what happens next, and backtest themselves on the past. Animus today is built for one person working with one agent at a terminal on a codebase: evidence is what that session read, attendance is a person at a TUI, the world changes by commits, and the person settles what is disputed. Each need below is a place where that assumption shows.

## 2. What already fits

Worth keeping exactly as it is, because the network leans on it:

- **The claims gate.** A claim holds only on byte-verified quotes, and a quote from a file gets basis `said`, stated by that file. A desk citing a case-file line is exactly the discipline research wants (`animus-intelligence/src/claims/gate.ts`).
- **`delegate` and the ceiling.** A child agency runs as its own `omp -p` process with `max_usd` and `max_minutes`, under `ANIMUS_DELEGATION_CEILING`, which only narrows going down (`animus-omp/src/delegate.ts:90-113`). Authority narrowing with depth is the right invariant for a nested network.
- **`review_result`.** Per-finding dispositions (`incorporated`, `contested`, `unresolved`) with the lead's reason are how a lead judges a desk.
- **Specialist Homes and the track-record card** (`sovereign-agency.md` slices 1 and 2). The reader, contrarian, quant and recheck specialists get a run ledger and see their past rejections on every spawn.
- **Threads and Movements.** `open_thread` and `settle_thread` are the natural unit of "pursue this", and a Movement's phase DAG fits a multi-step investigation.
- **Claim kinds and validity.** `event` is a kind (`gate.ts:32`), and claims carry `true_from` and `true_until`, which the Chronicle desk needs.
- **Entity pages with pressure** (`entity-wiki-and-dream.md`). A page per member or group whose grounding and tension are computed at read time is the right way for the agenda to find what is known least.

## 3. Needs

Ordered by how hard each blocks the network. Each has: what the network needs, what Animus does today, the gap, a shape that would close it, and the probe that settles the uncertain part.

### N1. Agencies that work unattended and keep what they read

**Needs.** Desks run headless, on a supervisor's schedule, for hours a day. What a desk reads and concludes has to be there the next time it runs, and the background passes (consolidation, the understanding pass, dreaming) have to run for the network's Homes, not only when Luke has a TUI open.

**Today.**

- Every session start writes an `animus-session` entry with `attended: agentKind === "main" && ctx.mode === "tui" && ctx.hasUI` (`animus-omp/src/intake/live.ts:177`). A `delegate` child runs `-p --mode json`, so it is written `attended: false`.
- Recall intake skips every entry in an unattended stretch as `unattended` (`intake/entries.ts:146`). A desk's reads never become searchable passages. `docs/MEMORY.md:16` says the same: print-mode runs are never indexed.
- Consolidation, the dream, the understanding pass and the observed writer all require `attended(ctx)` (`consolidation.ts:67`). In the network they would never run.
- The claims tools are not attendance-gated: `isMain` is only `ctx.agent?.kind !== "sub"` (`extension.ts:721`), and the claims entry port reads with `everything: true`, which takes unattended stretches and file reads (`intake/entry-text.ts:20`, `entries.ts` header). **Inferred, not probed:** a `delegate` child can `remember` on a quote from a case file it read.

**Gap.** "Attended" conflates two things: whether a person's words are in the session (which matters for what is pushed into profiles and memory lines) and whether the session's reading is worth keeping (which a headless research session's is). The second is denied along with the first.

**Shape.** Split the two. A session launched by a supervisor or `delegate` carries a principal that is not the person (the lead or the supervisor, named), its reads are indexed as that principal's reading, and nothing from it reaches the person's profile or memory lines (the push invariant is unchanged). Background passes run where an Animus process is running for the Home, attended or not, under the Home's spend cap; or a small Animus host process runs them for a set of Homes (see N6).

**Probe P1.** A `delegate` child in a fresh Home reads a case-file Markdown file and calls `remember` on a line of it; then a second child calls `search_memory` for it. Settles whether desks can hold claims today, and confirms they cannot find their reading.

### N2. Evidence from a world that changes

**Needs.** The world is a database that changes every few minutes. The case file renders it to Markdown so claims can rest on file quotes. Claims about state ("A and B's reciprocity fell in October") must stay checkable after the data moves on, and a newer measurement must be able to supersede an older one without a person.

**Today.**

- A Postgres row is not a source; quotes come only from session entries (`EntryReader`), so the case file is the bridge, and that part works by design.
- A quote must be found in the 200 most recent entries of the session (`claims/quote.ts:78`). A desk that reads dozens of sheets before concluding can lose the quote window.
- A correction replaces an old claim only on a later quote from the person or from **the old claim's own source**; otherwise it is held as a dispute (`gate.ts:478-513`, rule 6).
- Held quotes whose bytes leave their file are marked stale at take-in (`intake/live.ts`, "held quotes no longer in their file").

**Gap.** The case file faces a choice Animus forces:

- **Stable paths** (`pairs/A-B.md` rewritten each week): a new measurement is the same source, so it can replace the old claim, but the old claim's receipts go stale the moment the file is rewritten, and the evidence for what was believed is gone.
- **Dated paths** (`pairs/A-B/2026-W48.md`, never rewritten): the receipts hold forever, but each week's file is a different source, so a changed measurement becomes a dispute, and only the person settles disputes. Across hundreds of pairs every week this buries Luke.

Neither is right. What is missing is the notion of a **series**: a source that is one thing observed at many times, whose later observation supersedes an earlier one while the earlier stays verifiable.

**Shape.** A source can declare itself a series member (a stable series key plus an observation time, read from the file's front matter or path convention). Receipts point at immutable observations. A claim from a later observation of the same series replaces one from an earlier observation by rule 6's "own source" branch, and the replaced claim keeps its valid receipts as history. Claims about measured state get `true_from` and `true_until` from the observation, not from when the session ran.

**Probe P2.** Hold a claim on a dated case-file sheet, then on the next week's sheet with a changed figure; observe dispute. Then rewrite one stable-path sheet and observe staleness. Both are expected from the code; the probe gives the exact refusals and costs to design against.

### N3. Hypotheses as a first-class kind, scored, with calibration per actor

**Needs.** The method rests on hypotheses: a statement about hidden state, its mechanism, observable implications, a falsifier, named rivals, a confidence, a horizon, and receipts. When the horizon passes, the hypothesis is scored whatever happened, and each desk and specialist builds a calibration record.

**Today.** Claim kinds are `fact`, `preference`, `decision`, `instruction`, `event` (`gate.ts:32`). A claim is held or not; there is no confidence, no prediction, no horizon, no scoring. Threads are questions settled by a claim or dropped. `review_result` judges a finding when it is returned, not when the world later answers it. The specialist ledger records the lead's judgments, not outcomes.

**Gap.** Nothing in Animus says "this was believed with this confidence, and this is what happened". Without it the network cannot tell a good desk from a fluent one, which is the whole point of letting agents run free.

**Shape.** A `hypothesis` record beside claims (not a claim kind: it is not held on quotes as true, it is held as a bet):

- statement, mechanism, implications (each a check the case file or a query can answer), falsifier, rivals, confidence (0/25/50/75/100), horizon, receipts for its grounds;
- the actor that made it (desk or specialist, by its actor id);
- a scoring step at the horizon that records the outcome with receipts (supported, refuted, not testable), after which a supported hypothesis can become a held claim through the gate;
- a calibration projection per actor (how often its 75s come true), shown on its track-record card and readable by the agenda.

The scoring step is deterministic where implications are measures, and a judged run where they are not. The same record serves markets' pre-registered predictions unchanged.

### N4. Time fences for backtests

**Needs.** A backtest gives a desk the world as of date T and scores what it infers against what followed. It is only honest if nothing after T reaches the desk.

**Today.** The case file can render as of T (that is the agency's job). But a desk also reads memory: `search_memory`, `read_memory`, the claims in its Home and any it inherits, the observed tree, entity pages. Recall search has time windows for passages (`recall/search.ts`), but nothing fences a whole session to a date.

**Gap.** A backtest desk with access to the lead's Home would read today's conclusions about October while reasoning about October.

**Shape.** A session-level fence (`ANIMUS_AS_OF=<date>`) under which every Animus read (recall, claims, threads, entities, the observed tree, cards) returns only what was said, held or observed before T, and every claim the session holds is marked as made under a fence. Simplest correct version first: backtests run in a fresh, empty Home of their own, which needs only a way to make and discard such Homes cheaply (N6).

### N5. Entities at population scale, kept private

**Needs.** Several hundred members and their groups, each an entity with aliases (Discord display names change often), seeded from a roster the case file writes, with pages that hold inferences about real people and must never be committed.

**Today.** The registry is seeded from the Home's `USER.md`, `SOUL.md` and understanding nodes (`animus-omp/src/entities.ts:20`). Compiled pages are written under `.agents/memory/wiki/entities/`, which is tracked. This repository pushes to GitHub.

**Gap.** No way to import entities from a source, no alias history over time, and no place for private pages.

**Shape.** An entity seed file (`entities.yaml` or front matter in the case file's roster) with ids, canonical names and dated aliases, read by `syncEntities`; and a private entity root outside git (configured per Home, or a gitignored path the structure fence accepts). Pressure works unchanged.

### N6. Asynchronous delegation, a host for many Homes, and one ledger of spend

**Needs.** A lead hands out work and keeps going; several desks run at once; results come back when they are ready; total spend across the network is capped and visible.

**Today.** `delegate` blocks the calling session until the child ends, one task per call, and returns text (`delegate.ts`). Whether two `delegate` calls in one turn run concurrently is not established. Each Home has its own own-model cap (`ANIMUS_MODEL_SPEND_PER_DAY`, default 1 USD); session spend is capped per call by `max_usd`. Nothing sums spend across Homes. There is no daemon (`docs/ARCHITECTURE.md`, principle 4).

**Gap.** The supervisor the design puts outside Animus is doing Animus's job: queueing, launching, capping, recording, and (for N1) running background passes.

**Shape.** Start the supervisor in the agency, as designed. Move to Animus what turns out general once markets needs it too:

- `delegate` with `wait: false` returning a handle, its result delivered into the lead's next session start (as a card) and recorded as today;
- a network spend ledger at the top Home of a delegation tree, which every child's run reports into, with a cap that binds the whole tree;
- an `animus host` process that runs background passes and the queue for the Homes registered to it, so N1's passes need no TUI.

**Probe P3.** Two `delegate` calls in one turn: do they run at once?

### N7. Cross-agency reads

**Needs.** The Connections desk reads across People, Ties, Groups, Culture and Chronicle for contradictions and links; the lead reads its desks' held claims, not only their returned text.

**Today.** Designed as Primitive 2 of `~/Source/.agents/memory/wiki/animus-three-primitives.md` (an `agency:` scope on `search_memory` and `read_memory`, lock-free read of a child's store, citations like `[ties:c42.0]`); not built.

**Shape.** As designed. Until it exists, desks also write their conclusions to files the Connections desk reads, which works but loses the claims' receipts and status.

### N8. Settling disputes without the person, within a domain

**Needs.** Research produces rival explanations constantly. Most should be settled by evidence: a scored hypothesis, a later observation, a recheck.

**Today.** A dispute is settled by the person; the agent's own words never replace (`gate.ts` rule 6).

**Gap.** That rule is right for what the person believes and decides. Applied to a desk's inferences about a community, it makes Luke the referee of hundreds of small factual disputes.

**Shape.** Keep the person as the only settler of disputes about the person and their decisions. Let a dispute between two source-backed or scored claims be settled by an actor with authority over that domain (the lead, for its desks), only on new evidence of the kinds N2 and N3 add (a later observation of the same series, a scored hypothesis), with the settlement recorded and reversible by the person.

### N9. Privacy as its own property, not a seal

**Needs.** Community messages and inferences about people stay on this machine and out of git, while the desks still inherit the lead's specialists and skills.

**Today.** The `animus` launcher sends text to OpenAI for embeddings when a key is present, except in a sealed folder (`scripts/animus.ts:162-183`). A sealed folder also gets nothing from the agencies above it: no inherited skills or agents (`README.md`, quickstart).

**Gap.** Keeping text local costs the whole inheritance chain. A desk under a sealed `research/` loses the reader, contrarian, quant and recheck bundles it is meant to use.

**Shape.** A `data: local` (or `residency: local`) setting in `agency.yaml`, separate from `sealed`: local embeddings, no model-written content in tracked files, the structure fence refusing writes of passages or pages to tracked paths; inheritance unchanged.

### N10. Seeing the network

**Needs.** Luke can see what is running, what each desk holds, its open threads and hypotheses, its calibration, and spend, without reading Homes by hand.

**Today.** `/animus agency [name]` shows an agency's chain and its specialists' track records; the companion app shows one Home's state; the board is per Movement inside one lead session.

**Shape.** `/animus agency` and the app gain the tree view across child agencies: per desk, runs, held claims, open threads, hypotheses by status, calibration, spend against cap. Built on N3, N6 and N7.

## 4. What stays in the agency

Not Animus's to own:

- the case file, detectors and as-of rendering (Discord and Postgres specifics);
- the desks' charters, the specialists' bundles and the research method;
- the supervisor, until markets needs the same thing and its general part moves (N6).

## 5. Order

The needs are not equally urgent. For the network's slices (`community-research-network.md` section 6):

| Slice | Needs before it can be built well |
|---|---|
| 1. Case file | None. The choice of stable or dated paths (N2) is made here with the probe's answers. |
| 2. Ties desk, backtested | N3 (hypotheses and scoring) and N4 (a fresh Home per backtest); P1 for whether the desk holds claims itself |
| 3. Supervisor, lead, desks | N1, N6 (or the supervisor carrying them), N8, N9 |
| 4. Connections desk | N7 |

N2's series and N3's hypotheses are the two that change Animus's model of knowledge; the rest change where and when it runs. Markets needs N1, N2, N3, N4, N6 and N7 in the same form, so these are worth designing once, in Animus.

## 6. Probes to run first

No model spend beyond a few cheap `delegate` runs; each answers a question this page marks inferred.

| Probe | Question | Settles |
|---|---|---|
| P1 | Can a `delegate` child hold a claim on a file it read, and can a later child find that reading? | N1 |
| P2 | What happens when a dated sheet's figure changes, and when a stable sheet is rewritten? | N2 |
| P3 | Do two `delegate` calls in one turn run at once? | N6 |
| P4 | How does a Home behave with a few thousand claims and a few hundred entities (gate time, card size, entity sync)? | N3, N5 |
