import type { Metadata } from "next";
import { SITE } from "@/lib/site";
import { Bricolage_Grotesque, Fraunces, Hanken_Grotesk, DM_Mono, Unbounded } from "next/font/google";
import { headers } from "next/headers";
import "./globals.css";
import { copy } from "@atreid/shared";
import { Header, Footer } from "@/components/frame";
import { ToastProvider } from "@/components/ui/Toast";
import { data, DATA_MODE } from "@/lib/data";
import { nowFor } from "@/lib/clock";

// Type system (DECISIONS 2026-12-03): Bricolage Grotesque for headlines and figures (optical sizes, a little rope-like
// tension in the curves), Fraunces italic for the soft accent words, Hanken Grotesk for reading, DM Mono for amounts.
const disp = Bricolage_Grotesque({ subsets: ["latin"], variable: "--font-disp", axes: ["opsz", "wdth"] });
const serif = Fraunces({ subsets: ["latin"], variable: "--font-serif", style: ["normal", "italic"], axes: ["SOFT", "WONK", "opsz"] });
const sans = Hanken_Grotesk({ subsets: ["latin"], variable: "--font-sans" });
// Wordmark: Unbounded, a wide geometric face with round, even counters; used only for "atreid".
const mark = Unbounded({ subsets: ["latin"], variable: "--font-mark", weight: ["500", "600"] });
const mono = DM_Mono({ subsets: ["latin"], variable: "--font-mono", weight: ["400", "500"] });


export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: { default: `Atreid. ${copy.tagline}`, template: "%s · Atreid" },
  description: copy.heroSub,
  openGraph: { type: "website", siteName: "Atreid", title: `Atreid. ${copy.tagline}`, description: copy.heroSub },
  twitter: { card: "summary_large_image", title: `Atreid. ${copy.tagline}`, description: copy.heroSub },
  icons: { icon: [{ url: "/brand/favicon.svg", type: "image/svg+xml" }, { url: "/brand/favicon.ico", sizes: "any" }], apple: "/brand/app-icon-180.png" },
};

// Applies Dusk before first paint: stored choice, else the system color scheme. Storage may throw.
const DUSK_INIT = `try{var v=null;try{v=localStorage.getItem("atreid-dusk")}catch(e){}var d=v===null?matchMedia("(prefers-color-scheme: dark)").matches:v==="1";if(d)document.body.classList.add("dusk")}catch(e){}`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const d = await data();
  const [system, line] = await Promise.all([d.system(), d.line({ sort: "score" })]);
  const h = await headers();
  const demoTime = new URL(h.get("x-url") ?? "http://x/").searchParams.get("demoTime");
  const now = nowFor(DATA_MODE, demoTime);
  return (
    <html lang="en" className={`${disp.variable} ${serif.variable} ${sans.variable} ${mono.variable} ${mark.variable}`} suppressHydrationWarning>
      <body suppressHydrationWarning>
        <script dangerouslySetInnerHTML={{ __html: DUSK_INIT }} />
        <a href="#main" className="skip">Skip to content</a>
        <ToastProvider>
          <Header system={system} now={now} dataMode={DATA_MODE} line={line} />
          <main id="main" className="wrap">{children}</main>
          <Footer system={system} />
        </ToastProvider>
      </body>
    </html>
  );
}
