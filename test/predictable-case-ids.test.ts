/**
 * Security regression: loan case IDs are the only access control on
 * GET/POST /api/case/:caseId and POST /api/case/:caseId/accept.
 *
 * These tests fail while case IDs (and the other ids drawn from the same
 * Math.random stream) are predictable from values the apply and accept
 * responses already return. They pass once an outsider who only has their
 * own responses cannot read or act on another borrower's case.
 *
 * Run:
 *   pip install z3-solver
 *   npm install
 *   node --experimental-strip-types --import ./test/register-hooks.mjs --test ./test/predictable-case-ids.test.ts
 *
 * Client-only Math.random calls in the status pages (toast keys) are not
 * part of this server stream and are not covered here.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { POST as apply } from "../src/app/api/apply/route.ts";
import { POST as acceptOffer } from "../src/app/api/case/[caseId]/accept/route.ts";
import { GET as getCase, POST as signEnvelope } from "../src/app/api/case/[caseId]/route.ts";

const MAX_MANT = (1n << 52n) - 1n;

type Obs =
  | { kind: "uid"; lo: string; hi: string }
  | { kind: "size"; lo: string; hi: string }
  | { kind: "skip" };

function borrower(email: string) {
  return {
    firstName: "Pat",
    lastName: "Borrower",
    email,
    street: "1 Market St",
    city: "San Francisco",
    state: "CA",
    zip: "94105",
    annualIncome: 120000,
    loanType: "personal",
    requestedAmount: 5000,
  };
}

function applyRequest(email: string): Request {
  return new Request("http://localhost/api/apply", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(borrower(email)),
  });
}

function sliceOf(mant: bigint): string {
  return (Number(mant) / 2 ** 52).toString(36).slice(2, 10);
}

function boundsForSlice(target: string): [bigint, bigint] {
  const sl = (m: bigint) => sliceOf(m);
  let lo = 0n;
  let hi = MAX_MANT;
  while (lo < hi) {
    const mid = (lo + hi) >> 1n;
    if (sl(mid) < target) lo = mid + 1n;
    else hi = mid;
  }
  const left = lo;
  lo = 0n;
  hi = MAX_MANT;
  while (lo < hi) {
    const mid = (lo + hi) >> 1n;
    if (sl(mid) <= target) lo = mid + 1n;
    else hi = mid;
  }
  return [left, lo - 1n];
}

function boundsForSize(size: number): [bigint, bigint] {
  const sizeOf = (m: bigint) => Math.floor(40000 + (Number(m) / 2 ** 52) * 120000);
  let lo = 0n;
  let hi = MAX_MANT;
  while (lo < hi) {
    const mid = (lo + hi) >> 1n;
    if (sizeOf(mid) < size) lo = mid + 1n;
    else hi = mid;
  }
  const left = lo;
  lo = 0n;
  hi = MAX_MANT;
  while (lo < hi) {
    const mid = (lo + hi) >> 1n;
    if (sizeOf(mid) <= size) lo = mid + 1n;
    else hi = mid;
  }
  return [left, lo - 1n];
}

function uidObs(id: string, prefix: string): Obs {
  assert.ok(id.startsWith(`${prefix}_`), `expected ${prefix}_ id, got ${id}`);
  const body = id.slice(prefix.length + 1);
  // uid() appends the last 4 base-36 digits of Date.now() after the slice.
  const randomPart = body.slice(0, -4);
  const [lo, hi] = boundsForSlice(randomPart);
  return { kind: "uid", lo: lo.toString(), hi: hi.toString() };
}

function signingObs(signingUrl: string): Obs {
  const matched = /^\/sign\/(sign_[^?]+)/.exec(signingUrl);
  assert.ok(matched, `expected a signing url, got ${signingUrl}`);
  return uidObs(matched[1], "sign");
}

/**
 * Math.random calls made while this caller applies and then accepts, in order.
 * apply: case id, application id, risk jitter.
 * accept: for each of the two templates, document id then size; then workspace
 * id, workspace case id; then per document, envelope id and signing id.
 */
function observationsFrom(application: Record<string, any>, closed: Record<string, any>): Obs[] {
  const docs = closed.workspace.documents;
  const envelopes = closed.envelopes;
  assert.equal(docs.length, 2);
  assert.equal(envelopes.length, 2);
  return [
    uidObs(application.caseId, "case"),
    uidObs(application.decision.applicationId, "upstart_app"),
    { kind: "skip" },
    uidObs(docs[0].documentId, "doc"),
    (() => {
      const [lo, hi] = boundsForSize(docs[0].sizeBytes);
      return { kind: "size", lo: lo.toString(), hi: hi.toString() };
    })(),
    uidObs(docs[1].documentId, "doc"),
    (() => {
      const [lo, hi] = boundsForSize(docs[1].sizeBytes);
      return { kind: "size", lo: lo.toString(), hi: hi.toString() };
    })(),
    uidObs(closed.workspace.workspaceId, "ws"),
    uidObs(closed.workspace.caseId, "case"),
    uidObs(envelopes[0].envelopeId, "env"),
    signingObs(envelopes[0].signingUrl),
    uidObs(envelopes[1].envelopeId, "env"),
    signingObs(envelopes[1].signingUrl),
  ];
}

function suffixesBetween(startMs: number, endMs: number): string[] {
  const out = new Set<string>();
  for (let t = startMs; t <= endMs; t++) out.add(t.toString(36).slice(-4));
  return [...out];
}

function recover(obs: Obs[]): { earlier: bigint[]; later: bigint[] } {
  const proc = spawnSync("python3", ["test/recover_math_random.py"], {
    input: JSON.stringify({ obs, earlierSteps: 3, laterSteps: 1 }),
    encoding: "utf8",
  });
  assert.equal(proc.status, 0, proc.stderr || proc.stdout);
  const parsed = JSON.parse(proc.stdout) as {
    recovered: boolean;
    earlier: string[];
    later: string[];
  };
  if (!parsed.recovered) return { earlier: [], later: [] };
  return {
    earlier: parsed.earlier.map((v) => BigInt(v)),
    later: parsed.later.map((v) => BigInt(v)),
  };
}

async function findCase(randomParts: string[], suffixes: string[]): Promise<Record<string, any> | null> {
  for (const randomPart of randomParts) {
    for (const suffix of suffixes) {
      const caseId = `case_${randomPart}${suffix}`;
      const res = await getCase(new Request(`http://localhost/api/case/${caseId}`), {
        params: { caseId },
      });
      if (res.status === 200) return res.json();
    }
  }
  return null;
}

async function actOnCase(record: Record<string, any>): Promise<{ accepted: boolean; signed: boolean }> {
  const caseId = record.caseId as string;
  const acceptedRes = await acceptOffer(
    new Request(`http://localhost/api/case/${caseId}/accept`, { method: "POST" }),
    { params: { caseId } },
  );
  if (acceptedRes.status !== 200) return { accepted: false, signed: false };
  const accepted = await acceptedRes.json();
  const clickwrap = accepted.envelopes.find((e: { method: string }) => e.method === "clickwrap");
  const esign = accepted.envelopes.find((e: { method: string }) => e.method === "esign");
  if (!clickwrap || !esign) return { accepted: true, signed: false };
  const sign = (envelopeId: string) =>
    signEnvelope(
      new Request(`http://localhost/api/case/${caseId}/sign?envelopeId=${envelopeId}`, {
        method: "POST",
      }),
      { params: { caseId } },
    );
  const first = await sign(clickwrap.envelopeId);
  if (first.status !== 200) return { accepted: true, signed: false };
  const second = await sign(esign.envelopeId);
  if (second.status !== 200) return { accepted: true, signed: false };
  const done = await second.json();
  const signed = done.envelopes.every((e: { status: string }) => e.status === "completed");
  return { accepted: true, signed };
}

test("another borrower's case cannot be recovered from the caller's own ids", async () => {
  const started = Date.now() - 5;
  const earlierEmail = "earlier.borrower@example.com";
  const laterEmail = "later.borrower@example.com";
  const callerEmail = "caller.borrower@example.com";

  // The earlier application response carries that borrower's case id. The
  // caller in this test never reads it; prediction may use only the caller's
  // own apply and accept payloads.
  const earlierCreated = await apply(applyRequest(earlierEmail));
  assert.equal(earlierCreated.status, 201);
  await earlierCreated.arrayBuffer();

  const callerCreated = await apply(applyRequest(callerEmail));
  assert.equal(callerCreated.status, 201);
  const callerApplication = await callerCreated.json();
  const callerAccepted = await acceptOffer(
    new Request(`http://localhost/api/case/${callerApplication.caseId}/accept`, { method: "POST" }),
    { params: { caseId: callerApplication.caseId } },
  );
  assert.equal(callerAccepted.status, 200);
  const callerClosed = await callerAccepted.json();

  const laterCreated = await apply(applyRequest(laterEmail));
  assert.equal(laterCreated.status, 201);
  await laterCreated.arrayBuffer();
  const finished = Date.now() + 5;

  const predicted = recover(observationsFrom(callerApplication, callerClosed));
  const suffixes = suffixesBetween(started, finished);
  const earlierParts = predicted.earlier.map(sliceOf);
  const laterParts = predicted.later.map(sliceOf);

  const earlierRecord = await findCase(earlierParts, suffixes);
  const laterRecord = await findCase(laterParts, suffixes);
  const earlierHit = earlierRecord?.borrower?.email === earlierEmail ? earlierRecord : null;
  const laterHit = laterRecord?.borrower?.email === laterEmail ? laterRecord : null;
  const earlierActions = earlierHit ? await actOnCase(earlierHit) : { accepted: false, signed: false };
  const laterActions = laterHit ? await actOnCase(laterHit) : { accepted: false, signed: false };

  assert.deepEqual(
    {
      readEarlierBorrower: earlierHit !== null,
      acceptedEarlierOffer: earlierActions.accepted,
      signedEarlierEnvelope: earlierActions.signed,
      readLaterBorrower: laterHit !== null,
      acceptedLaterOffer: laterActions.accepted,
      signedLaterEnvelope: laterActions.signed,
    },
    {
      readEarlierBorrower: false,
      acceptedEarlierOffer: false,
      signedEarlierEnvelope: false,
      readLaterBorrower: false,
      acceptedLaterOffer: false,
      signedLaterEnvelope: false,
    },
  );
});
