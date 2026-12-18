import Link from "next/link";

import { FaqAccordion } from "@/components/faq-accordion";
import { FAQ } from "@/lib/faq";
import { pageMetadata } from "@/lib/seo";

export const metadata = pageMetadata({
  title: "FAQ — supported links, formats, privacy and limits",
  description:
    "Answers about supported platforms, Instagram login restrictions, format conversion, temporary storage, privacy and copyright.",
  path: "/faq",
});

const schema = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: FAQ.map((entry) => ({
    "@type": "Question",
    name: entry.question,
    acceptedAnswer: { "@type": "Answer", text: entry.answer },
  })),
};

export default function FaqPage() {
  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-14 sm:px-6 sm:py-16">
      <script
        type="application/ld+json"
        // Our own content, escaped to prevent script breakout.
        dangerouslySetInnerHTML={{ __html: JSON.stringify(schema).replace(/</g, "\\u003c") }}
      />
      <p className="type-eyebrow text-muted-foreground">Answers</p>
      <h1 className="type-h2 mt-3 text-foreground">Frequently asked questions</h1>
      <p className="type-lead measure mt-4">
        Straight answers about what MediaLift can do, what it deliberately refuses, and what happens
        to the files you download.
      </p>

      <div className="mt-9">
        <FaqAccordion items={FAQ} />
      </div>

      <p className="mt-8 text-sm text-muted-foreground">
        Still unsure? Read the{" "}
        <Link href="/how-it-works" className="focus-ring rounded font-medium text-primary underline-offset-4 hover:underline">
          architecture notes
        </Link>{" "}
        or the{" "}
        <Link href="/terms" className="focus-ring rounded font-medium text-primary underline-offset-4 hover:underline">
          terms of use
        </Link>
        .
      </p>
    </div>
  );
}
