import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "Benefits information (synthetic demo)",
  description: "Synthetic proof of concept funnel. No real offers or leads.",
  robots: { index: false, follow: false },
};

export default function FunnelLayout({ children }: { children: ReactNode }) {
  return children;
}
