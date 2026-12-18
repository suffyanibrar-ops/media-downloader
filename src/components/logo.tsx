import { cn } from "@/lib/utils";

/** Brand mark: a media frame with an extraction arrow dropping out of it. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      role="img"
      aria-label="MediaLift"
      className={cn("size-8", className)}
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect x="1.25" y="1.25" width="29.5" height="29.5" rx="9" fill="currentColor" fillOpacity="0.1" />
      <rect
        x="1.25"
        y="1.25"
        width="29.5"
        height="29.5"
        rx="9"
        stroke="currentColor"
        strokeOpacity="0.35"
        strokeWidth="1.5"
      />
      <path
        d="M8 10.5h16M8 10.5v11.2c0 .9.72 1.6 1.6 1.6h4.9M24 10.5v6.6"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path d="M16 13.6v7.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <path
        d="M12.9 17.7 16 20.8l3.1-3.1"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="24" cy="22.4" r="2.4" fill="currentColor" />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("text-[1.0625rem] font-bold tracking-[-0.02em]", className)}>
      Media<span className="text-primary">Lift</span>
    </span>
  );
}
