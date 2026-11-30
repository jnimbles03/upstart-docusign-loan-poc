/**
 * Applicant-supplied vehicle fields must not receive secured-loan pricing.
 *
 * An auto application whose only collateral is a year, make, model, and an
 * optional VIN string from the applicant must not be approved, scored, or
 * priced more favorably than the same income and amount submitted as a
 * personal loan. These tests fail while that secured discount is applied.
 *
 * Run:
 *   npx --yes tsx --tsconfig tsconfig.json --test tests/unverified-auto-pricing.test.ts
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { POST } from "@/app/api/apply/route";
import { listCases } from "@/lib/store";
import type { LoanCase, UpstartDecision } from "@/lib/types";

const originalRandom = Math.random;

type VehicleClaim = {
  label: string;
  vehicleYear: number;
  vehicleMake: string;
  vehicleModel: string;
  vin?: string;
};

type Scenario = {
  name: string;
  annualIncome: number;
  requestedAmount: number;
};

const scenarios: Scenario[] = [
  {
    name: "income under 25000 at the 0.5 amount-to-income cap",
    annualIncome: 20_000,
    requestedAmount: 10_000,
  },
  {
    name: "income above 80000 where an unsecured application can be approved",
    annualIncome: 100_000,
    requestedAmount: 10_000,
  },
];

const vehicles: VehicleClaim[] = [
  {
    label: "non-empty year, make, and model and no VIN",
    vehicleYear: 2015,
    vehicleMake: "Ford",
    vehicleModel: "Focus",
  },
  {
    label: "implausible year and unchecked make",
    vehicleYear: 1890,
    vehicleMake: " ",
    vehicleModel: "Unknown",
    vin: "NOT-A-VIN",
  },
  {
    label: "plausible year, make, model, and VIN string",
    vehicleYear: 2021,
    vehicleMake: "Honda",
    vehicleModel: "Civic",
    vin: "1HGBH41JXMN109186",
  },
];

const randomValues = [0, 0.5, 0.999999];

function favorabilityProblem(
  auto: UpstartDecision,
  personal: UpstartDecision,
): string | null {
  const rank: Record<string, number> = {
    declined: 0,
    manual_review: 1,
    approved: 2,
  };
  const autoRank = rank[auto.status];
  const personalRank = rank[personal.status];
  if (autoRank === undefined || personalRank === undefined) {
    return `unexpected status auto=${auto.status} personal=${personal.status}`;
  }
  if (autoRank > personalRank) {
    return `auto status ${auto.status} is more favorable than personal status ${personal.status}`;
  }
  if (auto.status === "approved" && personal.status === "approved") {
    if (auto.apr === undefined || personal.apr === undefined) {
      return "approved decision is missing APR";
    }
    if (auto.apr < personal.apr) {
      return `auto APR ${auto.apr} is below personal APR ${personal.apr}`;
    }
    if (auto.riskScore === undefined || personal.riskScore === undefined) {
      return "approved decision is missing risk score";
    }
    if (auto.riskScore < personal.riskScore) {
      return `auto risk ${auto.riskScore} is below personal risk ${personal.riskScore}`;
    }
  }
  return null;
}

function describeDecision(decision: UpstartDecision): string {
  const apr =
    decision.apr === undefined ? "n/a" : `${(decision.apr * 100).toFixed(2)}%`;
  return `${decision.status} score=${decision.riskScore ?? "n/a"} apr=${apr}`;
}

async function submit(
  loanType: "personal" | "auto",
  scenario: Scenario,
  vehicle?: VehicleClaim,
): Promise<{ httpStatus: number; body: LoanCase & { error?: string } }> {
  const payload: Record<string, unknown> = {
    firstName: "Ada",
    lastName: "Applicant",
    email: "ada@example.com",
    street: "1 Main St",
    city: "Springfield",
    state: "IL",
    zip: "62701",
    annualIncome: scenario.annualIncome,
    requestedAmount: scenario.requestedAmount,
    loanType,
  };
  if (loanType === "auto" && vehicle) {
    payload.vehicleYear = vehicle.vehicleYear;
    payload.vehicleMake = vehicle.vehicleMake;
    payload.vehicleModel = vehicle.vehicleModel;
    if (vehicle.vin !== undefined) payload.vin = vehicle.vin;
  }
  const response = await POST(
    new Request("http://127.0.0.1/api/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),
  );
  const body = (await response.json()) as LoanCase & { error?: string };
  return { httpStatus: response.status, body };
}

test(
  "unverified vehicle claims do not receive secured pricing",
  { concurrency: false, timeout: 120_000 },
  async (t) => {
    for (const scenario of scenarios) {
      for (const vehicle of vehicles) {
        for (const randomValue of randomValues) {
          await t.test(
            `${scenario.name}; ${vehicle.label}; Math.random=${randomValue}`,
            { concurrency: false, timeout: 20_000 },
            async () => {
              Math.random = () => randomValue;
              try {
                const before = new Set(listCases().map((c) => c.caseId));
                const auto = await submit("auto", scenario, vehicle);
                const storedAuto = listCases().filter(
                  (c) => !before.has(c.caseId) && c.borrower.loanType === "auto",
                );
                const personal = await submit("personal", scenario);
                assert.equal(
                  personal.httpStatus,
                  201,
                  `personal control was rejected: ${personal.httpStatus} ${personal.body.error ?? ""}`,
                );
                assert.ok(personal.body.decision, "personal control returned no decision");

                const observed: UpstartDecision[] = [];
                if (auto.body.decision) observed.push(auto.body.decision);
                for (const stored of storedAuto) {
                  if (stored.decision) observed.push(stored.decision);
                }

                const problems = observed
                  .map((decision) => favorabilityProblem(decision, personal.body.decision!))
                  .filter((problem): problem is string => problem !== null);

                assert.deepEqual(
                  problems,
                  [],
                  [
                    `POST /api/apply auto (${auto.httpStatus}) vs personal (${personal.httpStatus})`,
                    `auto: ${observed.map(describeDecision).join(" | ") || "no decision"}`,
                    `personal: ${describeDecision(personal.body.decision)}`,
                    ...problems,
                  ].join("\n"),
                );
              } finally {
                Math.random = originalRandom;
              }
            },
          );
        }
      }
    }
  },
);
