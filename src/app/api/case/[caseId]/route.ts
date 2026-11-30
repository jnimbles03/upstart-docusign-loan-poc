// GET /api/case/[caseId] — fetch the latest case state for the dashboard.
// POST /api/case/[caseId]?envelopeId=...[&signerRole=Borrower|Lender] — simulate
// one recipient completing their part of an envelope. signerRole defaults to
// Borrower (the borrower ceremony and clickwrap modal send none).

import { simulateSigningLatency } from "@/lib/services/docusign";
import { signOneEnvelope } from "@/lib/services/orchestrator";
import { getCase, saveCase } from "@/lib/store";
import type { SignerRole } from "@/lib/types";
import { NextResponse } from "next/server";

const SIGNER_ROLES: readonly SignerRole[] = ["Borrower", "Lender"];

export async function GET(
  _req: Request,
  { params }: { params: { caseId: string } },
) {
  const c = getCase(params.caseId);
  if (!c) return NextResponse.json({ error: "Case not found." }, { status: 404 });
  return NextResponse.json(c);
}

export async function POST(
  req: Request,
  { params }: { params: { caseId: string } },
) {
  const url = new URL(req.url);
  const envelopeId = url.searchParams.get("envelopeId");
  if (!envelopeId) {
    return NextResponse.json({ error: "envelopeId query param required." }, { status: 400 });
  }
  const roleParam = url.searchParams.get("signerRole") ?? "Borrower";
  const role = SIGNER_ROLES.find((r) => r === roleParam);
  if (!role) {
    return NextResponse.json({ error: "Unknown signerRole." }, { status: 400 });
  }

  await simulateSigningLatency();

  // Read, check, and save the case with no await in between so concurrent
  // signing requests cannot interleave on a stale snapshot.
  const c = getCase(params.caseId);
  if (!c) return NextResponse.json({ error: "Case not found." }, { status: 404 });
  // Order enforcement: the click-to-agree disclosure must be accepted first.
  const target = c.envelopes.find((e) => e.envelopeId === envelopeId);
  const clickwrapPending = c.envelopes.some(
    (e) => e.method === "clickwrap" && e.status === "sent",
  );
  if (target && target.method !== "clickwrap" && clickwrapPending) {
    return NextResponse.json(
      { error: "Accept the Electronic Disclosures & E-Consent Agreement first." },
      { status: 409 },
    );
  }
  const result = signOneEnvelope(c, envelopeId, role);
  if (!result.ok) {
    switch (result.reason) {
      case "no_envelope":
        return NextResponse.json({ error: "Envelope not found." }, { status: 404 });
      case "not_a_signer":
        return NextResponse.json(
          { error: `${role} is not a recipient on this envelope.` },
          { status: 409 },
        );
      case "out_of_order":
        return NextResponse.json(
          { error: "An earlier recipient in the routing order has not signed yet." },
          { status: 409 },
        );
      case "not_open":
        return NextResponse.json({ error: "Envelope is not open for signing." }, { status: 409 });
    }
  }
  saveCase(result.case);
  return NextResponse.json(result.case);
}
