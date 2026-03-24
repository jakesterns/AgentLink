import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "AgentLink",
  description:
    "Secure local-first network layer for AI agents, runtimes, and automations.",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
