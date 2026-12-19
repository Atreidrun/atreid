// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

// Number of asset slots (USDG in slot 0, Stock Tokens after it). The circuits, the paramsHash layout
// and every price array use the same count: packages/circuits/lib/src/note.nr SLOTS and
// packages/veil/src/notes.ts SLOTS. Changing it means new circuits and new verifiers.
uint256 constant SLOTS = 32;

// Poseidon2 of 9 zero fields: the hash of an empty asset slot inside RiskEngine.paramsHash.
uint256 constant EMPTY_SLOT = 2419893423374495307749258505435579285055231624638393373416993277518721898100;
