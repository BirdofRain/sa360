import type { ReactNode } from "react";

export function FunnelUnavailable({ title, body }: { title: string; body: string }): ReactNode {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-4 py-10">
      <h1 className="text-xl font-semibold text-slate-900">{title}</h1>
      <p className="mt-2 text-base text-slate-700">{body}</p>
    </main>
  );
}
