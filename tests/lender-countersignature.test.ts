/**
 * Spec for lender countersignature on loan closing.
 *
 * These tests fail while a borrower ceremony can complete a two-party
 * envelope. They pass once each signer has its own status and the envelope
 * stays "sent" until every required signer is completed.
 *
 * Ceremony request, sent by both signing screens and by the clickwrap modal
 * (no signer identity, no body):
 *   POST /api/case/:caseId?envelopeId=:envelopeId
 *   src/app/sign/[caseId]/[envelopeId]/page.tsx finish() (desktop and iPhone)
 *   src/app/status/[caseId]/page.tsx agreeTo()
 *
 * Lender countersignature, which the product does not send today:
 *   POST /api/case/:caseId?envelopeId=:envelopeId&signerRole=Lender
 *   Records only a signer whose role is "Lender" on that envelope.
 *   A Borrower ceremony (omitted signerRole, or signerRole=Borrower) records
 *   only a signer whose role is "Borrower".
 *   If that role is not on the envelope, no signer and no envelope changes.
 *
 * EnvelopeSigner.status === "completed" means that party has signed.
 * Any other value, including a missing status, means they have not.
 * Envelope.status becomes "completed" and completedAt is set only when every
 * signer on that envelope is completed. Otherwise the envelope stays "sent"
 * and completedAt stays unset.
 *
 * Closed / ready for funding is the predicate used by the borrower workspace
 * and the ops dashboard: every envelope has status "completed".
 *   src/app/status/[caseId]/page.tsx (Closed pill, Next step "Funding", banner)
 *   src/app/status/[caseId]/ops/page.tsx (Closed pill, disbursement banner)
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { POST as apply } from "../src/app/api/apply/route";
import { POST as acceptOffer } from "../src/app/api/case/[caseId]/accept/route";
import {
  GET as getCase,
  POST as completeSigning,
} from "../src/app/api/case/[caseId]/route";

type Signer = {
  name: string;
  email: string;
  role: string;
  status?: string;
};

type Envelope = {
  envelopeId: string;
  name: string;
  method: "esign" | "clickwrap";
  signers: Signer[];
  status: string;
  completedAt?: string;
};

type WorkflowStep = { key: string; status: string; detail?: string };

type LoanCase = {
  caseId: string;
  borrower: { email: string };
  decision: { status: string } | null;
  envelopes: Envelope[];
  steps: WorkflowStep[];
};

const NOTE = "Personal Loan Promissory Note";
const CONTRACT = "Retail Installment Contract";
const CONSENT = "Electronic Disclosures & E-Consent Agreement";

function loanClosedReadyForFunding(c: LoanCase): boolean {
  const completed = c.envelopes.filter((e) => e.status === "completed").length;
  return c.envelopes.length > 0 && completed === c.envelopes.length;
}

function ceremonyRequest(caseId: string, envelopeId: string, signerRole?: string): Request {
  const url = new URL(`http://localhost/api/case/${caseId}`);
  url.searchParams.set("envelopeId", envelopeId);
  if (signerRole) url.searchParams.set("signerRole", signerRole);
  return new Request(url, { method: "POST" });
}

async function readCase(res: Response): Promise<LoanCase> {
  const body = (await res.json()) as LoanCase & { error?: string };
  assert.equal(res.ok, true, body.error ?? res.statusText);
  return body;
}

async function postApply(loanType: "personal" | "auto"): Promise<LoanCase> {
  const borrower = {
    firstName: "Casey",
    lastName: loanType === "auto" ? "Driver" : "Borrower",
    email: `${loanType}.borrower@example.com`,
    street: "1 Main St",
    city: "Springfield",
    state: "IL",
    zip: "62701",
    annualIncome: 120000,
    loanType,
    requestedAmount: 8000,
    ...(loanType === "auto"
      ? { vehicleYear: 2020, vehicleMake: "Honda", vehicleModel: "Civic", vehicleMileage: 24000, vin: "1HGBH41JXMN109186" }
      : {}),
  };
  const res = await apply(
    new Request("http://localhost/api/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(borrower),
    }),
  );
  return readCase(res);
}

async function postAccept(caseId: string): Promise<LoanCase> {
  const res = await acceptOffer(new Request(`http://localhost/api/case/${caseId}/accept`, { method: "POST" }), {
    params: { caseId },
  });
  return readCase(res);
}

async function postSign(caseId: string, envelopeId: string, signerRole?: string): Promise<Response> {
  return completeSigning(ceremonyRequest(caseId, envelopeId, signerRole), {
    params: { caseId },
  });
}

async function fetchCase(caseId: string): Promise<LoanCase> {
  const res = await getCase(new Request(`http://localhost/api/case/${caseId}`), {
    params: { caseId },
  });
  return readCase(res);
}

function envelopeNamed(c: LoanCase, name: string): Envelope {
  const env = c.envelopes.find((e) => e.name === name);
  assert.ok(env, `missing envelope ${name}`);
  return env;
}

function signerWithRole(env: Envelope, role: string): Signer {
  const matches = env.signers.filter((s) => s.role === role);
  assert.equal(matches.length, 1, `${env.name} should list exactly one ${role}`);
  return matches[0];
}

function assertPartyOpen(env: Envelope, role: string): void {
  const signer = signerWithRole(env, role);
  assert.notEqual(signer.status, "completed", `${role} on ${env.name} must not be completed`);
}

function assertPartySigned(env: Envelope, role: string): void {
  const signer = signerWithRole(env, role);
  assert.equal(signer.status, "completed", `${role} on ${env.name} should be completed`);
}

function assertEnvelopeOpen(env: Envelope): void {
  assert.equal(env.status, "sent", `${env.name} must stay sent`);
  assert.equal(env.completedAt, undefined, `${env.name} must not record completedAt`);
  assert.ok(
    env.signers.some((s) => s.status !== "completed"),
    `${env.name} still has a signer who has not signed`,
  );
}

function assertEnvelopeCompleted(env: Envelope): void {
  assert.equal(env.status, "completed", `${env.name} should be completed`);
  assert.equal(typeof env.completedAt, "string");
  assert.ok(env.signers.length > 0);
  for (const signer of env.signers) {
    assert.equal(signer.status, "completed", `${signer.role} on ${env.name} should be completed`);
  }
}

function assertNotReadyForFunding(c: LoanCase): void {
  assert.equal(loanClosedReadyForFunding(c), false);
}

function assertReadyForFunding(c: LoanCase): void {
  assert.equal(loanClosedReadyForFunding(c), true);
  const esign = c.steps.find((s) => s.key === "esign");
  assert.ok(esign);
  assert.equal(esign.status, "complete");
}

async function openApprovedLoan(loanType: "personal" | "auto"): Promise<{
  c: LoanCase;
  consent: Envelope;
  instrument: Envelope;
  instrumentName: string;
}> {
  const applied = await postApply(loanType);
  assert.equal(applied.decision?.status, "approved");
  const c = await postAccept(applied.caseId);
  const instrumentName = loanType === "auto" ? CONTRACT : NOTE;
  const consent = envelopeNamed(c, CONSENT);
  const instrument = envelopeNamed(c, instrumentName);
  assert.equal(consent.method, "clickwrap");
  assert.equal(consent.status, "sent");
  assert.deepEqual(
    consent.signers.map((s) => s.role),
    ["Borrower"],
  );
  assert.equal(instrument.method, "esign");
  assert.equal(instrument.status, "sent");
  assert.deepEqual(
    instrument.signers.map((s) => s.role),
    ["Borrower", "Lender"],
  );
  const lender = signerWithRole(instrument, "Lender");
  assert.equal(lender.name, "Springfield Community Bank");
  assert.notEqual(lender.email, c.borrower.email);
  assert.notEqual(lender.status, "completed");
  return { c, consent, instrument, instrumentName };
}

describe("lender countersignature on loan closing", () => {
  for (const loanType of ["personal", "auto"] as const) {
    const instrumentName = loanType === "auto" ? CONTRACT : NOTE;

    it(`${loanType}: borrower ceremony does not satisfy the lender or ready the loan for funding`, async () => {
      const opened = await openApprovedLoan(loanType);
      const caseId = opened.c.caseId;

      const consentRes = await postSign(caseId, opened.consent.envelopeId);
      const afterConsent = await readCase(consentRes);
      const storedAfterConsent = await fetchCase(caseId);
      for (const snap of [afterConsent, storedAfterConsent]) {
        const consent = envelopeNamed(snap, CONSENT);
        assert.equal(consent.status, "completed");
        assert.equal(typeof consent.completedAt, "string");
        assert.equal(consent.signers.some((s) => s.role === "Lender"), false);
        assertEnvelopeOpen(envelopeNamed(snap, instrumentName));
        assertNotReadyForFunding(snap);
      }

      const ceremony = await postSign(caseId, opened.instrument.envelopeId);
      assert.equal(ceremony.ok, true);
      const afterBorrower = await readCase(ceremony.clone());
      const stored = await fetchCase(caseId);
      for (const snap of [afterBorrower, stored]) {
        const note = envelopeNamed(snap, instrumentName);
        assert.equal(note.status, "sent", `${note.name} must stay sent after only the borrower ceremony`);
        assert.equal(note.completedAt, undefined);
        assertNotReadyForFunding(snap);
        const esign = snap.steps.find((s) => s.key === "esign");
        assert.equal(esign?.status, "running");
        assertPartySigned(note, "Borrower");
        assertPartyOpen(note, "Lender");
        assert.equal(signerWithRole(note, "Lender").name, "Springfield Community Bank");
        assert.notEqual(signerWithRole(note, "Lender").email, snap.borrower.email);
        assert.equal(envelopeNamed(snap, CONSENT).status, "completed");
      }
    });

    it(`${loanType}: repeating the borrower ceremony does not complete the lender`, async () => {
      const opened = await openApprovedLoan(loanType);
      const caseId = opened.c.caseId;
      assert.equal((await postSign(caseId, opened.consent.envelopeId)).ok, true);
      assert.equal((await postSign(caseId, opened.instrument.envelopeId)).ok, true);
      const again = await postSign(caseId, opened.instrument.envelopeId, "Borrower");
      assert.equal(again.ok, true);
      const stored = await fetchCase(caseId);
      const note = envelopeNamed(stored, instrumentName);
      assert.equal(note.status, "sent");
      assert.equal(note.completedAt, undefined);
      assertNotReadyForFunding(stored);
      assertPartySigned(note, "Borrower");
      assertPartyOpen(note, "Lender");
      assert.equal(signerWithRole(note, "Lender").email, opened.instrument.signers.find((s) => s.role === "Lender")?.email);
    });

    it(`${loanType}: the loan is closed for funding only after the lender signer completes`, async () => {
      const opened = await openApprovedLoan(loanType);
      const caseId = opened.c.caseId;
      assert.equal((await postSign(caseId, opened.consent.envelopeId)).ok, true);
      assert.equal((await postSign(caseId, opened.instrument.envelopeId)).ok, true);
      assert.equal(loanClosedReadyForFunding(await fetchCase(caseId)), false);

      const lenderRes = await postSign(caseId, opened.instrument.envelopeId, "Lender");
      const afterLender = await readCase(lenderRes);
      const stored = await fetchCase(caseId);
      for (const snap of [afterLender, stored]) {
        const note = envelopeNamed(snap, instrumentName);
        assertPartySigned(note, "Borrower");
        assertPartySigned(note, "Lender");
        assert.equal(signerWithRole(note, "Lender").name, "Springfield Community Bank");
        assertEnvelopeCompleted(note);
        assertEnvelopeCompleted(envelopeNamed(snap, CONSENT));
        assertReadyForFunding(snap);
      }
    });
  }

  it("a lender role on the borrower-only clickwrap does not complete it or the note", async () => {
    const opened = await openApprovedLoan("personal");
    const caseId = opened.c.caseId;
    const res = await postSign(caseId, opened.consent.envelopeId, "Lender");
    const stored = await fetchCase(caseId);
    assertEnvelopeOpen(envelopeNamed(stored, CONSENT));
    assert.equal(
      envelopeNamed(stored, CONSENT).signers.some((s) => s.role === "Lender"),
      false,
    );
    assertEnvelopeOpen(envelopeNamed(stored, NOTE));
    assertPartyOpen(envelopeNamed(stored, NOTE), "Lender");
    assertNotReadyForFunding(stored);
    if (res.ok) {
      const body = (await res.json()) as LoanCase;
      assertEnvelopeOpen(envelopeNamed(body, CONSENT));
      assertEnvelopeOpen(envelopeNamed(body, NOTE));
    }
  });

  it("signing the note before e-consent does not complete either envelope", async () => {
    const opened = await openApprovedLoan("personal");
    const caseId = opened.c.caseId;
    const res = await postSign(caseId, opened.instrument.envelopeId);
    assert.equal(res.status, 409);
    const stored = await fetchCase(caseId);
    assertEnvelopeOpen(envelopeNamed(stored, CONSENT));
    assertPartyOpen(envelopeNamed(stored, CONSENT), "Borrower");
    assertEnvelopeOpen(envelopeNamed(stored, NOTE));
    assertPartyOpen(envelopeNamed(stored, NOTE), "Borrower");
    assertPartyOpen(envelopeNamed(stored, NOTE), "Lender");
    assertNotReadyForFunding(stored);
  });

  it("completing one loan does not complete the other loan's lender", async () => {
    const first = await openApprovedLoan("personal");
    const second = await openApprovedLoan("auto");
    assert.equal((await postSign(first.c.caseId, first.consent.envelopeId)).ok, true);
    assert.equal((await postSign(first.c.caseId, first.instrument.envelopeId)).ok, true);
    await postSign(first.c.caseId, first.instrument.envelopeId, "Lender");

    const other = await fetchCase(second.c.caseId);
    assertEnvelopeOpen(envelopeNamed(other, CONTRACT));
    assertPartyOpen(envelopeNamed(other, CONTRACT), "Lender");
    assert.equal(loanClosedReadyForFunding(other), false);

    const crossed = await postSign(second.c.caseId, first.instrument.envelopeId, "Lender");
    const otherAfter = await fetchCase(second.c.caseId);
    assertEnvelopeOpen(envelopeNamed(otherAfter, CONTRACT));
    assertPartyOpen(envelopeNamed(otherAfter, CONTRACT), "Lender");
    assert.equal(loanClosedReadyForFunding(otherAfter), false);
    if (crossed.ok) {
      const body = (await crossed.json()) as LoanCase;
      assert.equal(body.caseId, second.c.caseId);
      assertEnvelopeOpen(envelopeNamed(body, CONTRACT));
    }
  });
});
