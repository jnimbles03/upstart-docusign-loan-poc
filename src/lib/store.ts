// Simple in-memory case store. The POC is single-process, so process-global state
// persists across requests during a dev session. Swap for Redis/KV/DB in prod.
// NOTE: stored on globalThis because Next.js dev mode compiles each route with its
// own module graph — a plain module-level Map would not be shared across routes.

import type { LoanCase } from "@/lib/types";

const globalStore = globalThis as typeof globalThis & {
  __upstCases?: Map<string, LoanCase>;
  __upstApplicantsInFlight?: Set<string>;
};
if (!globalStore.__upstCases) {
  globalStore.__upstCases = new Map<string, LoanCase>();
}
if (!globalStore.__upstApplicantsInFlight) {
  globalStore.__upstApplicantsInFlight = new Set<string>();
}
const cases = globalStore.__upstCases;
const applicantsInFlight = globalStore.__upstApplicantsInFlight;

export function applicantKey(email: string): string {
  return email.trim().toLowerCase();
}

export type ApplicantReservation =
  | { ok: true; release: () => void }
  | { ok: false; reason: "in_flight" | "manual_review_pending" };

// Claims the applicant (by normalized email) for one application. The check and
// the claim happen synchronously, so concurrent submissions for the same email
// cannot both pass. The caller must call release() once its case is saved (or
// abandoned); after that, a saved manual_review case keeps blocking new
// applications for the same email.
export function reserveApplicant(email: string): ApplicantReservation {
  const key = applicantKey(email);
  if (applicantsInFlight.has(key)) return { ok: false, reason: "in_flight" };
  for (const c of cases.values()) {
    if (
      c.decision?.status === "manual_review" &&
      applicantKey(c.borrower.email) === key
    ) {
      return { ok: false, reason: "manual_review_pending" };
    }
  }
  applicantsInFlight.add(key);
  let released = false;
  return {
    ok: true,
    release: () => {
      if (released) return;
      released = true;
      applicantsInFlight.delete(key);
    },
  };
}

export function saveCase(c: LoanCase): void {
  cases.set(c.caseId, c);
}

export function getCase(caseId: string): LoanCase | undefined {
  return cases.get(caseId);
}

export function listCases(): LoanCase[] {
  return Array.from(cases.values()).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}

export function uid(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}${Date.now()
    .toString(36)
    .slice(-4)}`;
}
