/**
 * Spec for the manual-review boundary in the credit decision.
 *
 * A personal loan at the lender's maximum amount-to-income ratio, with annual
 * income under 25,000, scores exactly 72 before the random adjustment. 72 is
 * the start of manual review. These tests fail while that adjustment is added
 * before the band: a draw below 5/12 rounds the score to 69, 70, or 71, the
 * public apply API returns an approved offer (APR, term, and payment), and
 * accepting that offer opens signing envelopes.
 *
 * They pass once a pre-adjustment score of 72 or higher stays in manual review
 * for every adjustment, and another application for the same email is refused
 * while an earlier one is still waiting for manual review.
 *
 * Auto loans are not a second instance of this bypass. The amount-to-income
 * gate declines anything above 0.5 before the band is consulted, and an auto
 * loan at that cap scores 66 before adjustment (the secured-loan discount).
 * An adjustment of less than 3 cannot reach 72. The decline band at 82 is
 * unreachable for the same reason: a personal loan that passes the gate tops
 * out at 72 before adjustment. The sign route only completes envelopes the
 * accept route already created, so it is not a separate decision.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { POST as applyPost } from "../src/app/api/apply/route";
import { POST as acceptPost } from "../src/app/api/case/[caseId]/accept/route";
import { getCreditDecision } from "../src/lib/services/upstart";
import { getCase } from "../src/lib/store";
import type { BorrowerInput, LoanCase, UpstartDecision } from "../src/lib/types";

const JITTER_DRAWS = [
  0,
  0.1,
  0.2,
  0.3,
  0.4,
  5 / 12 - 1e-12,
  0.5,
  5 / 12,
  0.9,
  0.999999999,
];

const BOUNDARY_PROFILES: { annualIncome: number; requestedAmount: number; label: string }[] = [
  { annualIncome: 20000, requestedAmount: 10000, label: "20000 income, 10000 requested" },
  { annualIncome: 12000, requestedAmount: 6000, label: "12000 income floor, 6000 requested" },
];

function preAdjustmentRisk(income: number, amount: number): number {
  const incomeRatio = amount / Math.max(income, 1);
  let risk = 30;
  risk += incomeRatio * 60;
  if (income > 80000) risk -= 10;
  if (income < 25000) risk += 12;
  return risk;
}

let seq = 0;

function boundaryBorrower(
  income: number,
  amount: number,
  email?: string,
): BorrowerInput {
  seq += 1;
  return {
    firstName: "Rita",
    lastName: "Boundary",
    email: email ?? `rita.boundary.${seq}@example.com`,
    street: "10 Market Street",
    city: "Springfield",
    state: "IL",
    zip: "62701",
    annualIncome: income,
    loanType: "personal",
    requestedAmount: amount,
  };
}

function describeDecision(decision: UpstartDecision | null | undefined): string {
  if (!decision) return "no decision";
  return [
    `status=${decision.status}`,
    `riskScore=${decision.riskScore}`,
    `approvedAmount=${decision.approvedAmount}`,
    `apr=${decision.apr}`,
    `termMonths=${decision.termMonths}`,
    `monthlyPayment=${decision.monthlyPayment}`,
  ].join(" ");
}

function caseStore(): Map<string, LoanCase> {
  const g = globalThis as typeof globalThis & { __upstCases?: Map<string, LoanCase> };
  if (!g.__upstCases) throw new Error("case store was not initialized");
  return g.__upstCases;
}

async function captureSaves<T>(fn: () => Promise<T>): Promise<{ result: T; saved: LoanCase[] }> {
  const map = caseStore();
  const saved: LoanCase[] = [];
  const orig = map.set;
  map.set = function (this: Map<string, LoanCase>, key: string, value: LoanCase) {
    saved.push(value);
    return orig.call(this, key, value);
  } as typeof map.set;
  try {
    const result = await fn();
    return { result, saved };
  } finally {
    map.set = orig;
  }
}

function useInstantTimers(): () => void {
  const orig = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: TimerHandler, _delay?: number, ...args: unknown[]) => {
    return orig(fn as never, 0, ...(args as never[]));
  }) as unknown as typeof setTimeout;
  return () => {
    globalThis.setTimeout = orig;
  };
}

async function withDraw<T>(draw: number | null, instant: boolean, fn: () => Promise<T>): Promise<T> {
  const origRandom = Math.random;
  const restoreTimers = instant ? useInstantTimers() : () => {};
  if (draw !== null) Math.random = () => draw;
  try {
    return await fn();
  } finally {
    Math.random = origRandom;
    restoreTimers();
  }
}

async function postApply(body: unknown): Promise<{ http: number; body: LoanCase & { error?: string } }> {
  const res = await applyPost(
    new Request("http://127.0.0.1/api/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { http: res.status, body: (await res.json()) as LoanCase & { error?: string } };
}

async function postAccept(caseId: string): Promise<{ http: number; body: LoanCase & { error?: string } }> {
  const res = await acceptPost(
    new Request(`http://127.0.0.1/api/case/${caseId}/accept`, { method: "POST" }),
    { params: { caseId } },
  );
  return { http: res.status, body: (await res.json()) as LoanCase & { error?: string } };
}

describe("manual review boundary", { concurrency: 1 }, () => {
  it("chosen profiles score 72 before any random adjustment", () => {
    for (const profile of BOUNDARY_PROFILES) {
      assert.equal(
        preAdjustmentRisk(profile.annualIncome, profile.requestedAmount),
        72,
        profile.label,
      );
      assert.ok(profile.requestedAmount / profile.annualIncome <= 0.5, profile.label);
      assert.ok(profile.annualIncome >= 12000, profile.label);
      assert.ok(profile.annualIncome < 25000, profile.label);
    }
  });

  it("getCreditDecision keeps every adjustment of a 72 in manual review", async () => {
    const problems: string[] = [];
    await withDraw(null, true, async () => {
      for (const profile of BOUNDARY_PROFILES) {
        for (const draw of JITTER_DRAWS) {
          const borrower = boundaryBorrower(profile.annualIncome, profile.requestedAmount);
          const decision = await withDraw(draw, false, () => getCreditDecision(borrower));
          if (decision.status !== "manual_review") {
            problems.push(
              `${profile.label} Math.random=${draw}: ${describeDecision(decision)}`,
            );
          }
        }
      }
    });
    assert.equal(problems.length, 0, problems.join("\n"));
  });

  it("POST /api/apply does not approve a 72, and accept opens no envelopes", async () => {
    const problems: string[] = [];
    await withDraw(null, true, async () => {
      for (const profile of BOUNDARY_PROFILES) {
        for (const draw of JITTER_DRAWS) {
          const borrower = boundaryBorrower(profile.annualIncome, profile.requestedAmount);
          const applied = await withDraw(draw, false, () => postApply(borrower));
          const decision = applied.body.decision;
          if (applied.http !== 201 || decision?.status !== "manual_review") {
            problems.push(
              `apply ${profile.label} Math.random=${draw} http=${applied.http} ${describeDecision(decision)}`,
            );
          }
          if (!applied.body.caseId) continue;
          const accepted = await withDraw(draw, false, () => postAccept(applied.body.caseId));
          const stored = getCase(applied.body.caseId);
          const envelopeCount = stored?.envelopes.length ?? accepted.body.envelopes?.length ?? 0;
          if (
            accepted.http !== 409 ||
            envelopeCount !== 0 ||
            stored?.offerAccepted === true ||
            accepted.body.offerAccepted === true
          ) {
            const urls = (stored?.envelopes ?? [])
              .map((e) => `${e.method}:${e.status}:${e.signingUrl}`)
              .join(",");
            problems.push(
              `accept ${profile.label} Math.random=${draw} http=${accepted.http} envelopes=${envelopeCount} offerAccepted=${stored?.offerAccepted} [${urls}]`,
            );
          }
        }
      }
    });
    assert.equal(problems.length, 0, problems.join("\n"));
  });

  it("numeric strings for income and amount take the same public path", async () => {
    const problems: string[] = [];
    await withDraw(0, true, async () => {
      const applied = await postApply({
        firstName: "Rita",
        lastName: "Boundary",
        email: "rita.strings@example.com",
        street: "10 Market Street",
        city: "Springfield",
        state: "IL",
        zip: "62701",
        annualIncome: "20000",
        loanType: "personal",
        requestedAmount: "10000",
      });
      if (applied.http !== 201 || applied.body.decision?.status !== "manual_review") {
        problems.push(`apply http=${applied.http} ${describeDecision(applied.body.decision)}`);
      }
      if (applied.body.caseId) {
        const accepted = await postAccept(applied.body.caseId);
        const stored = getCase(applied.body.caseId);
        if (accepted.http !== 409 || (stored?.envelopes.length ?? 0) !== 0) {
          problems.push(
            `accept http=${accepted.http} envelopes=${stored?.envelopes.length ?? 0} offerAccepted=${stored?.offerAccepted}`,
          );
        }
      }
    });
    assert.equal(problems.length, 0, problems.join("\n"));
  });

  it("the real timers and the real Math.random path still cannot approve a 72", async () => {
    const problems: string[] = [];
    const borrower = boundaryBorrower(20000, 10000, "rita.live@example.com");
    const applied = await withDraw(0, false, () => postApply(borrower));
    const decision = applied.body.decision;
    if (decision?.status !== "manual_review") {
      problems.push(`apply http=${applied.http} ${describeDecision(decision)}`);
    }
    if (applied.body.caseId) {
      const accepted = await withDraw(0, false, () => postAccept(applied.body.caseId));
      const stored = getCase(applied.body.caseId);
      if (
        accepted.http !== 409 ||
        (stored?.envelopes.length ?? 0) !== 0 ||
        stored?.offerAccepted === true
      ) {
        const urls = (stored?.envelopes ?? [])
          .map((e) => `${e.method}:${e.status}:${e.signingUrl}`)
          .join(",");
        problems.push(
          `accept http=${accepted.http} envelopes=${stored?.envelopes.length ?? 0} offerAccepted=${stored?.offerAccepted} [${urls}]`,
        );
      }
    }

    const approved: string[] = [];
    await withDraw(null, true, async () => {
      for (let i = 0; i < 24; i += 1) {
        const retry = await postApply(boundaryBorrower(20000, 10000));
        if (retry.body.decision?.status !== "manual_review") {
          approved.push(`trial ${i} http=${retry.http} ${describeDecision(retry.body.decision)}`);
        }
      }
    });
    if (approved.length !== 0) {
      problems.push(`${approved.length}/24 unstubbed retries were not manual review`);
      problems.push(...approved);
    }
    assert.equal(problems.length, 0, problems.join("\n"));
  });

  it("refuses a second application for the same email while manual review is open", async () => {
    const firstEmail = "rita.pending@example.com";
    const first = boundaryBorrower(20000, 10000, firstEmail);
    const opened = await withDraw(0.5, true, () => captureSaves(() => postApply(first)));
    assert.equal(opened.result.http, 201, describeDecision(opened.result.body.decision));
    assert.equal(opened.result.body.decision?.status, "manual_review");
    assert.equal(opened.saved.length, 1);
    assert.equal(opened.saved[0]?.decision?.status, "manual_review");

    const retries = [
      { ...first, email: `  ${firstEmail}  ` },
      {
        ...boundaryBorrower(20000, 1000, firstEmail),
        email: `  ${firstEmail}  `,
      },
    ];
    const problems: string[] = [];
    for (const body of retries) {
      const attempt = await withDraw(0, true, () => captureSaves(() => postApply(body)));
      if (attempt.result.http !== 409) {
        problems.push(
          `http=${attempt.result.http} email=${JSON.stringify(body.email)} amount=${body.requestedAmount} ${describeDecision(attempt.result.body.decision)}`,
        );
      }
      if (attempt.saved.length !== 0) {
        problems.push(
          `saved ${attempt.saved.length} case(s) before refusing email=${JSON.stringify(body.email)} statuses=${attempt.saved
            .map((c) => c.decision?.status)
            .join(",")}`,
        );
      }
      const stillThere = [...caseStore().values()].filter(
        (c) => c.borrower.email.trim() === firstEmail,
      );
      if (stillThere.length !== 1 || stillThere[0]?.decision?.status !== "manual_review") {
        problems.push(
          `store has ${stillThere.length} cases for ${firstEmail}: ${stillThere
            .map((c) => c.decision?.status)
            .join(",")}`,
        );
      }
    }
    assert.equal(problems.length, 0, problems.join("\n"));
  });
});
