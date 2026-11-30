// Vehicle collateral verification. Secured (auto) pricing depends on the
// result, so it must come from an authoritative source — VIN check-digit +
// decode, plausible model year, and a title/registration lookup that ties the
// vehicle to the applicant — never from the vehicle fields on the application.
//
// No such source is integrated in this POC, so nothing is verified and auto
// applications are underwritten and priced as unsecured.

import type { BorrowerInput, VerifiedCollateral } from "@/lib/types";

export async function verifyVehicleCollateral(
  borrower: BorrowerInput,
): Promise<VerifiedCollateral | null> {
  return null;
}
