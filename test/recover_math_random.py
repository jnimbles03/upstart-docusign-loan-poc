#!/usr/bin/env python3
"""Recover V8 Math.random state from the truncated outputs this app returns.

The transition and the 64-wide cache are the ones in Node 22.23.4's V8
(12.4.254.21), deps/v8/src/base/utils/random-number-generator.h and
deps/v8/src/numbers/math-random.cc. Each observation is an inclusive range of
the 52-bit mantissa (state0 >> 12), which is all the loan responses reveal.
"""

import json
import sys

from z3 import (
    BitVec,
    BitVecVal,
    LShR,
    Or,
    Solver,
    UGE,
    ULE,
    sat,
    unknown,
)

MASK = (1 << 64) - 1


def xs(s0, s1):
    new_s0 = s1 & MASK
    n = s0 & MASK
    n ^= (n << 23) & MASK
    n ^= n >> 17
    n ^= new_s0
    n ^= new_s0 >> 26
    return new_s0, n & MASK


def _build_back():
    def apply(p0, p1):
        return xs(p0, p1)[1]

    columns = [apply(1 << c, 0) for c in range(64)]
    p_columns = [apply(0, 1 << c) for c in range(64)]
    rows = []
    aug = []
    for r in range(64):
        row = 0
        for c in range(64):
            if (columns[c] >> r) & 1:
                row |= 1 << c
        rows.append(row)
        aug.append(1 << r)
    used = set()
    for col in range(64):
        piv = next(r for r in range(64) if r not in used and (rows[r] >> col) & 1)
        used.add(piv)
        for r in range(64):
            if r != piv and (rows[r] >> col) & 1:
                rows[r] ^= rows[piv]
                aug[r] ^= aug[piv]
    inverse_rows = [0] * 64
    for r in range(64):
        inverse_rows[rows[r].bit_length() - 1] = aug[r]
    p_rows = []
    for r in range(64):
        row = 0
        for c in range(64):
            if (p_columns[c] >> r) & 1:
                row |= 1 << c
        p_rows.append(row)

    def mul(matrix_rows, value):
        out = 0
        for r in range(64):
            if (matrix_rows[r] & value).bit_count() & 1:
                out |= 1 << r
        return out

    def back(s0, s1):
        p0 = mul(inverse_rows, (s1 & MASK) ^ mul(p_rows, s0 & MASK))
        return p0 & MASK, s0 & MASK

    return back


back = _build_back()


def _in_range(s0, obs):
    if obs["kind"] == "skip":
        return True
    mant = s0 >> 12
    return int(obs["lo"]) <= mant <= int(obs["hi"])


def _replay(s0, s1, obs, boundary):
    if not _in_range(s0, obs[0]):
        return False
    cur0, cur1 = s0, s1
    for i in range(1, len(obs)):
        if boundary is not None and i == boundary:
            for _ in range(127):
                cur0, cur1 = xs(cur0, cur1)
        else:
            cur0, cur1 = back(cur0, cur1)
        if not _in_range(cur0, obs[i]):
            return False
    return True


_SOLVE_SEQ = 0


def _solve_once(obs, boundary, block):
    global _SOLVE_SEQ
    _SOLVE_SEQ += 1
    tag = f"{_SOLVE_SEQ}_{boundary}"
    sol = Solver()
    sol.set("timeout", 8000)
    s0 = BitVec(f"s0_{tag}", 64)
    s1 = BitVec(f"s1_{tag}", 64)
    if obs[0]["kind"] != "skip":
        m0 = LShR(s0, 12)
        sol.add(UGE(m0, int(obs[0]["lo"])), ULE(m0, int(obs[0]["hi"])))
    cur0, cur1 = s0, s1
    for i in range(1, len(obs)):
        if boundary is not None and i == boundary:
            for _ in range(63 + 64):
                cur0, cur1 = _z3_forward(cur0, cur1)
        else:
            p0 = BitVec(f"p_{tag}_{i}", 64)
            folded = p0 ^ (p0 << 23)
            folded = folded ^ LShR(folded, 17)
            folded = folded ^ cur0
            folded = folded ^ LShR(cur0, 26)
            sol.add(folded == cur1)
            cur0, cur1 = p0, cur0
        if obs[i]["kind"] != "skip":
            mant = LShR(cur0, 12)
            sol.add(UGE(mant, int(obs[i]["lo"])), ULE(mant, int(obs[i]["hi"])))
    for known0, known1 in block:
        sol.add(Or(s0 != BitVecVal(known0, 64), s1 != BitVecVal(known1, 64)))
    result = sol.check()
    if result != sat:
        return result, None
    model = sol.model()
    return result, (model[s0].as_long(), model[s1].as_long())


def _z3_forward(s0, s1):
    new_s0 = s1
    n = s0 ^ (s0 << 23)
    n = n ^ LShR(n, 17)
    n = n ^ new_s0
    n = n ^ LShR(new_s0, 26)
    return new_s0, n


def _walk_to_end(s0, s1, obs, boundary):
    k = None if boundary is None else boundary - 1
    cur0, cur1 = s0, s1
    for i in range(1, len(obs)):
        if boundary is not None and i == boundary:
            for _ in range(127):
                cur0, cur1 = xs(cur0, cur1)
            k = 63
        else:
            cur0, cur1 = back(cur0, cur1)
            if k is not None:
                k -= 1
    return cur0, cur1, k


def _earlier(s0, s1, k, steps):
    if steps <= 63 - k:
        for _ in range(steps):
            s0, s1 = xs(s0, s1)
        return s0 >> 12
    for _ in range(63 - k):
        s0, s1 = xs(s0, s1)
    steps -= 63 - k
    for _ in range(127):
        s0, s1 = back(s0, s1)
    steps -= 1
    for _ in range(steps):
        s0, s1 = xs(s0, s1)
    return s0 >> 12


def _later(s0, s1, k, steps):
    for _ in range(steps):
        if k > 0:
            s0, s1 = back(s0, s1)
            k -= 1
        else:
            for _ in range(127):
                s0, s1 = xs(s0, s1)
            k = 63
    return s0 >> 12


def _unique(values):
    out = []
    for value in values:
        if value not in out:
            out.append(value)
    return out


def candidates(s0, s1, obs, boundary, earlier_steps, later_steps):
    n = len(obs)
    end0, end1, k_end = _walk_to_end(s0, s1, obs, boundary)
    if boundary is None:
        k_first_choices = range(n - 1, 64)
        k_last_choices = range(0, 64 - (n - 1))
    else:
        k_first_choices = [boundary - 1]
        k_last_choices = [k_end]
    earlier = [_earlier(s0, s1, k, earlier_steps) for k in k_first_choices]
    later = [_later(end0, end1, k, later_steps) for k in k_last_choices]
    return _unique(earlier), _unique(later)


def recover(obs, earlier_steps, later_steps):
    boundaries = [None] + list(range(1, len(obs)))
    found = []
    earlier, later = [], []
    for boundary in boundaries:
        blocked = []
        # A handful of models is enough: the mantissa constraints pin the state.
        for _ in range(4):
            result, state = _solve_once(obs, boundary, blocked)
            if result == unknown or state is None:
                break
            s0, s1 = state
            if not _replay(s0, s1, obs, boundary):
                blocked.append(state)
                continue
            e, l = candidates(s0, s1, obs, boundary, earlier_steps, later_steps)
            earlier.extend(e)
            later.extend(l)
            found.append(boundary)
            blocked.append(state)
        if found:
            break
    return {
        "recovered": bool(found),
        "earlier": [str(v) for v in _unique(earlier)],
        "later": [str(v) for v in _unique(later)],
    }


def main():
    payload = json.load(sys.stdin)
    obs = payload["obs"]
    result = recover(
        obs,
        int(payload.get("earlierSteps", 3)),
        int(payload.get("laterSteps", 1)),
    )
    json.dump(result, sys.stdout)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
