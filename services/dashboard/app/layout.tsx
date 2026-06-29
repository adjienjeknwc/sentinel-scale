import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SentinelScale Observability Dashboard",
  description: "Real-time Multi-Tier API Telemetry and Threat Cluster Management",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark bg-slate-950 text-slate-100 antialiased">
      <body className="min-h-screen flex flex-col">{children}</body>
    </html>
  );
}
