import type { FunnelStepView } from "@sa360/shared/public-funnel-view";

export const TEST_TOKEN = "A".repeat(43);
export const TEST_KEY = "k".repeat(40);

export function viewFixture(overrides: Partial<FunnelStepView> = {}): FunnelStepView {
  return {
    status: "active",
    revision: 0,
    brand: {
      displayName: "Demo Senior Benefits",
      legalEntityName: "Demo Senior Benefits (synthetic)",
      theme: { primaryColor: "#0b5cab", accentColor: "#f2a900" },
      privacyPolicyUrl: "/funnel/default/legal/privacy",
      termsUrl: "/funnel/default/legal/terms",
    },
    presentation: { headline: "Final expense coverage", subheadline: "Synthetic demo", offerBullets: ["No exam"] },
    progress: { percent: 10 },
    canGoBack: false,
    step: { key: "zip", type: "zip", prompt: "What is your ZIP code?" },
    ...overrides,
  };
}

export type FakeCall = { url: string; method: string; headers: Record<string, string>; body?: unknown };

export function fakeEngine(
  responder: (call: FakeCall) => { status: number; body?: unknown; headers?: Record<string, string>; raw?: string } | Error
) {
  const calls: FakeCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) headers[key.toLowerCase()] = value;
    const call: FakeCall = {
      url: String(input),
      method: init?.method ?? "GET",
      headers,
      ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}),
    };
    calls.push(call);
    const reply = responder(call);
    if (reply instanceof Error) throw reply;
    return new Response(reply.raw ?? (reply.body === undefined ? null : JSON.stringify(reply.body)), {
      status: reply.status,
      headers: { "content-type": "application/json", ...(reply.headers ?? {}) },
    });
  }) as typeof fetch;
  return { calls, fetchImpl };
}
