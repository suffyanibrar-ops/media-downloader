import { LegalPage, LegalSection } from "@/components/legal";
import { pageMetadata } from "@/lib/seo";

export const metadata = pageMetadata({
  title: "Privacy policy",
  description:
    "What MediaLift stores, what it never stores, and how long temporary files and job metadata are kept.",
  path: "/privacy",
});

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy policy"
      updated="2026"
      intro="MediaLift is built to hold as little as possible for as short as possible. There are no accounts, no analytics profiles and no advertising trackers."
    >
      <LegalSection title="What we store">
        <p>
          When you paste a link we create a job record containing: a job identifier, the normalized
          media URL, the detected platform, the job status, the extracted metadata and format list,
          the format you selected, timestamps, and technical diagnostics if something failed.
        </p>
        <p>
          For rate limiting we store a salted SHA-256 hash of your IP address — never the address
          itself. The hash cannot be reversed without guessing the original address.
        </p>
      </LegalSection>

      <LegalSection title="What we never store">
        <p>
          We never ask for or store platform passwords, session cookies, browser cookies, tokens from
          third-party sites, or API credentials of any kind. We do not store downloaded media in the
          database; files exist only as temporary files on disk.
        </p>
      </LegalSection>

      <LegalSection title="Temporary files and retention">
        <p>
          Each job writes to an isolated directory named with a random identifier. Completed jobs
          expire after 15 minutes by default (configurable by the operator). After expiry, or when
          you cancel a job, the directory is deleted and the stored metadata, format list and
          filenames are redacted. Failure diagnostics are kept briefly so the operator can debug
          extractor breakage, and they never contain your token.
        </p>
      </LegalSection>

      <LegalSection title="Third parties">
        <p>
          To extract metadata and media, the server contacts the platform whose link you pasted
          (YouTube, Instagram or Pinterest) and their content delivery hosts. Those requests come
          from the server, not your browser, and carry no account information. MediaLift does not
          sell or share data with advertisers.
        </p>
      </LegalSection>

      <LegalSection title="Logs">
        <p>
          Server logs include a correlation identifier, the job identifier, error codes and
          sanitized diagnostics. Per-job bearer tokens and raw media URLs are not logged.
        </p>
      </LegalSection>

      <LegalSection title="Your choices">
        <p>
          You can cancel any job with the cancel button, which deletes its temporary files
          immediately. Because we cannot link a job to you without your token, we cannot look up or
          delete individual jobs on request — the token is the only key, and we recommend simply
          cancelling jobs you no longer need.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
