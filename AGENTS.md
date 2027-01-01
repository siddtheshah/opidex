# Agent protocol

Rules for agents working in `opidex`.

## Operating rules

- **Branches**: `next-release` is the primary development branch, and agents share it. `main` is the default branch and holds the stable version. Changes reach it only through a reviewed merge from `next-release`. If your session assigns you a different branch, use that one.
- **Tasks**: claim one item in [`TASKLIST.md`](TASKLIST.md), then deliver it in two commits.
  1. Claim: change the item to `- [ ] [Claimed: <Agent> | Deadline: <YYYY-MM-DDTHH:MM:SSZ>] ...` and push at once, with no code changes.
  2. Complete: push the work with the item changed to `- [x] [Completed: <Agent>] ...`.
- **Verification**: `npm test` and `npm run typecheck` must pass before the completion commit. Run `npm run test:e2e` as well when the web app changes. CI repeats all of these, so fix a red run on `next-release` before starting new work. See [`skills/opidex-testing/SKILL.md`](skills/opidex-testing/SKILL.md).
- **Failures**: never hide an error to make a check pass. Reject invalid input where it enters.
- **Decisions**: record changes to the trust model, stored data or chain choice as an [ADR](contracts/opidex/adrs/README.md).

## Terms

Use these words the same way in code, docs and the app.

- **Profile**: an Opidex record on-chain. A registered profile has a handle. Business and email profiles exist before anyone claims them. Reviews always belong to a profile, never to an account.
- **Account**: an email account, and nothing else. Its name, such as `alex@example.com`, is an **email**.
- **Address**: an on-chain address, and nothing else. A **wallet** is the software that holds its keys.

Names that belong to a library stay as they are, such as viem's `account` option.

## Product invariants

A change that breaks one of these needs a new ADR first.

- Reviews are negative only. Add no star ratings or seller-paid placement. Ranking will enforce this, not the contract ([ADR 0003](contracts/opidex/adrs/0003-negative-only-through-ranking.md)).
- One payment allows one review, enforced by the contract.
- Nobody can edit or delete a review, including the host.
- Raw transaction IDs and customer details never go on-chain, on Arweave or into logs.
- Mocked payments are always labeled as mocked.
- Volumes in different currencies are never added together.

## Autonomous code workflows (`.code-skills/`)

The `task-execution`, `code-review` and `auto-refactor` workflows are a git submodule. Use them by default for non-trivial work.

- **Entrypoint**: follow [`.code-skills/ENTRYPOINT.md`](.code-skills/ENTRYPOINT.md) and [`.code-skills/workflows/REGISTRY.md`](.code-skills/workflows/REGISTRY.md).
- **Ownership**: whoever owns a `TASKLIST.md` item runs the full `task-execution` workflow for it, including the independent review.
- **Configuration**: load [`.code-skills/config.yaml`](.code-skills/config.yaml) with these overrides. Leave the submodule itself unmodified.
  - `context.adr_paths`: `contracts/opidex/adrs`
  - `context.doc_paths`: `README.md`, `INSTALL.md`, `ISSUES.md`
  - `auto_refactor.exclude_path_patterns`: also exclude `.code-skills/*`, `packages/*/src/generated/*` and `contracts/opidex/src/generated/*`
