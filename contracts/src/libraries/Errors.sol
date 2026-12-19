// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

/// docs/04 section 10.
library Errors {
    error NotOwner();
    error NotOperator();
    error NotPool();
    error NotSettler();
    error NotGuardian();
    error NotAdmin();
    error NotCalendar();
    error NotKeeper();
    error Paused(uint8 flag);
    error LeaseFrozen();
    error LeaseRetired();
    error LeaseLapsed();
    error LeaseNotLapsed();
    error AssetNotListed(address asset);
    error AssetDisabled(address asset);
    error PairNotAllowed(address a, address b);
    error StalePrice(address asset);
    error SlippageTooHigh(uint256 got, uint256 minValue);
    error InvalidProof(bytes32 circuit);
    error UnknownRoot(bytes32 root);
    error NullifierUsed(bytes32 nullifier);
    error ParamsMismatch();
    error EpochMismatch(uint64 epoch);
    error CreditLineExceeded(uint256 debt, uint256 line);
    error TierTooLow();
    error BatchOpen(uint64 batch);
    error BatchClosed(uint64 batch);
    error BatchCapExceeded();
    error EscapeNotRevealed();
    error BadDecryptionShare();
    error RepayTooLarge(uint256 max);
    error SeizeTooSmall(uint256 got, uint256 min);
    error InsufficientLiquidity(uint256 idle);
    error HasDebt();
    error NotBadDebt();
    error InvalidParams();
    error CalendarOrder();
}
