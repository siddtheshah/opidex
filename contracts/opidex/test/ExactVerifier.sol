// SPDX-License-Identifier: GPL-3.0-only
pragma solidity 0.8.36;

/// @notice Accepts exactly one "proof" for each set of public inputs. It lets the contract tests see what Opidex asks its
///         verifier. The localnet tests use the real one.
contract ExactVerifier {
    error Rejected();

    function verify(bytes calldata proof, bytes32[] calldata publicInputs) external pure returns (bool) {
        // Real verifiers fail in both of these ways.
        if (proof.length != 32) revert Rejected();
        return bytes32(proof) == keccak256(abi.encodePacked(publicInputs));
    }
}
