import type { ReactNode } from "react";

export function LegalPage({
  title,
  intro,
  updated,
  children,
}: {
  title: string;
  intro: string;
  updated?: string;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-14 sm:px-6 sm:py-16">
      <p className="type-eyebrow text-muted-foreground">Policy</p>
      <h1 className="type-h2 mt-3 text-foreground">{title}</h1>
      <p className="type-lead mt-4">{intro}</p>
      {updated ? (
        <p className="mt-3 font-mono text-[0.6875rem] text-muted-foreground">Last updated {updated}</p>
      ) : null}
      <div className="mt-10 space-y-9">{children}</div>
    </div>
  );
}

export function LegalSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="type-h3 text-foreground">{title}</h2>
      <div className="mt-2.5 space-y-3 text-sm leading-relaxed text-muted-foreground">{children}</div>
    </section>
  );
}
