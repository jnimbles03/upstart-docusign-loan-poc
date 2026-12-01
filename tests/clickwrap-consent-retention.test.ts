/**
 * Spec for the clickwrap e-consent record.
 *
 * The agree dialog and the case file must describe the same disclosure.
 * Completing a clickwrap stores that text, a version id, and a sha256 of the
 * text. The sign handler refuses when the retained disclosure is missing or
 * no longer matches, and it ignores any consent text supplied by the caller.
 *
 * These tests fail while completion can mark the disclosure agreed without
 * retaining the language the dialog showed.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mock, test } from "node:test";
import { JSDOM } from "jsdom";

const dom = new JSDOM(
  "<!doctype html><html><body></body></html>",
  { url: "http://localhost:3000/", pretendToBeVisual: true },
);
const { window } = dom;

function installGlobal(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, {
    configurable: true,
    writable: true,
    value,
  });
}

installGlobal("window", window);
installGlobal("document", window.document);
installGlobal("navigator", window.navigator);
for (const name of [
  "HTMLElement",
  "HTMLButtonElement",
  "Element",
  "Node",
  "DocumentFragment",
  "Event",
  "MouseEvent",
] as const) {
  installGlobal(name, window[name]);
}
installGlobal("MutationObserver", window.MutationObserver);
installGlobal("getComputedStyle", window.getComputedStyle.bind(window));
Object.defineProperty(window.document, "hidden", {
  configurable: true,
  get: () => true,
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

mock.module("next/navigation", {
  namedExports: {
    useRouter() {
      return {
        push() {},
        replace() {},
        prefetch() {},
        back() {},
      };
    },
  },
});

type Envelope = {
  envelopeId: string;
  name: string;
  documentId: string;
  method?: string;
  status: string;
  completedAt?: string;
  consentText?: string;
  consentVersion?: string;
  consentHash?: string;
};

type StoredDoc = {
  documentId: string;
  name: string;
  templateId: string;
  preview: string;
};

type LoanCase = {
  caseId: string;
  decision: { status: string } | null;
  envelopes: Envelope[];
  workspace: { documents: StoredDoc[] } | null;
};

type RouteHandler = (
  req: Request,
  ctx: { params: { caseId: string } },
) => Promise<Response>;

const CONSENT_PHRASES = [
  "Consent to Electronic Records",
  "Consent to Electronic Signatures",
  "Withdrawing Consent",
  "Hardware and Software Requirements",
];

let activeCaseId = "";

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function clickwrapOf(c: LoanCase): { env: Envelope; doc: StoredDoc } {
  const envs = c.envelopes.filter((e) => e.method === "clickwrap");
  assert.equal(envs.length, 1, "expected one clickwrap envelope");
  const env = envs[0];
  const doc = c.workspace?.documents.find((d) => d.documentId === env.documentId);
  assert.ok(doc, "clickwrap envelope has no retained document");
  return { env, doc };
}

async function applyRoute(): Promise<RouteHandler> {
  const mod = (await import("../src/app/api/apply/route")) as { POST: RouteHandler };
  return mod.POST;
}

async function acceptRoute(): Promise<RouteHandler> {
  const mod = (await import("../src/app/api/case/[caseId]/accept/route")) as {
    POST: RouteHandler;
  };
  return mod.POST;
}

async function caseRoute(): Promise<{ GET: RouteHandler; POST: RouteHandler }> {
  return (await import("../src/app/api/case/[caseId]/route")) as {
    GET: RouteHandler;
    POST: RouteHandler;
  };
}

async function readCase(caseId: string): Promise<LoanCase> {
  const { GET } = await caseRoute();
  const res = await GET(new Request(`http://localhost/api/case/${caseId}`), {
    params: { caseId },
  });
  assert.equal(res.status, 200);
  return (await res.json()) as LoanCase;
}

async function postSign(
  caseId: string,
  envelopeId: string,
  body?: string,
): Promise<Response> {
  const url = new URL(`http://localhost/api/case/${caseId}`);
  url.searchParams.set("envelopeId", envelopeId);
  const { POST } = await caseRoute();
  return POST(
    new Request(url, {
      method: "POST",
      headers: body ? { "content-type": "application/json" } : undefined,
      body,
    }),
    { params: { caseId } },
  );
}

globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const raw =
    typeof input === "string"
      ? input
      : input instanceof URL
        ? input.href
        : input.url;
  const url = new URL(raw, "http://localhost");
  const caseId = activeCaseId;
  const { GET, POST } = await caseRoute();
  if (url.pathname === `/api/case/${caseId}` && (init?.method ?? "GET").toUpperCase() === "GET") {
    return GET(new Request(url), { params: { caseId } });
  }
  if (url.pathname === `/api/case/${caseId}` && (init?.method ?? "GET").toUpperCase() === "POST") {
    return POST(new Request(url, { method: "POST" }), { params: { caseId } });
  }
  return new Response(JSON.stringify({ error: `unexpected fetch ${url.pathname}` }), {
    status: 500,
  });
};

async function openApprovedCase(loanType: "personal" | "auto"): Promise<LoanCase> {
  const borrower: Record<string, unknown> = {
    firstName: loanType === "auto" ? "Grace" : "Ada",
    lastName: loanType === "auto" ? "Hopper" : "Lovelace",
    email: loanType === "auto" ? "grace@example.com" : "ada@example.com",
    street: "1 Market Street",
    city: "Springfield",
    state: "IL",
    zip: "62701",
    annualIncome: 96000,
    loanType,
    requestedAmount: loanType === "auto" ? 12000 : 8000,
  };
  if (loanType === "auto") {
    borrower.vehicleYear = 2020;
    borrower.vehicleMake = "Honda";
    borrower.vehicleModel = "Civic";
    borrower.vehicleMileage = 15000;
    borrower.vin = "1HGBH41JXMN109186";
  }

  const apply = await applyRoute();
  const createdRes = await apply(
    new Request("http://localhost/api/apply", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(borrower),
    }),
    { params: { caseId: "" } },
  );
  assert.equal(createdRes.status, 201, await createdRes.clone().text());
  const created = (await createdRes.json()) as LoanCase;
  assert.equal(
    created.decision?.status,
    "approved",
    `fixture must be approved, got ${created.decision?.status}`,
  );

  const accept = await acceptRoute();
  const acceptedRes = await accept(
    new Request(`http://localhost/api/case/${created.caseId}/accept`, { method: "POST" }),
    { params: { caseId: created.caseId } },
  );
  assert.equal(acceptedRes.status, 200, await acceptedRes.clone().text());
  return (await acceptedRes.json()) as LoanCase;
}

function buttonByText(text: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find((button) =>
    (button.textContent ?? "").includes(text),
  );
  assert.ok(
    found && found.tagName === "BUTTON",
    `button not found: ${text}\n${document.body.textContent?.slice(0, 400)}`,
  );
  return found;
}

function agreementFromDialog(): string {
  const pane = document.querySelector(".overflow-y-auto");
  assert.ok(pane, "agree dialog did not render the disclosure pane");
  const clone = pane.cloneNode(true) as HTMLElement;
  for (const paragraph of [...clone.querySelectorAll("p")]) {
    const text = (paragraph.textContent ?? "").replace(/\s+/g, " ").trim();
    if (text === "DEMONSTRATION PURPOSES ONLY" || text.startsWith("Last updated:")) {
      paragraph.remove();
    }
  }
  return normalize(clone.textContent ?? "");
}

async function shownDisclosure(caseId: string): Promise<string> {
  activeCaseId = caseId;
  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
    const page = (await import("../src/app/status/[caseId]/page")) as {
      default: (props: { params: { caseId: string } }) => React.ReactNode;
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await React.act(async () => {
        root.render(
          React.createElement(page.default, { params: { caseId } }),
        );
      });
    await React.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await React.act(async () => {
      buttonByText("Go to your tasks").click();
    });
    await React.act(async () => {
      buttonByText("Review and agree").click();
    });
    const agreement = agreementFromDialog();
    for (const phrase of CONSENT_PHRASES) {
      assert.match(
        agreement,
        new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
        `agree dialog is missing “${phrase}”`,
      );
    }
    assert.ok(agreement.length > 200, "agree dialog disclosure is too short to be the e-consent");
    return agreement;
  } finally {
    await React.act(async () => {
      root.unmount();
    });
    container.remove();
  }
}

function assertRetainedSnapshot(env: Envelope, doc: StoredDoc, shown: string) {
  assert.equal(
    normalize(doc.preview),
    shown,
    "retained document body is not the disclosure the agree dialog showed",
  );
  assert.equal(env.status, "completed");
  assert.equal(typeof env.completedAt, "string");
  assert.equal(typeof env.consentText, "string");
  assert.equal(
    normalize(env.consentText ?? ""),
    shown,
    "completed envelope does not store the disclosure that was shown",
  );
  assert.equal(
    normalize(doc.preview),
    normalize(env.consentText ?? ""),
    "document body and envelope snapshot diverged",
  );
  assert.equal(typeof env.consentVersion, "string");
  assert.ok(env.consentVersion && env.consentVersion.trim().length > 0, "consentVersion missing");
  assert.equal(
    env.consentHash,
    sha256(env.consentText ?? ""),
    "consentHash is not the sha256 of the stored consent text",
  );
  for (const phrase of CONSENT_PHRASES) {
    assert.match(env.consentText ?? "", new RegExp(phrase));
  }
}

test(
  "personal clickwrap agreement retains the disclosure the dialog showed",
  { timeout: 60_000 },
  async () => {
    const opened = await openApprovedCase("personal");
    const shown = await shownDisclosure(opened.caseId);
    const before = clickwrapOf(await readCase(opened.caseId));
    assert.equal(
      normalize(before.doc.preview),
      shown,
      "document prepared before agreement is not the disclosure the dialog shows",
    );

    activeCaseId = opened.caseId;
    const React = await import("react");
    const { createRoot } = await import("react-dom/client");
    const page = (await import("../src/app/status/[caseId]/page")) as {
      default: (props: { params: { caseId: string } }) => React.ReactNode;
    };
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
      await React.act(async () => {
        root.render(React.createElement(page.default, { params: { caseId: opened.caseId } }));
      });
      await React.act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      await React.act(async () => {
        buttonByText("Go to your tasks").click();
      });
      await React.act(async () => {
        buttonByText("Review and agree").click();
      });
      await React.act(async () => {
        buttonByText("AGREE").click();
      });
      await React.act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
    } finally {
      await React.act(async () => {
        root.unmount();
      });
      container.remove();
    }

    const saved = clickwrapOf(await readCase(opened.caseId));
    assertRetainedSnapshot(saved.env, saved.doc, shown);
    const esign = (await readCase(opened.caseId)).envelopes.find((e) => e.method === "esign");
    assert.equal(esign?.status, "sent");
  },
);

test(
  "auto clickwrap agreement ignores caller-supplied consent text",
  { timeout: 60_000 },
  async () => {
    const opened = await openApprovedCase("auto");
    const shown = await shownDisclosure(opened.caseId);
    const before = clickwrapOf(await readCase(opened.caseId));
    assert.equal(normalize(before.doc.preview), shown);

    const forged = JSON.stringify({
      consentText: "I agree to a different disclosure than the one on screen.",
      consentVersion: "attacker-version",
      consentHash: sha256("I agree to a different disclosure than the one on screen."),
    });
    const res = await postSign(opened.caseId, before.env.envelopeId, forged);
    assert.equal(res.status, 200, await res.clone().text());
    const saved = clickwrapOf(await readCase(opened.caseId));
    assertRetainedSnapshot(saved.env, saved.doc, shown);
    assert.doesNotMatch(saved.env.consentText ?? "", /different disclosure/);
    assert.notEqual(saved.env.consentVersion, "attacker-version");
  },
);

test(
  "sign API refuses a clickwrap whose retained disclosure is a different summary",
  { timeout: 60_000 },
  async () => {
    const opened = await openApprovedCase("personal");
    const { getCase, saveCase } = await import("../src/lib/store");
    const stored = getCase(opened.caseId);
    assert.ok(stored);
    const target = clickwrapOf(stored);
    const replacement =
      "Principal: $8,000\nAPR: 9.99%\nThis summary is not the electronic-records consent.";
    target.doc.preview = replacement;
    delete target.env.consentText;
    delete target.env.consentVersion;
    delete target.env.consentHash;
    saveCase(stored);

    const res = await postSign(opened.caseId, target.env.envelopeId);
    assert.equal(res.status, 409, await res.clone().text());

    const saved = clickwrapOf(await readCase(opened.caseId));
    assert.equal(saved.env.status, "sent");
    assert.equal(saved.env.completedAt, undefined);
    assert.equal(saved.env.consentText, undefined);
    assert.equal(saved.env.consentHash, undefined);
    assert.equal(saved.env.consentVersion, undefined);
    assert.equal(saved.doc.preview, replacement);
    const esign = (await readCase(opened.caseId)).envelopes.find((e) => e.method === "esign");
    assert.equal(esign?.status, "sent");
  },
);

test(
  "sign API does not complete a clickwrap from a disclosure that changes before save",
  { timeout: 60_000 },
  async () => {
    const opened = await openApprovedCase("personal");
    const shown = await shownDisclosure(opened.caseId);
    const before = clickwrapOf(await readCase(opened.caseId));
    const { getCase, saveCase } = await import("../src/lib/store");

    const realSetTimeout = globalThis.setTimeout;
    let swapped = false;
    globalThis.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
      if (!swapped && typeof ms === "number" && ms >= 300) {
        swapped = true;
        const stored = getCase(opened.caseId);
        assert.ok(stored);
        const live = clickwrapOf(stored);
        live.doc.preview =
          "Principal: $8,000\nAPR: 9.99%\nThis summary is not the electronic-records consent.";
        delete live.env.consentText;
        delete live.env.consentHash;
        delete live.env.consentVersion;
        saveCase(stored);
      }
      return realSetTimeout(fn as () => void, ms, ...(args as []));
    }) as unknown as typeof setTimeout;

    try {
      await postSign(opened.caseId, before.env.envelopeId);
    } finally {
      globalThis.setTimeout = realSetTimeout;
    }

    const saved = clickwrapOf(await readCase(opened.caseId));
    if (saved.env.status === "completed") {
      assertRetainedSnapshot(saved.env, saved.doc, shown);
    } else {
      assert.equal(saved.env.status, "sent");
      assert.equal(saved.env.completedAt, undefined);
      assert.notEqual(normalize(saved.doc.preview), shown);
    }
  },
);
