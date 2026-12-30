// SPDX-License-Identifier: GPL-3.0-only
pragma solidity 0.8.36;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

/// @title Opidex
/// @notice Records negative reviews backed by an attested payment. One payment allows one review.
/// @dev There is no owner, pause, upgrade, edit or delete path. The attestor is fixed at deployment.
///      The attestor vouches for payments and merchant names; it cannot write or remove reviews.
contract Opidex is EIP712 {
    enum ProofType {
        None,
        MockTransaction,
        StripeReceipt,
        OnChainPayment
    }

    /// @notice The normalized record that every payment source produces.
    struct Payment {
        bytes32 paymentKey;
        bytes32 entityId;
        address reviewer;
        uint128 amount;
        bytes3 currency;
        uint64 paidAt;
        ProofType proofType;
        uint64 expiresAt;
    }

    struct Entity {
        bytes32 id;
        string name;
        uint64 openedAt;
        uint64 reviewCount;
    }

    struct Review {
        bytes32 entityId;
        bytes32 paymentKey;
        address reviewer;
        uint64 paidAt;
        uint128 amount;
        bytes3 currency;
        ProofType proofType;
        uint64 submittedAt;
        bytes32 arweaveTxId;
        bytes32 contentHash;
    }

    bytes32 private constant PAYMENT_TYPEHASH = keccak256(
        "Payment(bytes32 paymentKey,bytes32 entityId,address reviewer,uint128 amount,bytes3 currency,uint64 paidAt,uint8 proofType,uint64 expiresAt)"
    );
    bytes32 private constant ENTITY_TYPEHASH = keccak256("EntityProfile(bytes32 entityId,string name)");

    address public immutable attestor;

    mapping(address account => string handle) public handleOf;
    mapping(bytes32 handleHash => address account) private _accountByHandle;
    mapping(bytes32 paymentKey => bool used) public paymentUsed;
    /// @notice Reviewed volume in minor units. Currencies are never added together.
    mapping(bytes32 entityId => mapping(bytes3 currency => uint256 amount)) public reviewedVolume;

    mapping(bytes32 entityId => Entity) private _entities;
    bytes32[] private _entityIds;
    Review[] private _reviews;
    mapping(bytes32 entityId => uint256[] reviewIds) private _entityReviews;

    event AccountRegistered(address indexed account, string handle);
    event EntityOpened(bytes32 indexed entityId, string name);
    event ReviewSubmitted(
        uint256 indexed reviewId,
        bytes32 indexed entityId,
        address indexed reviewer,
        bytes32 paymentKey,
        bytes32 arweaveTxId,
        bytes32 contentHash
    );

    error InvalidAttestor();
    error InvalidHandle();
    error HandleTaken();
    error AlreadyRegistered();
    error NotRegistered();
    error InvalidEntity();
    error EntityExists();
    error UnknownEntity();
    error InvalidPayment();
    error InvalidContent();
    error WrongReviewer();
    error AttestationExpired();
    error InvalidAttestation();
    error PaymentAlreadyReviewed();

    constructor(address attestor_) EIP712("Opidex", "1") {
        if (attestor_ == address(0)) revert InvalidAttestor();
        attestor = attestor_;
    }

    /// @notice Registers the caller under a unique, permanent handle of 3-32 characters from a-z, 0-9 and _.
    function registerAccount(string calldata handle) external {
        if (bytes(handleOf[msg.sender]).length != 0) revert AlreadyRegistered();
        bytes calldata raw = bytes(handle);
        if (raw.length < 3 || raw.length > 32) revert InvalidHandle();
        for (uint256 i = 0; i < raw.length; ++i) {
            bytes1 c = raw[i];
            bool valid = (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c == "_";
            if (!valid) revert InvalidHandle();
        }
        bytes32 handleHash = keccak256(raw);
        if (_accountByHandle[handleHash] != address(0)) revert HandleTaken();

        _accountByHandle[handleHash] = msg.sender;
        handleOf[msg.sender] = handle;
        emit AccountRegistered(msg.sender, handle);
    }

    /// @notice Opens an unofficial profile. Anyone may pay for it; the attestor vouches for the merchant's name.
    function openEntity(bytes32 entityId, string calldata name, bytes calldata signature) external {
        if (entityId == bytes32(0) || bytes(name).length == 0 || bytes(name).length > 128) revert InvalidEntity();
        if (_entities[entityId].openedAt != 0) revert EntityExists();
        _requireAttested(keccak256(abi.encode(ENTITY_TYPEHASH, entityId, keccak256(bytes(name)))), signature);

        _entities[entityId] = Entity(entityId, name, uint64(block.timestamp), 0);
        _entityIds.push(entityId);
        emit EntityOpened(entityId, name);
    }

    /// @notice Spends an attested payment on one permanent review whose text is stored on Arweave.
    /// @param contentHash SHA-256 of the exact bytes stored at `arweaveTxId`.
    function submitReview(
        Payment calldata payment,
        bytes calldata signature,
        bytes32 arweaveTxId,
        bytes32 contentHash
    ) external returns (uint256 reviewId) {
        if (bytes(handleOf[msg.sender]).length == 0) revert NotRegistered();
        if (payment.reviewer != msg.sender) revert WrongReviewer();
        if (block.timestamp > payment.expiresAt) revert AttestationExpired();
        if (payment.paymentKey == bytes32(0) || payment.amount == 0 || payment.proofType == ProofType.None) {
            revert InvalidPayment();
        }
        if (arweaveTxId == bytes32(0) || contentHash == bytes32(0)) revert InvalidContent();
        if (paymentUsed[payment.paymentKey]) revert PaymentAlreadyReviewed();
        Entity storage entity = _entities[payment.entityId];
        if (entity.openedAt == 0) revert UnknownEntity();
        // Every field is a static type, so encoding the struct matches the EIP-712 field encoding.
        _requireAttested(keccak256(abi.encode(PAYMENT_TYPEHASH, payment)), signature);

        paymentUsed[payment.paymentKey] = true;
        entity.reviewCount += 1;
        reviewedVolume[payment.entityId][payment.currency] += payment.amount;
        reviewId = _reviews.length;
        _reviews.push(
            Review({
                entityId: payment.entityId,
                paymentKey: payment.paymentKey,
                reviewer: msg.sender,
                paidAt: payment.paidAt,
                amount: payment.amount,
                currency: payment.currency,
                proofType: payment.proofType,
                submittedAt: uint64(block.timestamp),
                arweaveTxId: arweaveTxId,
                contentHash: contentHash
            })
        );
        _entityReviews[payment.entityId].push(reviewId);
        emit ReviewSubmitted(
            reviewId, payment.entityId, msg.sender, payment.paymentKey, arweaveTxId, contentHash
        );
    }

    /// @notice Returns an entity. `openedAt` is zero when no profile exists.
    function getEntity(bytes32 entityId) external view returns (Entity memory) {
        return _entities[entityId];
    }

    function entityCount() external view returns (uint256) {
        return _entityIds.length;
    }

    /// @notice Lists profiles in the order they were opened.
    function listEntities(uint256 offset, uint256 limit) external view returns (Entity[] memory page) {
        uint256 size = _pageSize(_entityIds.length, offset, limit);
        page = new Entity[](size);
        for (uint256 i = 0; i < size; ++i) {
            page[i] = _entities[_entityIds[offset + i]];
        }
    }

    /// @notice Lists an entity's reviews, oldest first.
    function listReviews(bytes32 entityId, uint256 offset, uint256 limit) external view returns (Review[] memory page) {
        uint256[] storage ids = _entityReviews[entityId];
        uint256 size = _pageSize(ids.length, offset, limit);
        page = new Review[](size);
        for (uint256 i = 0; i < size; ++i) {
            page[i] = _reviews[ids[offset + i]];
        }
    }

    function _pageSize(uint256 total, uint256 offset, uint256 limit) private pure returns (uint256) {
        if (offset >= total) return 0;
        uint256 remaining = total - offset;
        return remaining < limit ? remaining : limit;
    }

    function _requireAttested(bytes32 structHash, bytes calldata signature) private view {
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(_hashTypedDataV4(structHash), signature);
        if (err != ECDSA.RecoverError.NoError || signer != attestor) revert InvalidAttestation();
    }
}
