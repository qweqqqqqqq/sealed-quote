// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984Receiver} from "@openzeppelin/confidential-contracts/interfaces/IERC7984Receiver.sol";

/// @title SealedQuote
/// @notice Procurement with sealed quotes. The budget, every quote and the final payment stay encrypted.
/// Only the winning supplier's identity is made public.
contract SealedQuote is ZamaMultiChainConfig, IERC7984Receiver {
    enum Status {
        None,
        Open,
        Revealing,
        Awarded,
        Delivered,
        Disputed,
        Settled,
        Refunded
    }

    struct Terms {
        address arbiter;
        uint40 quoteDeadline;
        uint40 deliveryWindow;
        uint40 reviewWindow;
        string title;
        string details;
    }

    struct Request {
        address buyer;
        address arbiter;
        address winner;
        uint40 quoteDeadline;
        uint40 deliveryWindow;
        uint40 reviewWindow;
        /// @dev Deadline of the current step once the request is awarded.
        uint40 stepDeadline;
        Status status;
        euint64 budget;
        euint64 bestPrice;
        euint8 bestIndex;
        string title;
        string details;
        string deliveryNote;
    }

    uint256 public constant MAX_QUOTES = 32;
    uint40 public constant REVEAL_WINDOW = 7 days;
    uint40 public constant ARBITRATION_WINDOW = 30 days;
    uint40 public constant MAX_WINDOW = 365 days;

    IERC7984 public immutable token;
    uint256 public requestCount;

    mapping(uint256 id => Request) private _requests;
    mapping(uint256 id => address[]) private _suppliers;
    mapping(uint256 id => mapping(address supplier => euint64)) private _quotes;

    event RequestCreated(uint256 indexed id, address indexed buyer, string title, uint40 quoteDeadline);
    event QuoteSubmitted(uint256 indexed id, address indexed supplier, uint256 index);
    event RevealRequested(uint256 indexed id, bytes32 winnerHandle);
    event Awarded(uint256 indexed id, address indexed winner);
    event Delivered(uint256 indexed id, string note);
    event Disputed(uint256 indexed id);
    event Settled(uint256 indexed id, address indexed supplier);
    event Refunded(uint256 indexed id);

    error OnlyToken();
    error InvalidTerms();
    error WrongStatus(Status current);
    error NotAuthorized();
    error TooEarly();
    error TooLate();
    error AlreadyQuoted();
    error QuotesFull();
    error InvalidWinner();

    constructor(IERC7984 token_) {
        token = token_;
    }

    /// @notice Opens a request. Called by the token when a buyer funds it with `confidentialTransferAndCall`.
    /// @param data ABI-encoded {Terms}.
    function onConfidentialTransferReceived(
        address,
        address from,
        euint64 amount,
        bytes calldata data
    ) external returns (ebool accepted) {
        if (msg.sender != address(token)) revert OnlyToken();
        Terms memory t = abi.decode(data, (Terms));
        if (
            t.arbiter == address(0) ||
            t.arbiter == from ||
            t.quoteDeadline <= block.timestamp ||
            t.quoteDeadline > block.timestamp + MAX_WINDOW ||
            t.deliveryWindow == 0 ||
            t.deliveryWindow > MAX_WINDOW ||
            t.reviewWindow == 0 ||
            t.reviewWindow > MAX_WINDOW ||
            bytes(t.title).length == 0
        ) revert InvalidTerms();

        uint256 id = ++requestCount;
        Request storage r = _requests[id];
        r.buyer = from;
        r.arbiter = t.arbiter;
        r.quoteDeadline = t.quoteDeadline;
        r.deliveryWindow = t.deliveryWindow;
        r.reviewWindow = t.reviewWindow;
        r.status = Status.Open;
        r.title = t.title;
        r.details = t.details;
        r.budget = amount;
        r.bestPrice = FHE.asEuint64(type(uint64).max);
        r.bestIndex = FHE.asEuint8(0);
        FHE.allowThis(r.budget);
        FHE.allow(r.budget, from);
        FHE.allowThis(r.bestPrice);
        FHE.allowThis(r.bestIndex);
        emit RequestCreated(id, from, t.title, t.quoteDeadline);

        accepted = FHE.asEbool(true);
        FHE.allowTransient(accepted, msg.sender);
    }

    /// @notice Submits one final encrypted quote. A zero or over-budget quote is accepted but can never win,
    /// so nobody can probe the budget from a revert. The earliest quote wins a tie.
    function submitQuote(uint256 id, externalEuint64 encryptedPrice, bytes calldata inputProof) external {
        Request storage r = _requests[id];
        if (r.status != Status.Open) revert WrongStatus(r.status);
        if (block.timestamp >= r.quoteDeadline) revert TooLate();
        if (msg.sender == r.buyer || msg.sender == r.arbiter) revert NotAuthorized();
        if (FHE.isInitialized(_quotes[id][msg.sender])) revert AlreadyQuoted();
        address[] storage suppliers = _suppliers[id];
        if (suppliers.length == MAX_QUOTES) revert QuotesFull();

        euint64 price = FHE.fromExternal(encryptedPrice, inputProof);
        suppliers.push(msg.sender);
        _quotes[id][msg.sender] = price;
        FHE.allowThis(price);
        FHE.allow(price, msg.sender);

        ebool wins = FHE.and(
            FHE.and(FHE.gt(price, uint64(0)), FHE.le(price, r.budget)),
            FHE.lt(price, r.bestPrice)
        );
        r.bestPrice = FHE.select(wins, price, r.bestPrice);
        r.bestIndex = FHE.select(wins, FHE.asEuint8(uint8(suppliers.length)), r.bestIndex);
        FHE.allowThis(r.bestPrice);
        FHE.allowThis(r.bestIndex);
        emit QuoteSubmitted(id, msg.sender, suppliers.length);
    }

    /// @notice Closes quoting and makes only the winner's index publicly decryptable. Anyone can call it.
    function requestReveal(uint256 id) external {
        Request storage r = _requests[id];
        if (r.status != Status.Open) revert WrongStatus(r.status);
        if (block.timestamp < r.quoteDeadline) revert TooEarly();
        if (_suppliers[id].length == 0) {
            _refund(id, r);
            return;
        }
        r.status = Status.Revealing;
        r.stepDeadline = uint40(block.timestamp) + REVEAL_WINDOW;
        FHE.makePubliclyDecryptable(r.bestIndex);
        emit RevealRequested(id, FHE.toBytes32(r.bestIndex));
    }

    /// @notice Records the winner from a KMS-signed decryption. Index 0 means no quote fits the budget.
    function award(uint256 id, uint8 winnerIndex, bytes calldata decryptionProof) external {
        Request storage r = _requests[id];
        if (r.status != Status.Revealing) revert WrongStatus(r.status);
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(r.bestIndex);
        FHE.checkSignatures(handles, abi.encode(winnerIndex), decryptionProof);

        if (winnerIndex == 0) {
            _refund(id, r);
            return;
        }
        if (winnerIndex > _suppliers[id].length) revert InvalidWinner();
        r.winner = _suppliers[id][winnerIndex - 1];
        r.status = Status.Awarded;
        r.stepDeadline = uint40(block.timestamp) + r.deliveryWindow;
        FHE.allow(r.bestPrice, r.buyer);
        FHE.allow(r.bestPrice, r.winner);
        emit Awarded(id, r.winner);
    }

    function markDelivered(uint256 id, string calldata note) external {
        Request storage r = _requests[id];
        if (r.status != Status.Awarded) revert WrongStatus(r.status);
        if (msg.sender != r.winner) revert NotAuthorized();
        if (block.timestamp > r.stepDeadline) revert TooLate();
        r.status = Status.Delivered;
        r.deliveryNote = note;
        r.stepDeadline = uint40(block.timestamp) + r.reviewWindow;
        emit Delivered(id, note);
    }

    /// @notice Pays the supplier. The buyer can call it at any time after the award, and anyone can call it
    /// once the review window of a delivery has passed.
    function release(uint256 id) external {
        Request storage r = _requests[id];
        if (r.status != Status.Awarded && r.status != Status.Delivered) revert WrongStatus(r.status);
        if (msg.sender != r.buyer) {
            if (r.status != Status.Delivered) revert NotAuthorized();
            if (block.timestamp <= r.stepDeadline) revert TooEarly();
        }
        _settle(id, r, r.bestPrice);
    }

    /// @notice Returns the budget when no winner was proven in time or the supplier missed the delivery deadline.
    function reclaim(uint256 id) external {
        Request storage r = _requests[id];
        if (r.status != Status.Awarded && r.status != Status.Revealing) revert WrongStatus(r.status);
        if (msg.sender != r.buyer) revert NotAuthorized();
        if (block.timestamp <= r.stepDeadline) revert TooEarly();
        _refund(id, r);
    }

    function dispute(uint256 id) external {
        Request storage r = _requests[id];
        if (r.status != Status.Delivered) revert WrongStatus(r.status);
        if (msg.sender != r.buyer) revert NotAuthorized();
        if (block.timestamp > r.stepDeadline) revert TooLate();
        r.status = Status.Disputed;
        r.stepDeadline = uint40(block.timestamp) + ARBITRATION_WINDOW;
        emit Disputed(id);
    }

    /// @notice Settles a dispute. The arbiter decides without ever seeing the price.
    function resolve(uint256 id, bool paySupplier) external {
        Request storage r = _requests[id];
        if (r.status != Status.Disputed) revert WrongStatus(r.status);
        if (msg.sender != r.arbiter) revert NotAuthorized();
        if (block.timestamp > r.stepDeadline) revert TooLate();
        if (paySupplier) _settle(id, r, r.bestPrice);
        else _refund(id, r);
    }

    /// @notice Splits the price in half when the arbiter did not answer in time, so funds never get stuck.
    function splitExpiredDispute(uint256 id) external {
        Request storage r = _requests[id];
        if (r.status != Status.Disputed) revert WrongStatus(r.status);
        if (block.timestamp <= r.stepDeadline) revert TooEarly();
        _settle(id, r, FHE.div(r.bestPrice, uint64(2)));
    }

    function getRequest(uint256 id) external view returns (Request memory) {
        return _requests[id];
    }

    function getSuppliers(uint256 id) external view returns (address[] memory) {
        return _suppliers[id];
    }

    function getQuote(uint256 id, address supplier) external view returns (euint64) {
        return _quotes[id][supplier];
    }

    function _settle(uint256 id, Request storage r, euint64 payout) private {
        r.status = Status.Settled;
        euint64 change = FHE.sub(r.budget, payout);
        FHE.allowTransient(payout, address(token));
        FHE.allowTransient(change, address(token));
        token.confidentialTransfer(r.winner, payout);
        token.confidentialTransfer(r.buyer, change);
        emit Settled(id, r.winner);
    }

    function _refund(uint256 id, Request storage r) private {
        r.status = Status.Refunded;
        FHE.allowTransient(r.budget, address(token));
        token.confidentialTransfer(r.buyer, r.budget);
        emit Refunded(id);
    }
}
