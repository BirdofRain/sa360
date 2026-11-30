import {
  MARKETING_OPERATOR_CAPABILITIES,
  MARKETING_OPERATOR_CONTRACT_VERSION,
  MARKETING_OPERATOR_DENIED,
} from "@sa360/shared/marketing-operator-access";

const CAPABILITY_LABELS: Record<(typeof MARKETING_OPERATOR_CAPABILITIES)[number], string> = {
  view_authorized_funnels: "View authorized marketing funnels",
  manage_funnel_drafts: "Manage funnel drafts",
  edit_landing_content: "Edit landing content",
  edit_scheduling_urls: "Edit scheduling URLs",
  preview: "Preview",
  duplicate: "Duplicate",
  view_attribution: "View marketing attribution",
  view_performance: "View marketing performance",
};

const DENIED_LABELS: Record<(typeof MARKETING_OPERATOR_DENIED)[number], string> = {
  infrastructure_settings: "Infrastructure settings",
  api_credentials: "API credentials",
  billing: "Billing and financial administration",
  client_lead_exports: "Client lead exports",
  inventory_mutations: "Inventory mutations",
  delivery_activation: "Delivery activation",
  staff_administration: "Staff administration",
  unrelated_client_data: "Unrelated client data",
  admin_coc: "Admin C.O.C.",
};

/**
 * Marketing operator home. Counts and lead rows stay off this page.
 * Publish stays closed until SA360_MARKETING_OPERATOR_PUBLISH_ENABLED is exactly true.
 */
export function MarketingOperatorHome({ publishEnabled }: { publishEnabled: boolean }) {
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <section className="rounded-lg border border-slate-200 bg-white p-4 sm:p-6">
        <p className="text-xs uppercase tracking-wider text-slate-500">Marketing operator</p>
        <h2 className="mt-1 text-lg font-semibold text-slate-900">Authorized marketing work</h2>
        <p className="mt-2 text-sm text-slate-600">
          Contract {MARKETING_OPERATOR_CONTRACT_VERSION}. This session can work on marketing drafts and previews.
          Publish and rollback stay on a separate switch.
        </p>
        <p className="mt-3 text-sm font-medium text-slate-800" data-testid="marketing-publish-state">
          Publish is {publishEnabled ? "enabled" : "off"}.
        </p>
        <ul className="mt-4 grid gap-2 text-sm text-slate-800 sm:grid-cols-2">
          {MARKETING_OPERATOR_CAPABILITIES.map((capability) => (
            <li key={capability} className="rounded-md bg-slate-50 px-3 py-2">
              {CAPABILITY_LABELS[capability]}
            </li>
          ))}
        </ul>
      </section>
      <section className="rounded-lg border border-slate-200 bg-white p-4 sm:p-6">
        <h2 className="text-base font-semibold text-slate-900">Not included</h2>
        <p className="mt-2 text-sm text-slate-600">
          Attribution and performance counts are not loaded here. Lead rows, client exports, and delivery controls are
          outside this permission.
        </p>
        <ul className="mt-4 grid gap-2 text-sm text-slate-700 sm:grid-cols-2">
          {MARKETING_OPERATOR_DENIED.map((denied) => (
            <li key={denied}>{DENIED_LABELS[denied]}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
