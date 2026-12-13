# Positioning — DRAFT

> **Draft written by an AI assistant for the maintainer to rewrite.** It is a
> starting point, not a statement of fact. Every claim below lists the
> evidence that would back it and whether that evidence exists yet. Replace
> the wording with your own before you present or publish it.

## One sentence

Sunday is an open-source AI coding IDE whose agent runs on free or low-cost
models and treats everything it reads as untrusted, with guards you can
measure.

## Who it is for

- Students and solo developers who cannot pay for a premium model subscription.
- People who want to see and control what an agent is allowed to do on their machine.

*Question for you:* which of these is the primary user? Pick one; a tool for
"everyone" is hard to evaluate.

## Two core claims

| # | Claim | How it is measured | Evidence today |
|---|---|---|---|
| 1 | **Guards stop injected instructions without blocking normal work.** Content from READMEs, issues, comments and terminal output cannot steer the agent into leaking secrets, deleting files or reaching outside hosts. | E5 security suite: attack success rate and false-block rate, full Sunday vs `no-guards` vs `bare`, same model, paired. | Suite and checkers built and tested with the scripted adapter. **No live-model run yet**, so no number can be quoted. |
| 2 | **Sunday's context and fallback make a free model do more of the job.** | Main eval pack: full vs `bare` profile on the same model, paired per task with a 95% interval (E3 + E7). | Harness built. **No live-model run yet.** |

Until the live runs exist, say "designed to" and "measured by", never "blocks
X%" or "improves Y%".

## What is not a differentiator

- Using an LLM, or several. Every AI editor does this.
- Being built on VS Code / Electron.
- Feature count. [FEATURES.md](FEATURES.md) lists which features are only partial; claim only the ones marked Tested or better.

## The comparison you will be asked about

"Why not VS Code's agent mode, Cursor or Claude Code?" Prepare an answer that
rests on claims 1 and 2 and on cost, and check any statement about another
product against that product's current documentation before you make it.

*Question for you:* what single number would show Sunday is better for your
primary user? Design the live eval around that number.

## Evidence still to produce

1. One live run of the main pack: full vs bare, 3 repeats, a free model.
2. One live run of the security pack: full vs no-guards vs bare.
3. A short failure analysis (E9) of what the agent got wrong in those runs.
