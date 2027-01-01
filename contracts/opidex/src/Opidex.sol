// SPDX-License-Identifier: GPL-3.0-only
pragma solidity 0.8.36;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

/// @notice Checks a proof about a signed email. Generated from the circuit in packages/email-proof.
interface IEmailVerifier {
    function verify(bytes calldata proof, bytes32[] calldata publicInputs) external view returns (bool);
}

/// @title Opidex
/// @notice Records negative reviews backed by an attested payment. One payment allows one review.
/// @dev There is no owner, pause, upgrade, edit or delete path. The attestor is fixed at deployment.
///      The attestor vouches for payments and merchant names, and says which blinded email belongs to which email
///      profile. It also signs reports of payments. It cannot write or remove reviews. The email verifier and its
///      signing keys are fixed at deployment too.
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

    struct Profile {
        string name;
        uint64 openedAt;
    }

    /// @notice A profile as returned by the view functions.
    struct Entity {
        bytes32 id;
        string name;
        uint64 openedAt;
        uint64 reviewCount;
    }

    struct Review {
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

    /// @notice What a claimant proves with a signed email.
    /// @dev `blindedEmail` hides the email behind a random value. `anchorBlock` is a recent block, see `claimCode`.
    struct EmailClaim {
        bytes32 emailId;
        bytes32 commitment;
        uint64 claimNumber;
        uint64 anchorBlock;
        bytes32 blindedEmail;
    }

    struct EmailLink {
        bytes32 commitment;
        uint64 claimNumber;
        uint64 expiresAt;
        address publicOwner;
    }

    /// @notice An email profile as returned by the view functions.
    /// @dev `commitment`, `linkExpiresAt` and `publicOwner` are zero while the profile is unclaimed.
    struct EmailProfile {
        bytes32 id;
        uint64 openedAt;
        uint64 reviewCount;
        uint64 claimCount;
        bytes32 commitment;
        uint64 linkExpiresAt;
        address publicOwner;
    }

    bytes32 private constant PAYMENT_TYPEHASH = keccak256(
        "Payment(bytes32 paymentKey,bytes32 entityId,address reviewer,uint128 amount,bytes3 currency,uint64 paidAt,uint8 proofType,uint64 expiresAt)"
    );
    bytes32 private constant ENTITY_TYPEHASH = keccak256("EntityProfile(bytes32 entityId,string name)");
    bytes32 private constant EMAIL_PROFILE_TYPEHASH = keccak256("EmailProfile(bytes32 emailId)");
    bytes32 private constant REPORT_TYPEHASH =
        keccak256("TransactionReport(bytes32 reportId,uint32 deadlineWeek,bool mocked,bytes sealedReport)");
    bytes32 private constant EMAIL_BINDING_TYPEHASH = keccak256("EmailBinding(bytes32 emailId,bytes32 blindedEmail)");

    /// @notice The length of every sealed report, so that its size says nothing about the payment.
    uint256 public constant SEALED_REPORT_BYTES = 336;

    /// @notice How long a claimed email stays linked before its owner must prove control again.
    uint64 public constant EMAIL_LINK_LIFETIME = 365 days;

    address public immutable attestor;
    IEmailVerifier public immutable emailVerifier;
    /// @notice Root of a tree with the signing key of each mail domain. The proof shows that one of them was used, not which.
    bytes32 public immutable emailKeyRoot;
    /// @dev Names no chain and no contract, so that a signed record can be replayed on every chain of this environment.
    bytes32 private immutable _recordDomainSeparator;

    mapping(address owner => string handle) public handleOf;
    mapping(bytes32 handleHash => address owner) private _ownerByHandle;
    mapping(bytes32 paymentKey => bool used) public paymentUsed;
    /// @notice Reviewed volume in minor units. Currencies are never added together.
    mapping(bytes32 entityId => mapping(bytes3 currency => uint256 amount)) public reviewedVolume;

    /// @notice When reviews of a reported payment close: at `week * 7 days` after 1970. Zero if not reported.
    mapping(bytes32 reportId => uint32 week) public reportDeadlineWeek;

    mapping(bytes32 entityId => Profile) private _profiles;
    bytes32[] private _entityIds;
    mapping(bytes32 entityId => Review[]) private _reviews;
    bytes32[] private _emailIds;
    mapping(bytes32 emailId => EmailLink) private _emailLinks;

    event ProfileRegistered(address indexed owner, string handle);
    event EntityOpened(bytes32 indexed entityId, string name);
    event ReviewSubmitted(
        bytes32 indexed entityId,
        address indexed reviewer,
        bytes32 indexed paymentKey,
        bytes32 arweaveTxId,
        bytes32 contentHash
    );
    event EmailProfileOpened(bytes32 indexed emailId);
    event EmailClaimed(bytes32 indexed emailId, bytes32 commitment, uint64 claimNumber, uint64 expiresAt);
    event EmailReleased(bytes32 indexed emailId, uint64 claimNumber);
    event EmailLinkPublished(bytes32 indexed emailId, address indexed owner);
    /// @dev Holds the whole signed record, so anyone can replay it on another chain.
    event TransactionReported(
        bytes32 indexed reportId, uint32 indexed deadlineWeek, bool mocked, bytes sealedReport, bytes signature
    );

    error InvalidAttestor();
    error InvalidEmailVerifier();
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
    error InvalidEmailProfile();
    error EmailProfileExists();
    error InvalidEmailClaim();
    error WrongClaimNumber();
    error ClaimCodeExpired();
    error InvalidEmailProof();
    error EmailNotClaimed();
    error WrongEmailOwner();
    error InvalidEnvironment();
    error InvalidReport();
    error AlreadyReported();

    /// @param environmentSalt The same on every chain of one environment, and different for localnet, testnets and production.
    constructor(address attestor_, IEmailVerifier emailVerifier_, bytes32 emailKeyRoot_, bytes32 environmentSalt)
        EIP712("Opidex", "1")
    {
        if (attestor_ == address(0)) revert InvalidAttestor();
        if (address(emailVerifier_).code.length == 0 || emailKeyRoot_ == bytes32(0)) revert InvalidEmailVerifier();
        attestor = attestor_;
        emailVerifier = emailVerifier_;
        emailKeyRoot = emailKeyRoot_;
        if (environmentSalt == bytes32(0)) revert InvalidEnvironment();
        _recordDomainSeparator = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,bytes32 salt)"),
                keccak256("Opidex"),
                keccak256("1"),
                environmentSalt
            )
        );
    }

    /// @notice Registers a profile for the calling address under a unique, permanent handle of 3-32 characters from a-z, 0-9 and _.
    function registerProfile(string calldata handle) external {
        if (bytes(handleOf[msg.sender]).length != 0) revert AlreadyRegistered();
        bytes calldata raw = bytes(handle);
        if (raw.length < 3 || raw.length > 32) revert InvalidHandle();
        for (uint256 i = 0; i < raw.length; ++i) {
            bytes1 c = raw[i];
            bool valid = (c >= "a" && c <= "z") || (c >= "0" && c <= "9") || c == "_";
            if (!valid) revert InvalidHandle();
        }
        bytes32 handleHash = keccak256(raw);
        if (_ownerByHandle[handleHash] != address(0)) revert HandleTaken();

        _ownerByHandle[handleHash] = msg.sender;
        handleOf[msg.sender] = handle;
        emit ProfileRegistered(msg.sender, handle);
    }

    /// @notice Opens an unofficial profile. Anyone may pay for it; the attestor vouches for the merchant's name.
    function openEntity(bytes32 entityId, string calldata name, bytes calldata signature) external {
        if (entityId == bytes32(0) || bytes(name).length == 0 || bytes(name).length > 128) revert InvalidEntity();
        if (_profiles[entityId].openedAt != 0) revert EntityExists();
        _requireAttested(keccak256(abi.encode(ENTITY_TYPEHASH, entityId, keccak256(bytes(name)))), signature);

        _profiles[entityId] = Profile(name, uint64(block.timestamp));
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
    ) external {
        if (bytes(handleOf[msg.sender]).length == 0) revert NotRegistered();
        if (payment.reviewer != msg.sender) revert WrongReviewer();
        if (block.timestamp > payment.expiresAt) revert AttestationExpired();
        if (payment.paymentKey == bytes32(0) || payment.amount == 0 || payment.proofType == ProofType.None) {
            revert InvalidPayment();
        }
        if (arweaveTxId == bytes32(0) || contentHash == bytes32(0)) revert InvalidContent();
        if (paymentUsed[payment.paymentKey]) revert PaymentAlreadyReviewed();
        if (_profiles[payment.entityId].openedAt == 0) revert UnknownEntity();
        // Every field is a static type, so encoding the struct matches the EIP-712 field encoding.
        _requireAttested(keccak256(abi.encode(PAYMENT_TYPEHASH, payment)), signature);

        paymentUsed[payment.paymentKey] = true;
        reviewedVolume[payment.entityId][payment.currency] += payment.amount;
        _reviews[payment.entityId].push(
            Review({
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
        emit ReviewSubmitted(payment.entityId, msg.sender, payment.paymentKey, arweaveTxId, contentHash);
    }

    /// @notice Records that a payment happened, without showing who took part or how much was paid.
    /// @param reportId Hash of the sealed details and a secret that only the two sides and the attestor know.
    /// @param mocked Whether the payment is made up. This is the only thing shown about its source.
    /// @param sealedReport The details, encrypted so that either side can read them.
    /// @dev Anyone may send this, at any time. The attestor always gives the same report for the same payment, so the
    ///      second side to report it changes nothing.
    function reportTransaction(
        bytes32 reportId,
        uint32 deadlineWeek,
        bool mocked,
        bytes calldata sealedReport,
        bytes calldata signature
    ) external {
        if (reportId == bytes32(0) || deadlineWeek == 0 || sealedReport.length != SEALED_REPORT_BYTES) {
            revert InvalidReport();
        }
        if (reportDeadlineWeek[reportId] != 0) revert AlreadyReported();
        bytes32 structHash =
            keccak256(abi.encode(REPORT_TYPEHASH, reportId, deadlineWeek, mocked, keccak256(sealedReport)));
        _requireSignedByAttestor(MessageHashUtils.toTypedDataHash(_recordDomainSeparator, structHash), signature);

        reportDeadlineWeek[reportId] = deadlineWeek;
        emit TransactionReported(reportId, deadlineWeek, mocked, sealedReport, signature);
    }

    /// @notice Opens an unclaimed profile for an email account its creator may not control.
    /// @param emailId Keyed hash of the normalized email. The email itself never goes on-chain.
    /// @dev Anyone may send this, so a relay can keep the creator's address out of the transaction.
    function openEmailProfile(bytes32 emailId, bytes calldata signature) external {
        if (_profiles[emailId].openedAt != 0) revert EmailProfileExists();
        _requireAttested(keccak256(abi.encode(EMAIL_PROFILE_TYPEHASH, emailId)), signature);
        _openEmailProfile(emailId);
    }

    /// @notice The code that a claimant's email must have in its subject, as 62 hex digits after "Opidex claim ".
    /// @dev The block hash cannot be known in advance, so an email is useful only for about 256 blocks. That stops someone
    ///      with brief access to a mailbox from collecting emails for later. The code fits one proof field (248 bits).
    function claimCode(bytes32 emailId, bytes32 commitment, uint64 claimNumber, uint64 anchorBlock)
        public
        view
        returns (bytes32)
    {
        bytes32 anchor = blockhash(anchorBlock);
        if (anchor == bytes32(0)) revert ClaimCodeExpired();
        return keccak256(abi.encode(block.chainid, address(this), emailId, commitment, claimNumber, anchor)) >> 8;
    }

    /// @notice Links an email profile to a hidden owner address, opening the profile if needed.
    /// @dev The commitment is keccak256(emailId, ownerHash, releaseLock), where ownerHash is keccak256(owner, salt) and
    ///      releaseLock is keccak256(releaseKey). Anyone may send this. A new proof
    ///      of control replaces the current link, so whoever controls the email account can always end an old claim.
    /// @param signature The attestor's statement that `blindedEmail` and `emailId` belong to the same email account.
    /// @param proof Shows that a known mail provider signed an email from that account with this claim's code.
    function claimEmail(EmailClaim calldata claim, bytes calldata signature, bytes calldata proof) external {
        if (claim.commitment == bytes32(0)) revert InvalidEmailClaim();
        if (claim.claimNumber != _emailLinks[claim.emailId].claimNumber + 1) revert WrongClaimNumber();
        bytes32 code = claimCode(claim.emailId, claim.commitment, claim.claimNumber, claim.anchorBlock);
        _requireAttested(keccak256(abi.encode(EMAIL_BINDING_TYPEHASH, claim.emailId, claim.blindedEmail)), signature);
        _requireEmailProof(claim.blindedEmail, code, proof);

        if (_profiles[claim.emailId].openedAt == 0) _openEmailProfile(claim.emailId);
        uint64 expiresAt = uint64(block.timestamp) + EMAIL_LINK_LIFETIME;
        _emailLinks[claim.emailId] = EmailLink({
            commitment: claim.commitment,
            claimNumber: claim.claimNumber,
            expiresAt: expiresAt,
            publicOwner: address(0)
        });
        emit EmailClaimed(claim.emailId, claim.commitment, claim.claimNumber, expiresAt);
    }

    /// @notice Ends a link. The profile becomes unclaimed again and keeps its reviews.
    /// @param ownerHash keccak256(owner, salt). It hides the address, so a relay can send this.
    /// @param releaseKey Known only to the owner, even after they publish the link.
    function releaseEmail(bytes32 emailId, bytes32 ownerHash, bytes32 releaseKey) external {
        EmailLink storage link = _activeLink(emailId);
        if (_commitment(emailId, ownerHash, keccak256(abi.encode(releaseKey))) != link.commitment) revert WrongEmailOwner();
        uint64 claimNumber = link.claimNumber;
        // The number is kept, so an email from before the release cannot be used again.
        _emailLinks[emailId] = EmailLink(bytes32(0), claimNumber, 0, address(0));
        emit EmailReleased(emailId, claimNumber);
    }

    /// @notice Shows that the calling address owns this email profile, until the link ends. The event stays public forever.
    /// @param releaseLock Shown instead of the release key, so readers of this transaction cannot release the link.
    function publishEmailLink(bytes32 emailId, bytes32 salt, bytes32 releaseLock) external {
        if (bytes(handleOf[msg.sender]).length == 0) revert NotRegistered();
        EmailLink storage link = _activeLink(emailId);
        bytes32 ownerHash = keccak256(abi.encode(msg.sender, salt));
        if (_commitment(emailId, ownerHash, releaseLock) != link.commitment) revert WrongEmailOwner();
        link.publicOwner = msg.sender;
        emit EmailLinkPublished(emailId, msg.sender);
    }

    /// @notice Returns an email profile. `openedAt` is zero when no profile exists.
    function getEmailProfile(bytes32 emailId) public view returns (EmailProfile memory profile) {
        // Merchant profiles share the same storage, but are not email profiles.
        if (bytes(_profiles[emailId].name).length != 0) return profile;
        EmailLink storage link = _emailLinks[emailId];
        profile.id = emailId;
        profile.openedAt = _profiles[emailId].openedAt;
        profile.reviewCount = uint64(_reviews[emailId].length);
        profile.claimCount = link.claimNumber;
        if (_isActive(link)) {
            profile.commitment = link.commitment;
            profile.linkExpiresAt = link.expiresAt;
            profile.publicOwner = link.publicOwner;
        }
    }

    /// @notice Lists email profiles in the order they were opened, so owners can find their own links.
    function listEmailProfiles(uint256 offset, uint256 limit) external view returns (EmailProfile[] memory page) {
        uint256 size = _pageSize(_emailIds.length, offset, limit);
        page = new EmailProfile[](size);
        for (uint256 i = 0; i < size; ++i) {
            page[i] = getEmailProfile(_emailIds[offset + i]);
        }
    }

    /// @notice Returns an entity. `openedAt` is zero when no profile exists.
    function getEntity(bytes32 entityId) public view returns (Entity memory) {
        Profile storage profile = _profiles[entityId];
        return Entity(entityId, profile.name, profile.openedAt, uint64(_reviews[entityId].length));
    }

    /// @notice Lists profiles in the order they were opened.
    function listEntities(uint256 offset, uint256 limit) external view returns (Entity[] memory page) {
        uint256 size = _pageSize(_entityIds.length, offset, limit);
        page = new Entity[](size);
        for (uint256 i = 0; i < size; ++i) {
            page[i] = getEntity(_entityIds[offset + i]);
        }
    }

    /// @notice Lists an entity's reviews, oldest first.
    function listReviews(bytes32 entityId, uint256 offset, uint256 limit) external view returns (Review[] memory page) {
        Review[] storage reviews = _reviews[entityId];
        uint256 size = _pageSize(reviews.length, offset, limit);
        page = new Review[](size);
        for (uint256 i = 0; i < size; ++i) {
            page[i] = reviews[offset + i];
        }
    }

    function _openEmailProfile(bytes32 emailId) private {
        if (emailId == bytes32(0)) revert InvalidEmailProfile();
        _profiles[emailId].openedAt = uint64(block.timestamp);
        _emailIds.push(emailId);
        emit EmailProfileOpened(emailId);
    }

    function _requireEmailProof(bytes32 blindedEmail, bytes32 code, bytes calldata proof) private view {
        // The order is that of the circuit's public inputs.
        bytes32[] memory inputs = new bytes32[](3);
        inputs[0] = emailKeyRoot;
        inputs[1] = blindedEmail;
        inputs[2] = code;
        // The verifier reverts on most invalid proofs, with errors that mean nothing to a caller.
        try emailVerifier.verify(proof, inputs) returns (bool valid) {
            if (!valid) revert InvalidEmailProof();
        } catch {
            revert InvalidEmailProof();
        }
    }

    function _activeLink(bytes32 emailId) private view returns (EmailLink storage link) {
        link = _emailLinks[emailId];
        if (!_isActive(link)) revert EmailNotClaimed();
    }

    function _isActive(EmailLink storage link) private view returns (bool) {
        return link.commitment != bytes32(0) && block.timestamp < link.expiresAt;
    }

    function _commitment(bytes32 emailId, bytes32 ownerHash, bytes32 releaseLock) private pure returns (bytes32) {
        return keccak256(abi.encode(emailId, ownerHash, releaseLock));
    }

    function _pageSize(uint256 total, uint256 offset, uint256 limit) private pure returns (uint256) {
        if (offset >= total) return 0;
        uint256 remaining = total - offset;
        return remaining < limit ? remaining : limit;
    }

    function _requireAttested(bytes32 structHash, bytes calldata signature) private view {
        _requireSignedByAttestor(_hashTypedDataV4(structHash), signature);
    }

    function _requireSignedByAttestor(bytes32 digest, bytes calldata signature) private view {
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        if (err != ECDSA.RecoverError.NoError || signer != attestor) revert InvalidAttestation();
    }
}
