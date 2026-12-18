import { LegalPage, LegalSection } from "@/components/legal";
import { pageMetadata } from "@/lib/seo";
import { siteContactEmail } from "@/lib/site";

export const metadata = pageMetadata({
  title: "Contact",
  description:
    "How to reach the MediaLift operator about extraction failures, copyright requests, security reports or hosting questions.",
  path: "/contact",
});

export default function ContactPage() {
  return (
    <LegalPage
      title="Contact"
      intro="MediaLift is a self-hostable tool. The address below is configured by whoever runs this deployment."
    >
      <LegalSection title="Email">
        <p>
          <a
            className="focus-ring rounded font-medium text-primary underline-offset-4 hover:underline"
            href={`mailto:${siteContactEmail}`}
          >
            {siteContactEmail}
          </a>
        </p>
        <p>
          Replace it by setting <code className="font-mono text-xs">NEXT_PUBLIC_CONTACT_EMAIL</code>{" "}
          in your environment. Never send platform passwords, session cookies or API keys — we do not
          accept them and will not use them.
        </p>
      </LegalSection>

      <LegalSection title="Reporting an extraction failure">
        <p>Useful details: the URL, the platform, the error code shown in the interface, and the time of the attempt.</p>
        <p>
          Common codes: <span className="font-mono text-xs">LOGIN_REQUIRED</span> (the platform wants a session),{" "}
          <span className="font-mono text-xs">PRIVATE_CONTENT</span>,{" "}
          <span className="font-mono text-xs">CONTENT_UNAVAILABLE</span> (deleted, region-blocked or age-restricted),{" "}
          <span className="font-mono text-xs">UNSUPPORTED_CONTENT</span> (the link is not a single media item),{" "}
          <span className="font-mono text-xs">RATE_LIMITED</span> (slow down and retry).
        </p>
      </LegalSection>

      <LegalSection title="Security">
        <p>
          Found a vulnerability? Send a short description and reproduction steps to the same address
          and allow time for a fix before disclosure. Do not run automated scanners against this
          deployment.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
