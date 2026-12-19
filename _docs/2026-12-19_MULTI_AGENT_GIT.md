# Multi-agent git: isolation, integration, and the jj question

2026-12-19 - survey of current best practice for multiple coding agents working
one local repo, mapped against what this repo already enforces, plus the
Jujutsu (jj) evaluation. Triggered by the deploy-roster-heal integration
where foreign mid-flight work in `client/src/game/deployables.ts` blocked a
merge into master and forced a backup/stash/pop dance.

Sources for the external claims: Claude Code worktree docs
(code.claude.com/docs/en/worktrees), parallelcode.app "Multiple AI Agents One
Repo", codeharness.kuckit.dev "Git Worktrees for Multiple Coding Agents",
oleg.is/blog/git-worktrees-coding-agents, kashanhaider.com
claude-code-parallel-agents-worktrees, nimbalyst.com git-worktrees guide,
mokevnin.github.io agentic-coding-design-patterns. Internal claims cite this
repo's own tooling and today's integration as evidence.

## 1. What the literature agrees on

**Worktrees isolate files - nothing else.** One worktree + one branch per
agent is table stakes, not a solution. A worktree gives each agent its own
directory, index, and HEAD; it does NOT isolate ports, databases, dev
servers, machine-local runtime state, or - critically - semantic overlap.
Two branches can merge cleanly and still break at runtime because they
changed the same behavior from opposite ends. This repo's AGENTS.md says
exactly this already ("A worktree isolates files and the git index, not
ports, dev servers, databases, or other machine-local runtime state") -
the literature converges on the same sentence.

**Work collisions, not file collisions, are the real failure mode.** The
kashanhaider.com postmortem (four parallel sessions, 2026-11) is the
canonical writeup: a merge dropped a feature, work was parked as an orphan
patch, feedback was implemented twice, fixes sat unmerged and "seemed to
vanish". None of it was a file collision. The fixes were organizational:
a claim board (who owns what area), one worktree+port per session recorded
on the board, ONE merge lock held by an integrator, "done" means merged
and visible on the integration build (not finished on a branch), commit
only your own files, never discard work you didn't make.

**Task boundaries must survive contact with other branches.** "Implement
X" is not an agent task; the assignment needs five fields: branch name and
parent commit, owned files/modules, interfaces it may change, the commands
that prove it works, and what must land before it. The prove-it commands
matter because agents report success from their own worktree while the
combined product fails.

**Prefer sequential work when there is a dependency.** Parallelism does
not make an unclear task clearer. Stacked work should branch off the first
branch once committed, not run concurrently off master.

**Review throughput caps parallelism.** Limit concurrent tasks to what can
actually be reviewed while context is fresh; finished branches
accumulating means stop dispatching.

## 2. What this repo already enforces (mapped)

| Literature recommendation | Repo mechanism |
|---|---|
| One worktree+branch per agent | `_tools/agentwt.mjs create <slug>` - sibling dirs under `<repo>_worktrees/`, branch `agent/<slug>` |
| Index/staging race prevention | `_tools/git-safe.mjs` - private index per commit, repo-wide write serialization, compare-and-swap branch update |
| Commit discipline enforcement | `.githooks/pre-commit` - raw non-interactive commits rejected, 50-line floor, scope/grab-bag gate, lint ratchet |
| Never discard others' work | AGENTS.md foreign-work rule + today's backup/stash/pop protocol (see sec.4) |
| "Done means merged" | "A worktree branch is the handoff artifact. Integrate finished branches one at a time in the primary checkout" |
| Merge serialization | implicit in "one at a time ... rerun checks after updating each branch" |
| Port isolation | documented non-isolation + ghost-port reaping (`_tools/e2e/env.ts` tcpFree/udpFree probing, down() kills by port) |
| Shared dependency mutation | "change dependencies only in the primary checkout" |

Genuinely missing vs the literature:

1. **No claim board.** Nothing records which agent owns which area RIGHT
   NOW. Ownership is discovered by collision (a dirty file, a merge
   conflict) instead of declared in advance. A trivial version: a
   checked-in or well-known file (`_scratch/claims.md` or similar) agents
   append to at task start with slug + area + worktree, prune at finish.
   Cost: one append per agent per task. Value: foreign-work surprises
   become visible BEFORE the merge, not during it.

2. **No designated integrator.** Any agent may merge into master, and the
   literature's postmortems are unanimous that this is where features get
   dropped. Our mitigations (one-at-a-time integration, rerun checks) are
   procedural, not enforced. A merge lock file with holder identity would
   be the cheap enforcement; whether the friction is worth it at current
   agent count is a judgment call - the failure mode is rare but
   expensive.

3. **Parent-commit pinning.** Task assignments don't record the base
   commit, so "branched from master" means different masters for
   long-running tasks. agentwt.mjs could stamp the base sha into a
   worktree metadata file at creation - one line, real reproducibility.

## 3. Today's incident as the worked example

The deploy-roster-heal integration hit the textbook shape:

- Foreign agent mid-flight on a claim-refund feature spanning 15+ files.
- Merge into master aborted: dirty `deployables.ts` would be overwritten.
- Resolution that lost nothing: (1) full dirty-state backup to
  `_scratch/foreign_backup/` (819-line patch + file copies) BEFORE any
  git mutation; (2) `git stash push -- <only the overlapping file>` -
  pathspec stash, not a blanket one, so the other 14 files never moved;
  (3) merge, resolving pure version-stamp conflicts to master and
  changelog prepend-conflicts as union; (4) `git stash pop`; (5) verify
  the restored foreign diff is byte-shape-identical to the backup
  (26 insertions / 12 deletions, same stat before and after).

The protocol is sound but entirely manual. Steps 1 and 5 are the ones an
agent will skip under pressure; they are exactly the two that matter.

## 4. The jj (Jujutsu) evaluation

Question posed: would jj help or hinder a multi-agent fleet on this repo.

### Where jj structurally dissolves real pain

1. **No index = no staging race.** The entire git-safe private-index /
   mutex / compare-and-swap machinery exists because git's shared index
   lets one agent stage another's bytes. jj has no staging area: the
   working copy IS a commit, snapshotted on every command. The bug class
   does not exist.

2. **Merges never abort on dirty state.** Today's blocker cannot occur:
   jj records conflicts as data inside commits rather than refusing the
   operation, and there is no stash command because nothing ever needs
   stashing. Foreign mid-flight work is simply a commit, unmolested.

3. **The operation log is the real "no work lost" guarantee.** Every
   mutation by every agent is in a shared, undoable op log (`jj op undo`).
   Strictly stronger than patch-copy backups, and automatic rather than a
   discipline.

4. Descendants auto-rebase - agent branches staying current with a
   moving master is default behavior instead of integration rounds.

### Where jj hinders today

1. **The entire enforcement layer is git-shaped.** git-safe, agentwt,
   pre-commit hooks (which read the index for size/scope gates),
   rootcheck, CI, gh. jj workspaces exist, but the hooks ARE the
   enforcement - a half-ported guardrail is worse than none.

2. **Agent fluency asymmetry is the killer.** Coding agents have vastly
   deeper git training data than jj. The setup works because agents
   follow the protocol reliably; jj's model (revsets, change ids,
   invisible working-copy commits) is exactly what agents hallucinate
   confidently. Fleet-wide error rates rise against unfamiliar failure
   modes.

3. **Automatic snapshotting cuts both ways.** Foreign dirty state
   silently becomes commit content on every jj invocation. "Uncommitted
   foreign work" stops being a visible, inspectable state - which is
   precisely the signal used today to decide not to merge over it.

4. **Colocated mode is a trap.** Mixed git/jj operation on the same
   objects is the worst of both worlds, and jj's own docs warn about it.

### Verdict

jj solves the right problems - its design reads like it was built for
this use case. But it helps a fleet whose agents are jj-fluent and
hinders one whose agents and guardrails are git-native. Correct move if
tempted: one agent, one disposable jj workspace on a COPY of the repo,
a week of normal work, count how often the agent reaches for git-shaped
instincts. That measurement beats any analysis.

## 5. Cheap improvements ranked by value/cost

1. **Claim board** - append-only file, one line per active task
   (slug/area/worktree/started). Highest value per cost in the whole
   gap list: converts collision-discovery into advance visibility.
2. **agentwt stamps base sha** into worktree metadata at creation.
3. **Codify today's backup/stash/pop protocol** as a
   `_tools/mergeguard.mjs` or an AGENTS.md procedure block - the backup
   and verify steps especially, since those are the ones agents skip.
4. Merge lock: defer. Rare failure, real friction, current agent count
   does not obviously justify it.
5. jj pilot: only if the curiosity persists; measure, don't migrate.
