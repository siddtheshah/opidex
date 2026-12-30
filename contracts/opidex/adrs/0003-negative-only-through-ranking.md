# ADR 0003: Negative-only reviews are enforced by ranking

## Status

Accepted, 2026-12-30. The ranking protocol is still to be designed.

## Context

Opidex is for negative reviews, but the contract sees only a hash of the text. It cannot tell praise from a complaint.

## Decision

Ranking protocols built on top of the contract will enforce negative-only reviews. The contract and attestor accept any text backed by a valid payment.

## Alternatives

- **Checking text in the attestor**: stops praise before it is published, but gives the host a say over which reviews exist.
- **A declaration on-chain**: easy to add, but proves nothing about the text.

## Threats and limits

- Until ranking exists, praise can be published and counts as a complaint in totals.
- A seller could use up its own payments on praise. Ranking has to exclude it without hiding the record.

## Consequences

- The contract stays neutral, and anyone can compute a ranking from public data.
- Raw complaint counts are provisional until ranking rules apply.
