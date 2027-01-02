use std::hash::sha256_compression;

// Keep this in step with src/receipt-inputs.ts. It makes the circuit just fit 2^21 gates.
global BLOCKS: u32 = 500;

/// Proves that hashing part of an email body with SHA-256 leads from one state to another. The text stays private.
/// It does not check the padding at the end, because other blocks that reach the signed hash cannot be found.
/// Only the join circuit uses `join_key`. It is here so that both have the same public values.
fn main(start: pub [u32; 8], join_key: pub Field, blocks: [[u32; 16]; BLOCKS], count: u32) -> pub [u32; 8] {
    assert(count <= BLOCKS, "Too many blocks");
    let mut state = start;
    for i in 0..BLOCKS {
        let next = sha256_compression(blocks[i], state);
        if i < count {
            state = next;
        }
    }
    state
}
