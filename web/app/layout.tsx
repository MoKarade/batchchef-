import type { Metadata, Viewport } from "next";
import { SignOutButton } from "@/components/AuthButtons";
import { EnregistrerServiceWorker } from "@/components/EnregistrerServiceWorker";
import { Coque } from "@/components/Coque";
import "./globals.css";

export const metadata: Metadata = {
  title: "BatchChef",
  description: "Planificateur de batch cooking — recettes, batchs, épicerie",
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  // Fond du thème sombre (`--fond`) : la barre du navigateur se fond dans la page.
  themeColor: "#07090d",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
  // La barre du bas s'ancre sur la zone sûre : encore faut-il que le navigateur la donne.
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  const pied = <SignOutButton />;

  return (
    <html lang="fr-CA">
      <body className="min-h-dvh">
        <Coque pied={pied}>{children}</Coque>
        <EnregistrerServiceWorker />
      </body>
    </html>
  );
}
