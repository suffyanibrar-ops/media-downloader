"use client";

import { useTheme } from "next-themes";
import { Toaster as Sonner, type ToasterProps } from "sonner";

export function Toaster(props: ToasterProps) {
  const { resolvedTheme } = useTheme();
  return (
    <Sonner
      theme={resolvedTheme === "dark" ? "dark" : "light"}
      position="bottom-right"
      toastOptions={{
        style: {
          borderRadius: "0.875rem",
          border: "1px solid var(--border)",
          background: "var(--card)",
          color: "var(--card-foreground)",
          fontFamily: "var(--font-sans)",
        },
      }}
      {...props}
    />
  );
}
