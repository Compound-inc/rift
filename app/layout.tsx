import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import "@/styles/globals.css";
import { headers } from "next/headers";

const inter = Inter({
  weight: ["400"],
  subsets: ["latin"],
});

const productionDomain =
  process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL;
const baseUrl = productionDomain
  ? `https://${productionDomain}`
  : "http://localhost:3000";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fbfbfb" },
    { media: "(prefers-color-scheme: dark)", color: "#171717" },
  ],
};

export const metadata: Metadata = {
  title: {
    template: "%s | Rift",
    default: "Rift",
  },
  applicationName: "Rift",
  metadataBase: new URL(baseUrl),
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "Rift",
  },
  alternates: {
    canonical: "/",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-snippet": -1,
      "max-image-preview": "large",
      "max-video-preview": -1,
    },
  },
  openGraph: {
    url: baseUrl,
    siteName: "Rift",
    type: "website",
    images: [
      {
        url: "/opengraph-image.png",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    images: ["/twitter-image.png"],
  },
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const headersList = await headers();
  const locale =
    headersList.get("x-next-intl-locale") ?? "es";

  return (
    <html
      lang={locale}
      className={inter.className}
      suppressHydrationWarning
    >
      <body className="bg-[#FBFBFB] dark:bg-[#111113] relative antialiased">
        {children}
      </body>
    </html>
  );
}
