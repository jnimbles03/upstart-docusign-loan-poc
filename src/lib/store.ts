// Simple in-memory case store. The POC is single-process, so process-global state
// persists across requests during a dev session. Swap for Redis/KV/DB in prod.
// NOTE: stored on globalThis because Next.js dev mode compiles each route with its
// own module graph — a plain module-level Map would not be shared across routes.

import { randomBytes } from "node:crypto";
import type { LoanCase } from "@/lib/types";

const globalStore = globalThis as typeof globalThis & {
  __upstCases?: Map<string, LoanCase>;
};
if (!globalStore.__upstCases) {
  globalStore.__upstCases = new Map<string, LoanCase>();
}
const cases = globalStore.__upstCases;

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

// IDs are bearer credentials for case lookup/accept/sign, so they must come from
// a CSPRNG (never Math.random) and carry no timestamp or other guessable parts.
export function uid(prefix: string): string {
  return `${prefix}_${randomBytes(16).toString("base64url")}`;
}
