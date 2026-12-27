"use client";

import { Button } from "@workspace/ui/components/ui/button";
import { solaceSans } from "@workspace/ui/lib/fonts";
import "./globals.css";

export default function GlobalError({ retry }: { retry: () => void }) {
  return (
    <html lang="en">
      <body className={`${solaceSans.variable} bg-background font-sans antialiased`}>
        <title>Error – Solace</title>
        <main className="flex min-h-dvh items-center justify-center p-6 text-center">
          <div>
            <h1 className="text-2xl font-semibold text-foreground">Unable to load Solace</h1>
            <p className="mt-4 text-muted-foreground">
              Try again. If the problem continues, reload the page.
            </p>
            <Button className="mt-6" onClick={() => retry()}>
              Try again
            </Button>
          </div>
        </main>
      </body>
    </html>
  );
}
