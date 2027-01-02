---
name: opidex-testing
description: Run and write Opidex tests across the contract, protocol package, attestor, localnet and web app. Use when changing any of them, diagnosing a failing check, or verifying a task before completion.
---

# Opidex testing

## Which check to run

| Change | Command |
| --- | --- |
| Contract | `npm run contracts:build`, then `npm test --workspace=@opidex/contracts` |
| Payment records, hashing, review format | `npm test --workspace=@opidex/protocol` |
| Payment checks, relay, HTTP | `npm test --workspace=@opidex/attestor` |
| Email proof circuit | `npm run circuit:build`, then `npm test --workspace=@opidex/email-proof` and `npm run localnet:verify` |
| Client, localnet scripts, anything crossing packages | `npm run localnet:verify` |
| Web app | `npm run test:e2e` |
| Before a completion commit | `npm test` and `npm run typecheck` |

Contract, localnet and browser tests start their own chains on free or separate ports, so a running `localnet:setup` doesn't interfere.

## Rules

- Use `node:test` and `node:assert/strict`. Node runs the TypeScript directly, so avoid enums and constructor parameter properties.
- Test refusals by name. Contract tests assert the custom error, and attestor tests assert the `code`. A bare "it throws" can pass for the wrong reason.
- When adding a field to `ReviewTicket`, update `Opidex.sol`, its type hash, `ticketTypes` and the altered-field list in `opidex.test.ts` together.
- `packages/protocol/src/generated/abi.ts` is generated. A contract test fails if it is out of date.
- `npm run test:receipt-proof --workspace=@opidex/email-proof` makes complete receipt and refund proofs. It takes about six minutes and 3 GB of memory, so `npm test` and CI leave it out. Run it when the receipt circuits or their prover change.
- `packages/email-proof/src/generated` and `contracts/opidex/src/generated` come from the circuit. Commit both together, because the verifier accepts proofs from its own circuit only.
- A proof takes about 8 seconds. Test circuit refusals by running the circuit without proving, and keep full proofs for the localnet and browser tests.
- Never add a test-only bypass to the contract or attestor. Add a fixture or a `PaymentSource` instead.
