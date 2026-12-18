import { LegalPage, LegalSection } from "@/components/legal";
import { siteContactEmail } from "@/lib/site";
import { pageMetadata } from "@/lib/seo";

export const metadata = pageMetadata({
  title: "Copyright and removal policy",
  description:
    "How MediaLift treats copyright, what it does not support, and how rights holders can request removal or report misuse.",
  path: "/copyright",
});

export default function CopyrightPage() {
  return (
    <LegalPage
      title="Copyright and removal policy"
      updated="2026"
      intro="MediaLift does not host, index or recommend media. It retrieves files that a platform already serves publicly, at the request of the person using the tool."
    >
      <LegalSection title="Our position">
        <p>
          Copyright in the media belongs to its creators and rights holders. MediaLift does not grant
          any licence to that material. Downloading is appropriate only for content you own, content
          you have permission to save, public-domain or openly licensed works, or where your local
          law allows it.
        </p>
        <p>
          The service does not bypass DRM, access controls, paywalls or login requirements, and it
          does not process private or restricted content.
        </p>
      </LegalSection>

      <LegalSection title="What we store">
        <p>
          MediaLift stores no media library. Downloaded files live in a temporary per-job directory
          that is deleted when the job expires or is cancelled. We cannot remove a file on request
          without the job token, but every file disappears automatically within the job expiry
          window (15 minutes by default).
        </p>
      </LegalSection>

      <LegalSection title="Reporting misuse or requesting removal">
        <p>
          If you believe the service is being used to infringe your rights, or you want the operator
          to block a specific source, email{" "}
          <a className="focus-ring rounded font-medium text-primary underline-offset-4 hover:underline" href={`mailto:${siteContactEmail}`}>
            {siteContactEmail}
          </a>{" "}
          with:
        </p>
        <ul className="ml-5 list-disc space-y-1.5">
          <li>the exact URL concerned and the platform;</li>
          <li>your relationship to the work (owner, authorized agent, licensee);</li>
          <li>the specific right you believe is being infringed;</li>
          <li>your contact details and a good-faith statement.</li>
        </ul>
        <p>
          We aim to acknowledge complete notices within five business days and will block a source
          while a claim is assessed.
        </p>
      </LegalSection>

      <LegalSection title="Platform terms">
        <p>
          Platforms such as YouTube, Instagram and Pinterest have their own terms that may restrict
          downloading even where the content is public. Complying with those terms is your
          responsibility, and the operators may decline to provide the service where platform terms
          prohibit it.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
