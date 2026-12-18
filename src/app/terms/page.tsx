import { LegalPage, LegalSection } from "@/components/legal";
import { pageMetadata } from "@/lib/seo";

export const metadata = pageMetadata({
  title: "Terms of use",
  description:
    "Acceptable use, restrictions, availability and liability terms for the MediaLift media downloader.",
  path: "/terms",
});

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of use"
      updated="2026"
      intro="MediaLift is a technical tool for retrieving media that is publicly accessible or that you are authorized to download. By using it you agree to these terms."
    >
      <LegalSection title="Permitted use">
        <p>
          You may use MediaLift for content you own, content you have permission to download,
          public-domain works, openly licensed material, and other uses permitted by the applicable
          platform terms and your local law. You are responsible for how you use the files you
          obtain.
        </p>
      </LegalSection>

      <LegalSection title="Prohibited use">
        <p>
          Do not use MediaLift to circumvent access controls, digital rights management, paywalls,
          authentication or geo-restrictions; to download private, members-only, deleted or
          age-restricted content; to infringe copyright or other rights; to harass or harm others;
          or to probe, overload or attack the service. Automated bulk scraping and attempts to
          bypass rate limits are not permitted.
        </p>
      </LegalSection>

      <LegalSection title="No credentials, no bypass">
        <p>
          The service never accepts platform passwords, session cookies or browser profiles, and it
          does not include any mechanism to bypass authentication challenges. Where a platform
          demands a signed-in session, the request fails and the job reports why.
        </p>
      </LegalSection>

      <LegalSection title="Availability and changes">
        <p>
          Platforms change frequently. Extraction support for any specific URL can break at any time
          and is provided without warranty. Format lists, limits (duration, resolution, file size),
          job expiry times and rate limits may change without notice. The service may be suspended or
          discontinued at any time.
        </p>
      </LegalSection>

      <LegalSection title="Temporary storage">
        <p>
          MediaLift is not a storage service. Files are deleted when a job expires or is cancelled,
          and may be deleted sooner if storage is under pressure. Always save your file promptly.
        </p>
      </LegalSection>

      <LegalSection title="Limitation of liability">
        <p>
          The service is provided “as is” and “as available”, without warranties of any kind. To the
          maximum extent permitted by law, the operators are not liable for any loss arising from
          your use of the service, including lost files, missed downloads or claims relating to
          content you chose to download.
        </p>
      </LegalSection>

      <LegalSection title="Indemnity and redress">
        <p>
          You agree to indemnify the operators against claims arising from your misuse of the
          service. Rights holders can use the process described in the copyright and removal policy.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
