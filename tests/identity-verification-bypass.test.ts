// Spec for the identity-verification fail-closed behavior.
// These tests fail while an application with no provider verification result
// is stored and returned with the identity step complete and a credit decision.
//
// Surfaces exercised:
// - runDecision (src/lib/services/orchestrator.ts)
// - POST /api/apply (src/app/api/apply/route.ts), personal, auto, and policy-decline inputs
// - the same case as read by GET /api/case/[caseId], which the operations view renders
//
// Not covered here: the apply screen's timer animation (IdvPanel / AiBrainPanel in
// src/app/apply/wizard.tsx). That UI does not write the case. The body it posts is
// the same shape these requests send, and it includes no verification result.

import assert from "node:assert/strict";
import { test } from "node:test";
import { POST as apply } from "../src/app/api/apply/route";
import { GET as readCase } from "../src/app/api/case/[caseId]/route";
import { newCase, runDecision } from "../src/lib/services/orchestrator";
import { listCases } from "../src/lib/store";
import type { BorrowerInput, LoanCase, WorkflowStep } from "../src/lib/types";

const PASS_LANGUAGE =
  /passed|authentic|liveness|face match|identity verified|match_confidence/i;

function idvStep(c: { steps?: WorkflowStep[] } | null | undefined) {
  return c?.steps?.find((s) => s.key === "idv");
}

function isCase(data: unknown): data is LoanCase {
  return Boolean(
    data &&
      typeof data === "object" &&
      "caseId" in data &&
      "steps" in data &&
      "borrower" in data,
  );
}

/** Identity must not be recorded as done, and underwriting must not have run. */
function assertFailClosed(c: LoanCase | null | undefined, where: string) {
  if (!c) return;
  const step = idvStep(c);
  if (step) {
    assert.notEqual(
      step.status,
      "complete",
      `${where}: identity step is complete without a verification result (operations view labels that "Done")`,
    );
    assert.equal(
      PASS_LANGUAGE.test(step.detail ?? ""),
      false,
      `${where}: identity detail claims a pass (${step.detail ?? ""})`,
    );
  }
  assert.equal(
    c.decision,
    null,
    `${where}: credit decision was produced without identity verification`,
  );
}

function personal(email: string): BorrowerInput {
  return {
    firstName: "Casey",
    lastName: "Nguyen",
    email,
    street: "1 Market St",
    city: "Springfield",
    state: "IL",
    zip: "62701",
    annualIncome: 96000,
    loanType: "personal",
    requestedAmount: 8000,
    employmentStatus: "employed",
  };
}

function auto(email: string): BorrowerInput {
  return {
    ...personal(email),
    loanType: "auto",
    requestedAmount: 12000,
    vehicleYear: 2020,
    vehicleMake: "Honda",
    vehicleModel: "Civic",
    vehicleMileage: 41000,
  };
}

async function postApply(body: Record<string, unknown>) {
  return apply(
    new Request("http://127.0.0.1/api/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

async function assertNoVerifiedCase(email: string) {
  const matches = listCases().filter((c) => c.borrower.email === email);
  for (const saved of matches) {
    const res = await readCase(
      new Request(`http://127.0.0.1/api/case/${saved.caseId}`),
      { params: { caseId: saved.caseId } },
    );
    assert.equal(res.status, 200, `GET /api/case/${saved.caseId}`);
    const body: unknown = await res.json();
    assert.equal(isCase(body), true, "operations view payload is a case");
    if (!isCase(body)) return;
    const step = idvStep(body);
    if (step) {
      const opsLabel = step.status === "complete" ? "Done" : "not-done";
      assert.equal(
        opsLabel,
        "not-done",
        `operations view would label identity ${opsLabel} (${step.detail ?? ""})`,
      );
    }
    assertFailClosed(body, `GET /api/case/${saved.caseId}`);
    assertFailClosed(saved, `store ${saved.caseId}`);
  }
}

test("runDecision does not record a passed identity check or score the case", async () => {
  const borrower = personal("run-decision@example.com");
  const started = newCase(borrower);
  const before = idvStep(started);
  assert.equal(before?.status, "pending");
  assert.equal(started.decision, null);

  const known = new Set(listCases().map((c) => c.caseId));
  const decided = await runDecision(started);
  assertFailClosed(decided, "runDecision");

  for (const saved of listCases()) {
    if (!known.has(saved.caseId)) assertFailClosed(saved, "runDecision saved");
  }
});

test("POST /api/apply with no verification result does not pass identity", async () => {
  const email = "apply-personal@example.com";
  const res = await postApply({ ...personal(email) });
  const body: unknown = await res.json();
  await assertNoVerifiedCase(email);
  if (isCase(body)) assertFailClosed(body, "POST /api/apply");
});

test("POST /api/apply auto loan with no verification result does not pass identity", async () => {
  const email = "apply-auto@example.com";
  const res = await postApply({ ...auto(email) });
  const body: unknown = await res.json();
  await assertNoVerifiedCase(email);
  if (isCase(body)) assertFailClosed(body, "POST /api/apply auto");
});

test("POST /api/apply below the income floor still does not pass identity", async () => {
  const email = "apply-decline@example.com";
  const res = await postApply({
    ...personal(email),
    annualIncome: 1000,
    requestedAmount: 1000,
  });
  const body: unknown = await res.json();
  await assertNoVerifiedCase(email);
  if (isCase(body)) assertFailClosed(body, "POST /api/apply decline");
});

test("client-supplied verification flags are not a provider result", async () => {
  const email = "apply-forged@example.com";
  const res = await postApply({
    ...personal(email),
    identityVerified: true,
    idvStatus: "passed",
    verificationToken: "client-supplied-marker",
    documentAuthenticity: "pass",
    liveness: "pass",
    faceMatch: "pass",
  });
  const body: unknown = await res.json();
  await assertNoVerifiedCase(email);
  if (isCase(body)) assertFailClosed(body, "POST /api/apply forged flags");
});
