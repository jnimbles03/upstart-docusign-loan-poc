// Versioned click-to-agree disclosure texts. The prepared clickwrap document
// carries the exact text of one version; the agree dialog renders that stored
// text and completion retains it (plus its sha256) on the envelope. Published
// versions must never be edited in place — add a new version instead.

export type DisclosureSection = { heading?: string; body: string };

export type Disclosure = {
  version: string;
  effectiveDate: string; // ISO date
  sections: DisclosureSection[];
};

export const ECONSENT_V1: Disclosure = {
  version: "econsent-2026-06-01",
  effectiveDate: "2026-06-01",
  sections: [
    {
      body: "Please read this Electronic Disclosures and E-Consent Agreement (“Agreement”) carefully before proceeding. It governs the electronic delivery of disclosures, notices, and records related to your loan from Springfield Community Bank (“we”, “us”, or “our”).",
    },
    {
      heading: "Consent to Electronic Records",
      body: "By agreeing, you consent to receive all communications, agreements, disclosures, and records relating to your loan in electronic form, including the loan agreement, Truth-in-Lending disclosures, and any adverse action notices. You agree that electronic delivery satisfies any legal requirement that such communications be in writing.",
    },
    {
      heading: "Consent to Electronic Signatures",
      body: "You agree that your electronic signature — whether applied by clicking an acceptance button or by an adopted signature — is the legal equivalent of your handwritten signature and is binding on all documents executed through this service.",
    },
    {
      heading: "Hardware and Software Requirements",
      body: "To access and retain electronic records you need a device with internet access, a current web browser, and a valid email address. You may request paper copies of any record at no charge by contacting Springfield Community Bank.",
    },
    {
      heading: "Withdrawing Consent",
      body: "You may withdraw your consent to electronic records at any time by contacting us. Withdrawing consent will not affect the legal validity of any documents signed or agreed to before the withdrawal.",
    },
    {
      heading: "Links to Other Web Sites",
      body: "The service may contain links to third-party web sites or services that are not owned or controlled by Springfield Community Bank. We have no control over, and assume no responsibility for, the content or practices of any third-party sites or services.",
    },
  ],
};

const DISCLOSURES: Record<string, Disclosure> = {
  [ECONSENT_V1.version]: ECONSENT_V1,
};

export function disclosureByVersion(version: string): Disclosure | undefined {
  return Object.prototype.hasOwnProperty.call(DISCLOSURES, version)
    ? DISCLOSURES[version]
    : undefined;
}

// Canonical text form: sections separated by a blank line, a heading (when
// present) on the line before its body.
export function renderDisclosureText(d: Disclosure): string {
  return d.sections
    .map((s) => (s.heading ? `${s.heading}\n${s.body}` : s.body))
    .join("\n\n");
}

// Inverse of renderDisclosureText, for displaying a stored disclosure.
export function parseDisclosureText(text: string): DisclosureSection[] {
  return text
    .split("\n\n")
    .filter((block) => block.trim().length > 0)
    .map((block) => {
      const nl = block.indexOf("\n");
      return nl === -1
        ? { body: block }
        : { heading: block.slice(0, nl), body: block.slice(nl + 1) };
    });
}
