# ADR 0001: Ethereum for records, Arweave for review text

## Status

Accepted, 2026-12-30. The project owner has since chosen Base as the primary network. The draft [ADR 0009](0009-chains-and-continuity.md) covers it and its mirrors.

## Context

Reviews must outlive any pressure on the host. The design notes left the chain open between Solana and an Ethereum L2, and proposed Arweave for text. Storing long text in contract storage is expensive on any EVM chain.

## Decision

- An Ethereum contract holds profiles, used payments and review records.
- Arweave holds the review text as a small JSON document.
- Each on-chain review stores the Arweave transaction ID and the SHA-256 hash of the exact bytes. Readers check the hash, so they don't have to trust a gateway.
- The contract has no owner, pause, upgrade, edit or delete function. Changing the rules means deploying a new contract that everyone can see.
- Anyone can register a profile, which belongs to an Ethereum address and has a unique, permanent handle.

The contract uses only standard EVM features, so it can run on mainnet or an L2 such as Base.

## Alternatives

- **Solana**: comfi already uses it, but the project owner chose Ethereum for Opidex.
- **Text in contract storage or event logs**: one system fewer, but higher cost, and logs are not guaranteed to stay available from every node.
- **IPFS**: content lasts only while somebody pins it.

## Consequences

- The host cannot remove illegal content or private information from either chain. The website needs its own narrow, logged hiding policy.
- An upload can succeed while the Ethereum transaction fails. That leaves unreferenced text on Arweave, which the site never displays.
- Fixing a contract bug means moving to a new contract and reading history from both.
