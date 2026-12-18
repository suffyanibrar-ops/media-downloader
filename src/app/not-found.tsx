import Link from "next/link";
import { ArrowLeft, SearchX } from "lucide-react";

import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col items-start px-4 py-20 sm:px-6 sm:py-28">
      <span className="inline-flex size-11 items-center justify-center rounded-xl border border-border bg-card text-primary">
        <SearchX className="size-5" aria-hidden="true" />
      </span>
      <p className="type-eyebrow mt-6 text-muted-foreground">Error 404</p>
      <h1 className="type-h2 mt-3 text-foreground">That page is not here</h1>
      <p className="type-lead mt-3">
        Job results are never stored at permanent addresses — they expire. If you followed a link to
        a finished job, paste the original media URL again to start a new one.
      </p>
      <div className="mt-7 flex flex-wrap gap-2.5">
        <Button asChild>
          <Link href="/">
            <ArrowLeft />
            Back to the downloader
          </Link>
        </Button>
        <Button asChild variant="outline">
          <Link href="/faq">Read the FAQ</Link>
        </Button>
      </div>
    </div>
  );
}
