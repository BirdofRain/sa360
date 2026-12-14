import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { FunnelShell } from "@/components/public-funnel/funnel-shell";
import { FunnelUnavailable } from "@/components/public-funnel/funnel-unavailable";
import { getCurrent, readEngineConfig } from "@/lib/public-funnel/funnel-engine-client";
import { DEFAULT_FUNNEL_SEGMENT, isFunnelEngineEnabled } from "@/lib/public-funnel/funnel-hosts";
import {
  forwardedIp,
  FUNNEL_NOTICES,
  FUNNEL_SESSION_COOKIE,
  FUNNEL_STARTED_MARKER,
  hasTrackingQuery,
  isValidFunnelSegment,
  parseNotice,
  requestHost,
} from "@/lib/public-funnel/funnel-request";

export const dynamic = "force-dynamic";

type PageProps = {
  params: Promise<{ funnelKey: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function startUrl(segment: string, search: Record<string, string | string[] | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (key === FUNNEL_STARTED_MARKER || key === "notice") continue;
    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) params.append(key, item);
  }
  const query = params.toString();
  return `/funnel/${segment}/start${query ? `?${query}` : ""}`;
}

export default async function FunnelPage({ params, searchParams }: PageProps) {
  if (!isFunnelEngineEnabled()) notFound();
  const { funnelKey: segment } = await params;
  if (segment !== DEFAULT_FUNNEL_SEGMENT && !isValidFunnelSegment(segment)) notFound();

  const search = await searchParams;
  const requestHeaders = await headers();
  const host = requestHost(requestHeaders);
  if (!host) notFound();

  const config = readEngineConfig();
  if (!config) {
    return <FunnelUnavailable title="Temporarily unavailable" body="Please try again in a few minutes." />;
  }

  const token = (await cookies()).get(FUNNEL_SESSION_COOKIE)?.value;
  const searchKeys = Object.keys(search);

  if (!token) {
    if (searchKeys.includes(FUNNEL_STARTED_MARKER)) {
      return (
        <FunnelUnavailable
          title="Cookies are required"
          body="This form keeps your progress in a cookie so it can resume if you refresh. Please allow cookies for this site and reload."
        />
      );
    }
    redirect(startUrl(segment, search));
  }
  if (hasTrackingQuery(searchKeys)) redirect(startUrl(segment, search));

  const ip = forwardedIp(requestHeaders);
  const userAgent = requestHeaders.get("user-agent") ?? undefined;
  const result = await getCurrent(config, {
    host,
    sessionToken: token,
    ...(ip ? { ip } : {}),
    ...(userAgent ? { userAgent } : {}),
  });

  switch (result.kind) {
    case "ok":
    case "conflict":
    case "rejected": {
      const noticeKey = parseNotice(typeof search.notice === "string" ? search.notice : undefined);
      return (
        <FunnelShell
          view={result.view}
          segment={segment}
          notice={noticeKey ? FUNNEL_NOTICES[noticeKey] : undefined}
        />
      );
    }
    case "gone":
      redirect(`/funnel/${segment}/start`);
    case "not_found":
      notFound();
    case "rate_limited":
      return <FunnelUnavailable title="Please wait a moment" body={FUNNEL_NOTICES.rate_limited} />;
    case "unavailable":
      return <FunnelUnavailable title="Temporarily unavailable" body={FUNNEL_NOTICES.unavailable} />;
  }
}
