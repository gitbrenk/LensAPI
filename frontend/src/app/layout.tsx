import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Poly Lens Management",
  description: "Manage and monitor Poly Lens devices.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
