"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CheckCircle2,
  Clock3,
  Lock,
  MapPin,
  Shield,
  Sparkles,
} from "lucide-react";

import {
  publicPreviewRegisterHref,
  writePublicLeadPrefill,
} from "@/lib/public-site/lead-request-handoff";
import {
  clampPublicLeadQuantity,
  createEmptyPublicLeadPreviewDraft,
  PUBLIC_FEATURED_STATE_CODES,
  PUBLIC_LEAD_QUANTITY_PRESETS,
  PUBLIC_PORTAL_INVITE_HREF,
  PUBLIC_PORTAL_SIGN_IN_HREF,
  PUBLIC_VETERAN_FRESHNESS_OPTIONS,
  publicPreviewContinueHref,
  publicPreviewSummary,
  publicStateOptions,
  togglePublicPreviewState,
  type PublicLeadPreviewDraft,
} from "@/lib/public-site/lead-request-preview";

import {
  AGED_VET_LANDING_DEFAULTS,
  type AgedVetLandingContent,
} from "@sa360/shared";

import { PublicSiteHeader } from "./public-site-header";

export function AgedVetLanding({
  content = AGED_VET_LANDING_DEFAULTS,
}: {
  content?: AgedVetLandingContent;
}) {
  const [draft, setDraft] = useState<PublicLeadPreviewDraft>(createEmptyPublicLeadPreviewDraft);
  const [showAllStates, setShowAllStates] = useState(false);
  const allStates = useMemo(() => publicStateOptions(), []);
  const featured = useMemo(() => {
    const featuredSet = new Set<string>(PUBLIC_FEATURED_STATE_CODES);
    return allStates.filter((option) => featuredSet.has(option.value));
  }, [allStates]);
  const visibleStates = showAllStates ? allStates : featured;
  const summary = publicPreviewSummary(draft);
  const continueHref = publicPreviewContinueHref(draft);
  const registerHref = publicPreviewRegisterHref(draft);

  function persistDraft(next: PublicLeadPreviewDraft = draft) {
    writePublicLeadPrefill(next);
  }

  function setQuantity(value: number) {
    setDraft((current) => {
      const next = { ...current, quantity: clampPublicLeadQuantity(value) };
      persistDraft(next);
      return next;
    });
  }

  return (
    <div className="avl-shell relative min-h-dvh overflow-hidden">
      <PublicSiteHeader
        content={{
          brandName: content.brandName,
          brandTagline: content.brandTagline,
          previewLabel: content.headerPreviewLabel,
          howItWorksLabel: content.headerHowItWorksLabel,
          primaryCtaLabel: content.headerPrimaryCtaLabel,
          secondaryCtaLabel: content.headerSecondaryCtaLabel,
          showPreviewLink: content.sections.preview,
          showHowItWorksLink: content.sections.howItWorks,
        }}
      />

      <main className="relative mx-auto max-w-6xl px-4 pb-20 sm:px-6">
        <section className="grid gap-10 py-10 lg:grid-cols-[1.1fr_0.9fr] lg:items-center lg:py-16">
          <div className="space-y-6">
            <p className="inline-flex items-center gap-2 rounded-full border border-[#e4c36a]/30 bg-[#e4c36a]/10 px-3 py-1 text-xs font-medium uppercase tracking-[0.16em] text-[#e4c36a]">
              <Sparkles className="size-3.5" aria-hidden />
              {content.heroEyebrow}
            </p>
            <h1 className="max-w-xl text-4xl font-semibold tracking-tight text-white sm:text-5xl lg:text-[3.4rem] lg:leading-[1.08]">
              {content.heroHeadline}
            </h1>
            <p className="max-w-xl text-base leading-relaxed text-[#b7c7d6] sm:text-lg">
              {content.heroSubheading}
            </p>
            <div className="flex flex-col gap-3 sm:flex-row">
              <Link
                href={registerHref}
                onClick={() => persistDraft()}
                className="inline-flex min-h-12 items-center justify-center rounded-full bg-[#e4c36a] px-6 text-sm font-semibold text-[#071422] hover:bg-[#f3d98a]"
              >
                {content.heroPrimaryCtaLabel}
                <ArrowRight className="ml-2 size-4" aria-hidden />
              </Link>
              <Link
                href={PUBLIC_PORTAL_SIGN_IN_HREF}
                className="inline-flex min-h-12 items-center justify-center rounded-full border border-white/20 px-6 text-sm font-semibold text-white hover:bg-white/5"
              >
                {content.heroSecondaryCtaLabel}
              </Link>
            </div>
            {content.sections.heroProof ? (
              <ul className="grid gap-3 pt-2 text-sm text-[#c5d3e0] sm:grid-cols-3">
                {content.proofPoints.map((point, index) => {
                  const Icon = [Shield, MapPin, Lock][index] ?? Shield;
                  return (
                    <li key={point.id} className="flex items-start gap-2">
                      <Icon className="mt-0.5 size-4 shrink-0 text-[#e4c36a]" aria-hidden />
                      {point.text}
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </div>

          {content.sections.aside ? (
          <aside className="avl-card relative overflow-hidden rounded-3xl p-5 sm:p-6" aria-label="Why agents switch">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#e4c36a]">
              {content.asideEyebrow}
            </p>
            <h2 className="mt-2 text-2xl font-semibold tracking-tight text-white">
              {content.asideHeadline}
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-[#b7c7d6]">
              {content.asideBody}
            </p>
            <dl className="mt-6 grid grid-cols-3 gap-3 text-center">
              {content.stats.map((stat) => (
                <div key={stat.id} className="rounded-2xl border border-white/10 bg-white/5 px-2 py-3">
                  <dt className="text-[11px] uppercase tracking-wide text-[#9bb0c3]">{stat.label}</dt>
                  <dd className="mt-1 text-sm font-semibold text-white">{stat.value}</dd>
                </div>
              ))}
            </dl>
          </aside>
          ) : null}
        </section>

        {content.sections.preview ? (
        <section id="preview" className="scroll-mt-24 space-y-6">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#e4c36a]">
                {content.previewEyebrow}
              </p>
              <h2 className="mt-1 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
                {content.previewHeadline}
              </h2>
              <p className="mt-2 max-w-2xl text-sm text-[#b7c7d6]">{content.previewDescription}</p>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-[1.15fr_0.85fr]">
            <div className="avl-card space-y-8 rounded-3xl p-5 sm:p-7">
              <fieldset>
                <legend className="text-sm font-semibold text-white">States</legend>
                <p className="mt-1 text-xs text-[#9bb0c3]">Select every licensed state you want filled.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {visibleStates.map((option) => {
                    const selected = draft.states.includes(option.value);
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={selected}
                        aria-label={option.label}
                        data-selected={selected}
                        className="avl-chip min-h-10 rounded-full border border-white/15 px-3 text-sm text-[#d7e3ee] transition hover:border-[#e4c36a]/50"
                        onClick={() =>
                          setDraft((current) => {
                            const next = {
                              ...current,
                              states: togglePublicPreviewState(current.states, option.value),
                            };
                            persistDraft(next);
                            return next;
                          })
                        }
                      >
                        {option.value}
                        <span className="sr-only">{option.label}</span>
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  className="mt-3 min-h-10 text-sm font-medium text-[#e4c36a] underline-offset-4 hover:underline"
                  onClick={() => setShowAllStates((value) => !value)}
                >
                  {showAllStates ? "Show featured states" : "Show all states"}
                </button>
              </fieldset>

              <fieldset>
                <legend className="text-sm font-semibold text-white">Quantity</legend>
                <div className="mt-3 flex flex-wrap gap-2">
                  {PUBLIC_LEAD_QUANTITY_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      aria-pressed={draft.quantity === preset}
                      aria-label={`${preset} leads`}
                      data-selected={draft.quantity === preset}
                      className="avl-chip min-h-10 rounded-full border border-white/15 px-4 text-sm text-[#d7e3ee] hover:border-[#e4c36a]/50"
                      onClick={() => setQuantity(preset)}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <label className="mt-3 block text-xs text-[#9bb0c3]" htmlFor="avl-qty">
                  Custom quantity
                </label>
                <input
                  id="avl-qty"
                  type="number"
                  min={1}
                  max={1_000_000}
                  value={draft.quantity}
                  onChange={(event) => setQuantity(Number(event.target.value))}
                  className="mt-1 h-11 w-full max-w-xs rounded-xl border border-white/15 bg-white/5 px-3 text-white outline-none ring-[#e4c36a] focus:ring-2"
                />
              </fieldset>

              <fieldset>
                <legend className="text-sm font-semibold text-white">Freshness / age bucket</legend>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  {PUBLIC_VETERAN_FRESHNESS_OPTIONS.map((option) => {
                    const selected = draft.freshnessId === option.id;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={selected}
                        aria-label={`${option.label}. ${option.description}`}
                        data-selected={selected}
                        className="avl-fresh rounded-2xl border border-white/12 p-4 text-left hover:border-[#e4c36a]/40"
                        onClick={() =>
                          setDraft((current) => {
                            const next = { ...current, freshnessId: option.id };
                            persistDraft(next);
                            return next;
                          })
                        }
                      >
                        <span className="flex items-center gap-2 text-sm font-semibold text-white">
                          <Clock3 className="size-4 text-[#e4c36a]" aria-hidden />
                          {option.label}
                        </span>
                        <span className="mt-2 block text-xs leading-relaxed text-[#9bb0c3]">
                          {option.description}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            </div>

            <div className="avl-card flex flex-col justify-between rounded-3xl p-5 sm:p-7">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#e4c36a]">
                  Request ticket
                </p>
                <h3 className="mt-2 text-xl font-semibold text-white">{content.previewTicketTitle}</h3>
                <dl className="mt-5 space-y-3 text-sm">
                  <div className="flex justify-between gap-3 border-b border-white/10 pb-3">
                    <dt className="text-[#9bb0c3]">Lead type</dt>
                    <dd className="font-medium text-white">{summary.niche}</dd>
                  </div>
                  <div className="flex justify-between gap-3 border-b border-white/10 pb-3">
                    <dt className="text-[#9bb0c3]">Quantity</dt>
                    <dd className="font-medium text-white">{summary.quantity}</dd>
                  </div>
                  <div className="flex justify-between gap-3 border-b border-white/10 pb-3">
                    <dt className="text-[#9bb0c3]">Freshness</dt>
                    <dd className="text-right font-medium text-white">{summary.freshness}</dd>
                  </div>
                  <div className="flex justify-between gap-3">
                    <dt className="text-[#9bb0c3]">States</dt>
                    <dd className="max-w-[65%] text-right font-medium text-white">{summary.states}</dd>
                  </div>
                </dl>
                <p className="mt-5 rounded-xl border border-[#e4c36a]/25 bg-[#e4c36a]/10 px-3 py-2 text-xs leading-relaxed text-[#f8e7b0]">
                  {summary.chargeCopy}
                </p>
              </div>
              <Link
                href={continueHref}
                onClick={() => persistDraft()}
                className="mt-6 inline-flex min-h-12 items-center justify-center rounded-full bg-white px-5 text-sm font-semibold text-[#071422] hover:bg-[#f4f1ea]"
              >
                {content.previewContinueCtaLabel}
                <ArrowRight className="ml-2 size-4" aria-hidden />
              </Link>
            </div>
          </div>
        </section>
        ) : null}

        {content.sections.howItWorks ? (
        <section id="how-it-works" className="scroll-mt-24 mt-16 space-y-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#e4c36a]">
              {content.howItWorksEyebrow}
            </p>
            <h2 className="mt-1 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
              {content.howItWorksHeadline}
            </h2>
          </div>
          <ol className="grid gap-4 md:grid-cols-5">
            {content.steps.map((step, index) => (
              <li key={step.id} className="avl-card rounded-2xl p-4">
                <p className="text-xs font-semibold text-[#e4c36a]">0{index + 1}</p>
                <h3 className="mt-2 text-base font-semibold text-white">{step.title}</h3>
                <p className="mt-2 text-xs leading-relaxed text-[#9bb0c3]">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>
        ) : null}

        {content.sections.getStarted ? (
        <section id="get-started" className="scroll-mt-24 mt-16 grid gap-6 lg:grid-cols-2">
          <div className="avl-card rounded-3xl p-6 sm:p-8">
            <h2 className="text-2xl font-semibold text-white">{content.inviteHeadline}</h2>
            <p className="mt-2 text-sm leading-relaxed text-[#b7c7d6]">
              <InviteBody body={content.inviteBody} />
            </p>
            <div className="mt-6 flex flex-col gap-3 sm:flex-row">
              <Link
                href={PUBLIC_PORTAL_SIGN_IN_HREF}
                className="inline-flex min-h-12 items-center justify-center rounded-full bg-[#e4c36a] px-5 text-sm font-semibold text-[#071422] hover:bg-[#f3d98a]"
              >
                {content.invitePrimaryCtaLabel}
              </Link>
              <Link
                href={PUBLIC_PORTAL_INVITE_HREF}
                onClick={() => persistDraft()}
                className="inline-flex min-h-12 items-center justify-center rounded-full border border-white/20 px-5 text-sm font-semibold text-white hover:bg-white/5"
              >
                {content.inviteSecondaryCtaLabel}
              </Link>
            </div>
          </div>

          <div className="avl-card rounded-3xl p-6 sm:p-8">
            <h2 className="text-2xl font-semibold text-white">{content.accountHeadline}</h2>
            <p className="mt-2 text-sm leading-relaxed text-[#b7c7d6]">{content.accountBody}</p>
            <ul className="mt-5 space-y-2 text-sm text-[#d7e3ee]">
              {content.accountBullets.map((item) => (
                <li key={item.id} className="flex gap-2">
                  <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-[#e4c36a]" aria-hidden />
                  {item.text}
                </li>
              ))}
            </ul>
            <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:items-center">
              <Link
                href={registerHref}
                onClick={() => persistDraft()}
                className="inline-flex min-h-12 items-center justify-center rounded-full bg-[#e4c36a] px-5 text-sm font-semibold text-[#071422] hover:bg-[#f3d98a]"
              >
                {content.accountPrimaryCtaLabel}
              </Link>
              {content.sections.preview ? (
                <a
                  href="#preview"
                  className="inline-flex min-h-12 items-center text-sm font-semibold text-[#e4c36a] underline-offset-4 hover:underline"
                >
                  {content.accountSecondaryCtaLabel}
                </a>
              ) : null}
            </div>
          </div>
        </section>
        ) : null}

        {content.sections.faq ? (
          <section id="faq" className="scroll-mt-24 mt-16 space-y-6">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#e4c36a]">{content.faqEyebrow}</p>
              <h2 className="mt-1 text-2xl font-semibold tracking-tight text-white sm:text-3xl">{content.faqHeadline}</h2>
            </div>
            <div className="grid gap-4">
              {content.faqItems.map((item) => (
                <article key={item.id} className="avl-card rounded-2xl p-5">
                  <h3 className="text-base font-semibold text-white">{item.question}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-[#b7c7d6]">{item.answer}</p>
                </article>
              ))}
            </div>
          </section>
        ) : null}

        {content.sections.testimonials ? (
          <section id="testimonials" className="scroll-mt-24 mt-16 space-y-6">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#e4c36a]">
                {content.testimonialsEyebrow}
              </p>
              <h2 className="mt-1 text-2xl font-semibold tracking-tight text-white sm:text-3xl">
                {content.testimonialsHeadline}
              </h2>
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              {content.testimonials.map((item) => (
                <figure key={item.id} className="avl-card rounded-2xl p-5">
                  <blockquote className="text-sm leading-relaxed text-[#d7e3ee]">{item.quote}</blockquote>
                  <figcaption className="mt-4 text-sm font-semibold text-white">
                    {item.name}
                    {item.role ? <span className="mt-1 block text-xs font-normal text-[#9bb0c3]">{item.role}</span> : null}
                  </figcaption>
                </figure>
              ))}
            </div>
          </section>
        ) : null}
      </main>

      <footer className="relative border-t border-white/10 px-4 py-8 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 text-sm text-[#9bb0c3] sm:flex-row sm:items-center sm:justify-between">
          <p>{content.footerPrimary}</p>
          <p>{content.footerSecondary}</p>
        </div>
      </footer>
    </div>
  );
}

function InviteBody({ body }: { body: string }) {
  const token = "/portal/invite";
  const index = body.indexOf(token);
  if (index < 0) return body;
  return (
    <>
      {body.slice(0, index)}
      <span className="text-white">{token}</span>
      {body.slice(index + token.length)}
    </>
  );
}
