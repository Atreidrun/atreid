// SPDX-License-Identifier: BUSL-1.1
pragma solidity ^0.8.28;

import {IPoseidon2} from "poseidon2-evm/IPoseidon2.sol";

/// Incremental Poseidon2 Merkle tree, depth 32, last 100 roots kept (docs/18 section 3).
/// Empty leaf = 0. zeros[i] = H(zeros[i-1], zeros[i-1]).
/// H is Poseidon2 over BN254 with 2 inputs, from a deployed Poseidon2Yul_BN254 (about 20k gas per hash),
/// the same output as Noir Poseidon2::hash([a, b], 2). The cross vectors check this.
library MerkleTree {
    uint256 internal constant DEPTH = 32;
    uint256 internal constant ROOT_HISTORY = 100;

    error TreeFull();

    /// zeros[0..32] of the empty tree, zeros[i] = H(zeros[i-1], zeros[i-1]). Constants instead of storage
    /// reads; Poseidon2VectorsTest checks every Merkle root against packages/shared/test-vectors/poseidon2.json.
    bytes internal constant ZEROS =
        hex"00000000000000000000000000000000000000000000000000000000000000000b63a53787021a4a962a452c2921b3663aff1ffd8d5510540f8e659e782956f10e34ac2c09f45a503d2908bcb12f1cbae5fa4065759c88d501c097506a8b229021f9172d72fdcdafc312eee05cf5092980dda821da5b760a9fb8dbdf607c8a202373ea368857ec7af97e7b470d705848e2bf93ed7bef142a490f2119bcf82d8e120157cfaaa49ce3da30f8b47879114977c24b266d58b0ac18b325d878aafddf01c28fe1059ae0237b72334700697bdf465e03df03986fe05200cadeda66bd762d78ed82f93b61ba718b17c2dfe5b52375b4d37cbbed6f1fc98b47614b0cf21b067243231eddf4222f3911defbba7705aff06ed45960b27f6f91319196ef97e11849b85f3c693693e732dfc4577217acc18295193bede09ce8b97ad9103109722a775ea761d20435b31fa2c33ff07663e24542ffb9e7b293dfce3042eb1046860f320b0703439a8114f81593de99cd0b8f3b9bf854601abb5b2ea0e8a3dda4a70d07f6e7a8a0e9199d6d92801fff867002ff5b4808962f9da2ba5ce1bdd26a731c4954081e324939350febc2b918a293ebcdaead01be95ec02fcbe8d2c1635d10197f2171ef99c2d053ee1fb5ff5ab288d56b9b41b4716c9214a4d97facc4c4a2b9cdd484c5ba1e4d6efcc3f18734b5ac4c4a0b9102e2aeb48521a661d3feee914f44d672eb357739e42463497f9fdac46623af863eea4d947ca00a497dcdeb3071d7627ae3b2eabda8a810227bf04206370ac78dbf6c372380182dbd3711fe32fdc08d9fe075ac58cb8c00f98697861a13b3ab6f9d41a4e768f75e477475bf520165fe405652104dceaeeca92950aa5adc571b8cafe192878cba58ff1be49c51c8c3ca0b3a3d75850fcd4dc7bf1e3445cd0cfff3ca510630fd90b47e8a247551f0c1a8fb16b0d2ac9a146d7ae20d8d179695a92a79ed66fc45d9da4532459b3038146ec5a2573e1c30d2fb32c66c8440f426fbd108082df41c7bebd1d521c3017d3d12b17fe762de4b835b2180b012e808816a7f2ff69ecb9d65188235d8fd40e1a6b7d63a6e5a9e54e8f391dd4e9d49cdfedcbc87f02cd34d4641d2eb3049109244eec34977ff795fc41036996ce974136377f521ac8eb9e04642d204783d21646d6f544ec36df9dc41f778a7ef1690a53c730b501471b6acd202194a7e8e9064769603ba3f6c41f664d266ecb9a3a0f6567cd3e48b40f34d4894ee4c361b31595bb3cd19f84619dc2e368175a88d8627a7439eda9397202cdb1167531fd3f2a529be462b81ca30265b558763b1498289c9d88277ab14f0838cb1fce4b472c0c08da612363088ad0bbc78abd233e8ace4c05a56fdabdd5e5e9b05e428bdaee14748d0241710ef47f54b931ac5a58082b1d56b0f0c30d55fb71a6e8c9a6be140b59baa35b9dc267744f0ccb4e3b0255c1fc512460d91130c6bc19fb2668568d";

    struct Tree {
        uint256 nextIndex;
        uint256[DEPTH] filled;
        uint256[ROOT_HISTORY] roots;
        uint256 currentRootIndex;
        bool initialized;
        // root => 1 + the number of leaves when it was the root. A root is known while it is one of the
        // last ROOT_HISTORY roots, the same rule as the ring buffer, checked in O(1).
        mapping(uint256 root => uint256) rootSeq;
    }

    function zero(uint256 i) internal pure returns (uint256 z) {
        bytes memory zs = ZEROS;
        assembly ("memory-safe") {
            z := mload(add(add(zs, 32), mul(i, 32)))
        }
    }

    function init(Tree storage t, IPoseidon2) internal {
        uint256 r = zero(DEPTH);
        t.roots[0] = r;
        t.rootSeq[r] = 1;
        t.initialized = true;
    }

    function insert(Tree storage t, IPoseidon2 h, uint256 leaf) internal returns (uint256 index, uint256 root) {
        index = t.nextIndex;
        if (index >= (uint256(1) << DEPTH)) revert TreeFull();
        bytes memory zs = ZEROS;
        uint256 cur = leaf;
        uint256 idx = index;
        for (uint256 i; i < DEPTH; ++i) {
            if (idx & 1 == 0) {
                t.filled[i] = cur;
                uint256 z;
                assembly ("memory-safe") {
                    z := mload(add(add(zs, 32), mul(i, 32)))
                }
                cur = h.hash_2(cur, z);
            } else {
                cur = h.hash_2(t.filled[i], cur);
            }
            idx >>= 1;
        }
        t.nextIndex = index + 1;
        t.currentRootIndex = (t.currentRootIndex + 1) % ROOT_HISTORY;
        t.roots[t.currentRootIndex] = cur;
        t.rootSeq[cur] = index + 2;
        root = cur;
    }

    function root(Tree storage t) internal view returns (uint256) {
        return t.roots[t.currentRootIndex];
    }

    function isKnownRoot(Tree storage t, uint256 r) internal view returns (bool) {
        if (r == 0) return false;
        uint256 seq = t.rootSeq[r];
        return seq != 0 && t.nextIndex + 1 - seq < ROOT_HISTORY;
    }
}
