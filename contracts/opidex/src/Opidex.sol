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
///      profile. It also signs reports of payments, the tickets to review them, and sales volumes. It cannot write or remove
///      reviews. The email verifier, its signing keys and the fee on volume are fixed at deployment too.
contract Opidex is EIP712 {
    enum ProofType {
        None,
        MockTransaction,
        StripeReceipt,
        OnChainPayment
    }

    /// @notice The right of whoever paid to review the payee once, as the attestor signs it.
    /// @dev `id` is the same for every report of one payment, and says nothing to outsiders. `amount` is rounded to one
    ///      significant digit. Only a profile that holds the email `payerId` can use the ticket, so it needs no expiry.
    struct ReviewTicket {
        bytes32 id;
        bytes32 reportId;
        bytes32 payerId;
        bytes32 payeeId;
        uint128 amount;
        bytes3 currency;
        ProofType proofType;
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

    /// @dev `amount` is rounded. The payment was made in the week that ended 60 days before `deadlineWeek * 7 days`.
    struct Review {
        bytes32 ticketId;
        address reviewer;
        uint32 deadlineWeek;
        bytes3 currency;
        ProofType proofType;
        uint128 amount;
        uint64 submittedAt;
        bytes32 arweaveTxId;
        bytes32 contentHash;
    }

    /// @notice What a claimant proves with a signed email.
    /// @dev `blindedEmail` hides the email behind a random value. `anchorBlock` is a recent block, see `claimCode`.
    struct EmailClaim {
        bytes32 emailId;
        uint64 claimNumber;
        uint64 anchorBlock;
        bytes32 blindedEmail;
    }

    /// @dev `owner` stays after the link expires, until someone claims the email again or reviews it.
    struct EmailLink {
        address owner;
        uint64 expiresAt;
        uint64 claimNumber;
    }

    /// @notice An email profile as returned by the view functions.
    /// @dev `owner` and `linkExpiresAt` are zero while the profile is unclaimed.
    struct EmailProfile {
        bytes32 id;
        uint64 openedAt;
        uint64 reviewCount;
        uint64 claimCount;
        address owner;
        uint64 linkExpiresAt;
    }

    /// @notice An email that a registered profile holds or has held.
    /// @dev The first `reviewCount` reviews of the email count for the profile. `linkExpiresAt` is zero if it no longer
    ///      holds the email.
    struct HeldEmail {
        bytes32 id;
        uint64 reviewCount;
        uint64 linkExpiresAt;
    }

    /// @notice The reviews and the sales volume of a profile in one currency and with one kind of proof.
    /// @dev Both amounts add up rounded payments in minor units, so `reviewed` compared with `volume` is the share of sales
    ///      that got a complaint. `volume` holds only what a fee was paid on. There is no score, so that the formula can
    ///      change. Currencies, and mocked and real payments, are never added together.
    struct Total {
        bytes3 currency;
        ProofType proofType;
        uint64 reviewCount;
        uint160 reviewed;
        uint256 volume;
    }

    /// @notice What the attestor signs about the sales of an email: all of them that the seller wants to count so far.
    /// @dev `amount` adds up rounded payments in minor units. `weiPerUnit` is the price of one minor unit for the fee.
    struct VolumeStatement {
        bytes32 emailId;
        bytes3 currency;
        ProofType proofType;
        uint128 amount;
        uint128 weiPerUnit;
        uint64 expiresAt;
    }

    enum ProfileKind {
        Business,
        Email,
        Registered
    }

    /// @notice A profile with reviews or paid volume, as returned by `listProfiles`.
    /// @dev `id` is the owner's address for a registered profile. `name` is the name of a business or the handle of a
    ///      registered profile. `holder` is the registered profile that holds an email now, and counts its totals too.
    struct IndexedProfile {
        bytes32 id;
        ProfileKind kind;
        string name;
        address holder;
        Total[] totals;
    }

    /// @dev `totalsWhenLeft` are the email's totals when the owner last lost it, in the same order as the email's own. Only
    ///      the reviews in them still count for the owner.
    struct Holding {
        bool known;
        Total[] totalsWhenLeft;
    }

    bytes32 private constant TICKET_TYPEHASH = keccak256(
        "ReviewTicket(bytes32 id,bytes32 reportId,bytes32 payerId,bytes32 payeeId,uint128 amount,bytes3 currency,uint8 proofType)"
    );
    bytes32 private constant ENTITY_TYPEHASH = keccak256("EntityProfile(bytes32 entityId,string name)");
    bytes32 private constant EMAIL_PROFILE_TYPEHASH = keccak256("EmailProfile(bytes32 emailId)");
    bytes32 private constant VOLUME_TYPEHASH = keccak256(
        "VolumeStatement(bytes32 emailId,bytes3 currency,uint8 proofType,uint128 amount,uint128 weiPerUnit,uint64 expiresAt)"
    );
    bytes32 private constant REPORT_TYPEHASH =
        keccak256("TransactionReport(bytes32 reportId,uint32 deadlineWeek,bool mocked,bytes sealedReport)");
    bytes32 private constant EMAIL_BINDING_TYPEHASH = keccak256("EmailBinding(bytes32 emailId,bytes32 blindedEmail)");

    /// @notice The length of every sealed report, so that its size says nothing about the payment.
    uint256 public constant SEALED_REPORT_BYTES = 336;

    /// @notice Where volume fees go. Nobody can spend them, so nobody gains from accepting fake volume.
    address public constant BURN_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    /// @notice How long a claimed email stays linked before its owner must prove control again.
    uint64 public constant EMAIL_LINK_LIFETIME = 365 days;

    address public immutable attestor;
    /// @notice The fee on volume, in hundredths of a percent. The same for everyone.
    uint16 public immutable volumeFeeBps;
    IEmailVerifier public immutable emailVerifier;
    /// @notice Root of a tree with the signing key of each mail domain. The proof shows that one of them was used, not which.
    bytes32 public immutable emailKeyRoot;
    /// @dev Names no chain and no contract, so that a signed record can be replayed on every chain of this environment.
    bytes32 private immutable _recordDomainSeparator;

    mapping(address owner => string handle) public handleOf;
    mapping(bytes32 handleHash => address owner) private _ownerByHandle;
    mapping(bytes32 ticketId => bool used) public ticketUsed;
    /// @dev Every profile with a review or paid volume. The first review adds a profile, so nobody can stay out.
    bytes32[] private _indexedIds;
    /// @dev Keyed by business, by email, and by the owner of a registered profile. Entries are never removed, and only the
    ///      volume of an owner can fall, when they lose an email.
    mapping(bytes32 profileId => Total[]) private _totals;

    /// @notice When reviews of a reported payment close: at `week * 7 days` after 1970. Zero if not reported.
    mapping(bytes32 reportId => uint32 week) public reportDeadlineWeek;

    mapping(bytes32 entityId => Profile) private _profiles;
    bytes32[] private _entityIds;
    mapping(bytes32 entityId => Review[]) private _reviews;
    bytes32[] private _emailIds;
    mapping(bytes32 emailId => EmailLink) private _emailLinks;
    /// @dev Every email that an owner has ever held, so that leaving one does not clear its reviews from the profile.
    mapping(address owner => bytes32[]) private _heldEmails;
    mapping(address owner => mapping(bytes32 emailId => Holding)) private _holdings;

    event ProfileRegistered(address indexed owner, string handle);
    event EntityOpened(bytes32 indexed entityId, string name);
    event ReviewSubmitted(
        bytes32 indexed entityId,
        address indexed reviewer,
        bytes32 indexed ticketId,
        bytes32 reportId,
        bytes32 arweaveTxId,
        bytes32 contentHash
    );
    event VolumeCounted(
        bytes32 indexed emailId, address indexed owner, bytes3 currency, ProofType proofType, uint256 volume, uint256 fee
    );
    event EmailProfileOpened(bytes32 indexed emailId);
    event EmailClaimed(bytes32 indexed emailId, address indexed owner, uint64 claimNumber, uint64 expiresAt);
    event EmailReleased(bytes32 indexed emailId, address indexed owner);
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
    error InvalidTicket();
    error InvalidContent();
    error NotReported();
    error ReviewsClosed();
    error PayerEmailNotHeld();
    error SelfReview();
    error InvalidAttestation();
    error PaymentAlreadyReviewed();
    error InvalidEmailProfile();
    error EmailProfileExists();
    error WrongClaimNumber();
    error ClaimCodeExpired();
    error InvalidEmailProof();
    error EmailNotClaimed();
    error WrongEmailOwner();
    error InvalidEnvironment();
    error InvalidReport();
    error InvalidVolumeFee();
    error InvalidVolume();
    error VolumeStatementExpired();
    error VolumeNotHigher();
    error WrongFee();
    error AlreadyReported();

    /// @param environmentSalt The same on every chain of one environment, and different for localnet, testnets and production.
    constructor(
        address attestor_,
        IEmailVerifier emailVerifier_,
        bytes32 emailKeyRoot_,
        bytes32 environmentSalt,
        uint16 volumeFeeBps_
    ) EIP712("Opidex", "1") {
        if (volumeFeeBps_ == 0 || volumeFeeBps_ > 10_000) revert InvalidVolumeFee();
        volumeFeeBps = volumeFeeBps_;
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

    /// @notice Spends the ticket of a reported payment on one permanent review whose text is stored on Arweave.
    /// @dev The caller's profile has to hold the email that paid, which takes a proof of control, and must not hold the
    ///      email that was paid.
    /// @param contentHash SHA-256 of the exact bytes stored at `arweaveTxId`.
    function submitReview(
        ReviewTicket calldata ticket,
        bytes calldata signature,
        bytes32 arweaveTxId,
        bytes32 contentHash
    ) external {
        if (ticket.id == bytes32(0) || !_isRounded(ticket.amount) || ticket.proofType == ProofType.None) {
            revert InvalidTicket();
        }
        if (arweaveTxId == bytes32(0) || contentHash == bytes32(0)) revert InvalidContent();
        // Every field is a static type, so encoding the struct matches the EIP-712 field encoding.
        _requireSignedByAttestor(_hashRecord(keccak256(abi.encode(TICKET_TYPEHASH, ticket))), signature);

        uint32 deadlineWeek = reportDeadlineWeek[ticket.reportId];
        if (deadlineWeek == 0) revert NotReported();
        if (block.timestamp >= uint256(deadlineWeek) * 7 days) revert ReviewsClosed();
        if (ticketUsed[ticket.id]) revert PaymentAlreadyReviewed();
        if (!_holds(msg.sender, ticket.payerId)) revert PayerEmailNotHeld();
        if (_holds(msg.sender, ticket.payeeId)) revert SelfReview();
        if (_profiles[ticket.payeeId].openedAt == 0) revert UnknownEntity();

        // Reviews that arrive after a link has expired do not count for its last owner.
        EmailLink storage link = _emailLinks[ticket.payeeId];
        if (link.owner != address(0) && !_isActive(link)) _endLink(ticket.payeeId);

        ticketUsed[ticket.id] = true;
        _addReviews(ticket.payeeId, ticket.currency, ticket.proofType, 1, ticket.amount);
        if (link.owner != address(0)) {
            _addReviews(_ownerId(link.owner), ticket.currency, ticket.proofType, 1, ticket.amount);
        }
        _reviews[ticket.payeeId].push(
            Review({
                ticketId: ticket.id,
                reviewer: msg.sender,
                deadlineWeek: deadlineWeek,
                currency: ticket.currency,
                proofType: ticket.proofType,
                amount: ticket.amount,
                submittedAt: uint64(block.timestamp),
                arweaveTxId: arweaveTxId,
                contentHash: contentHash
            })
        );
        emit ReviewSubmitted(ticket.payeeId, msg.sender, ticket.id, ticket.reportId, arweaveTxId, contentHash);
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
        _requireSignedByAttestor(_hashRecord(structHash), signature);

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
    function claimCode(bytes32 emailId, address owner, uint64 claimNumber, uint64 anchorBlock)
        public
        view
        returns (bytes32)
    {
        bytes32 anchor = blockhash(anchorBlock);
        if (anchor == bytes32(0)) revert ClaimCodeExpired();
        return keccak256(abi.encode(block.chainid, address(this), emailId, owner, claimNumber, anchor)) >> 8;
    }

    /// @notice Adds an email to the caller's registered profile, with all its reviews, and opens its profile if needed.
    /// @dev The caller has to be the owner. Otherwise anyone could add a badly reviewed email to someone else's profile.
    ///      A new proof of control replaces the current link, so whoever controls the email account can always end an old
    ///      claim. Reviews up to then still count for the profile that loses the email.
    /// @param signature The attestor's statement that `blindedEmail` and `emailId` belong to the same email account.
    /// @param proof Shows that a known mail provider signed an email from that account with this claim's code.
    function claimEmail(EmailClaim calldata claim, bytes calldata signature, bytes calldata proof) external {
        if (bytes(handleOf[msg.sender]).length == 0) revert NotRegistered();
        EmailLink storage link = _emailLinks[claim.emailId];
        if (claim.claimNumber != link.claimNumber + 1) revert WrongClaimNumber();
        bytes32 code = claimCode(claim.emailId, msg.sender, claim.claimNumber, claim.anchorBlock);
        _requireAttested(keccak256(abi.encode(EMAIL_BINDING_TYPEHASH, claim.emailId, claim.blindedEmail)), signature);
        _requireEmailProof(claim.blindedEmail, code, proof);

        if (_profiles[claim.emailId].openedAt == 0) _openEmailProfile(claim.emailId);
        if (link.owner != msg.sender) {
            if (link.owner != address(0)) _endLink(claim.emailId);
            _addEmailTotals(msg.sender, claim.emailId);
        }
        Holding storage holding = _holdings[msg.sender][claim.emailId];
        if (!holding.known) {
            holding.known = true;
            _heldEmails[msg.sender].push(claim.emailId);
        }
        uint64 expiresAt = uint64(block.timestamp) + EMAIL_LINK_LIFETIME;
        _emailLinks[claim.emailId] = EmailLink(msg.sender, expiresAt, claim.claimNumber);
        emit EmailClaimed(claim.emailId, msg.sender, claim.claimNumber, expiresAt);
    }

    /// @notice Takes an email off the caller's profile. Its reviews so far stay on both, and later ones count only for the email.
    function releaseEmail(bytes32 emailId) external {
        EmailLink storage link = _emailLinks[emailId];
        if (!_isActive(link)) revert EmailNotClaimed();
        if (link.owner != msg.sender) revert WrongEmailOwner();
        _endLink(emailId);
        emit EmailReleased(emailId, msg.sender);
    }

    /// @notice Counts the sales of an email towards the profile that holds it, for a fee on the part not counted yet.
    /// @dev Reviews count without this, so a seller who does not pay has complaints and no volume to compare them with.
    ///      The fee makes invented sales cost money that the seller cannot get back.
    function payForVolume(VolumeStatement calldata statement, bytes calldata signature) external payable {
        if (statement.proofType == ProofType.None || statement.weiPerUnit == 0) revert InvalidVolume();
        // Every field is a static type, so encoding the struct matches the EIP-712 field encoding.
        _requireAttested(keccak256(abi.encode(VOLUME_TYPEHASH, statement)), signature);
        if (block.timestamp >= statement.expiresAt) revert VolumeStatementExpired();
        if (!_holds(msg.sender, statement.emailId)) revert WrongEmailOwner();
        uint256 fee = volumeFee(statement);
        if (msg.value != fee) revert WrongFee();

        Total storage own = _totalOf(statement.emailId, statement.currency, statement.proofType);
        uint256 added = statement.amount - own.volume;
        own.volume = statement.amount;
        _totalOf(_ownerId(msg.sender), statement.currency, statement.proofType).volume += added;
        emit VolumeCounted(
            statement.emailId, msg.sender, statement.currency, statement.proofType, statement.amount, fee
        );
        (bool burned,) = BURN_ADDRESS.call{value: fee}("");
        if (!burned) revert WrongFee();
    }

    /// @notice The exact fee in wei for a statement. It covers only what the email's volume rises by.
    function volumeFee(VolumeStatement calldata statement) public view returns (uint256) {
        uint256 counted;
        Total[] storage totals = _totals[statement.emailId];
        for (uint256 i = 0; i < totals.length; ++i) {
            if (totals[i].currency == statement.currency && totals[i].proofType == statement.proofType) {
                counted = totals[i].volume;
            }
        }
        if (statement.amount <= counted) revert VolumeNotHigher();
        // Rounded up, so that no volume is free.
        return ((statement.amount - counted) * statement.weiPerUnit * volumeFeeBps + 9_999) / 10_000;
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
            profile.owner = link.owner;
            profile.linkExpiresAt = link.expiresAt;
        }
    }

    /// @notice Lists email profiles in the order they were opened.
    function listEmailProfiles(uint256 offset, uint256 limit) external view returns (EmailProfile[] memory page) {
        uint256 size = _pageSize(_emailIds.length, offset, limit);
        page = new EmailProfile[](size);
        for (uint256 i = 0; i < size; ++i) {
            page[i] = getEmailProfile(_emailIds[offset + i]);
        }
    }

    /// @notice Lists every email that a registered profile holds or has held, in the order of its first claims.
    /// @dev Together, their counted reviews are the reviews of the profile. No review appears twice.
    function listHeldEmails(address owner, uint256 offset, uint256 limit) external view returns (HeldEmail[] memory page) {
        bytes32[] storage held = _heldEmails[owner];
        uint256 size = _pageSize(held.length, offset, limit);
        page = new HeldEmail[](size);
        for (uint256 i = 0; i < size; ++i) {
            bytes32 emailId = held[offset + i];
            EmailLink storage link = _emailLinks[emailId];
            page[i] = HeldEmail({
                id: emailId,
                // An expired link that has not been ended has had no review since it expired.
                reviewCount: link.owner == owner
                    ? uint64(_reviews[emailId].length)
                    : _reviewCount(_holdings[owner][emailId].totalsWhenLeft),
                linkExpiresAt: link.owner == owner && _isActive(link) ? link.expiresAt : 0
            });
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

    /// @notice The number of profiles that `listProfiles` covers.
    function profileCount() external view returns (uint256) {
        return _indexedIds.length;
    }

    /// @notice Lists every profile that has a review or paid volume, with its totals, in the order of their first ones.
    /// @dev Read all pages at the same block. To show each profile once, leave out emails that have a `holder`.
    function listProfiles(uint256 offset, uint256 limit) external view returns (IndexedProfile[] memory page) {
        uint256 size = _pageSize(_indexedIds.length, offset, limit);
        page = new IndexedProfile[](size);
        for (uint256 i = 0; i < size; ++i) {
            bytes32 id = _indexedIds[offset + i];
            IndexedProfile memory item = page[i];
            item.id = id;
            item.totals = _totals[id];
            Profile storage profile = _profiles[id];
            if (profile.openedAt == 0) {
                item.kind = ProfileKind.Registered;
                item.name = handleOf[address(uint160(uint256(id)))];
                continue;
            }
            item.name = profile.name;
            if (bytes(item.name).length != 0) continue;
            item.kind = ProfileKind.Email;
            EmailLink storage link = _emailLinks[id];
            if (_isActive(link)) item.holder = link.owner;
        }
    }

    /// @dev The ID of a registered profile. Other IDs are hashes, so they never look like an address.
    function _ownerId(address owner) private pure returns (bytes32) {
        return bytes32(uint256(uint160(owner)));
    }

    /// @dev Finds or adds an entry, and adds the profile to the index with its first one. The number of entries is limited
    ///      by that of currencies.
    function _totalOf(bytes32 profileId, bytes3 currency, ProofType proofType) private returns (Total storage total) {
        Total[] storage totals = _totals[profileId];
        uint256 length = totals.length;
        for (uint256 i = 0; i < length; ++i) {
            total = totals[i];
            if (total.currency == currency && total.proofType == proofType) return total;
        }
        if (length == 0) _indexedIds.push(profileId);
        total = totals.push();
        total.currency = currency;
        total.proofType = proofType;
    }

    function _addReviews(bytes32 profileId, bytes3 currency, ProofType proofType, uint64 count, uint160 amount) private {
        Total storage total = _totalOf(profileId, currency, proofType);
        total.reviewCount += count;
        total.reviewed += amount;
    }

    /// @dev Adds an email's totals to a new owner's, except the reviews that count since they last held it.
    function _addEmailTotals(address owner, bytes32 emailId) private {
        Total[] storage totals = _totals[emailId];
        Total[] storage counted = _holdings[owner][emailId].totalsWhenLeft;
        for (uint256 i = 0; i < totals.length; ++i) {
            Total memory added = totals[i];
            if (i < counted.length) {
                added.reviewCount -= counted[i].reviewCount;
                added.reviewed -= counted[i].reviewed;
            }
            if (added.reviewCount == 0 && added.volume == 0) continue;
            _addReviews(_ownerId(owner), added.currency, added.proofType, added.reviewCount, added.reviewed);
            if (added.volume != 0) _totalOf(_ownerId(owner), added.currency, added.proofType).volume += added.volume;
        }
    }

    function _reviewCount(Total[] storage totals) private view returns (uint64 count) {
        for (uint256 i = 0; i < totals.length; ++i) {
            count += totals[i].reviewCount;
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

    /// @dev Fixes which reviews the last owner keeps, and takes the email's volume off them. Otherwise one fee would count
    ///      for every profile that the email passes through. The claim number stays, so an old email cannot be used again.
    function _endLink(bytes32 emailId) private {
        EmailLink storage link = _emailLinks[emailId];
        _holdings[link.owner][emailId].totalsWhenLeft = _totals[emailId];
        Total[] storage totals = _totals[emailId];
        for (uint256 i = 0; i < totals.length; ++i) {
            Total storage total = totals[i];
            if (total.volume == 0) continue;
            _totalOf(_ownerId(link.owner), total.currency, total.proofType).volume -= total.volume;
        }
        link.owner = address(0);
        link.expiresAt = 0;
    }

    function _holds(address owner, bytes32 emailId) private view returns (bool) {
        EmailLink storage link = _emailLinks[emailId];
        return link.owner == owner && _isActive(link);
    }

    /// @dev Whether only the first digit is not zero. Keeps an exact amount from being published by mistake.
    function _isRounded(uint128 amount) private pure returns (bool) {
        while (amount != 0 && amount % 10 == 0) amount /= 10;
        return amount != 0 && amount < 10;
    }

    function _isActive(EmailLink storage link) private view returns (bool) {
        return link.owner != address(0) && block.timestamp < link.expiresAt;
    }

    function _pageSize(uint256 total, uint256 offset, uint256 limit) private pure returns (uint256) {
        if (offset >= total) return 0;
        uint256 remaining = total - offset;
        return remaining < limit ? remaining : limit;
    }

    function _requireAttested(bytes32 structHash, bytes calldata signature) private view {
        _requireSignedByAttestor(_hashTypedDataV4(structHash), signature);
    }

    /// @dev For records that are valid on every chain of this environment.
    function _hashRecord(bytes32 structHash) private view returns (bytes32) {
        return MessageHashUtils.toTypedDataHash(_recordDomainSeparator, structHash);
    }

    function _requireSignedByAttestor(bytes32 digest, bytes calldata signature) private view {
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, signature);
        if (err != ECDSA.RecoverError.NoError || signer != attestor) revert InvalidAttestation();
    }
}
