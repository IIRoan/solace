import type { Metadata } from "next";
import {
  LIST_CAT_NOTICE,
  MAP_ICON_NOTICE,
  PRODUCT_LICENSE_NOTICE,
  PRODUCT_ROUTES,
  PRODUCT_SOURCE_URL,
} from "@workspace/calendar-core/product-info";
import {
  THIRD_PARTY_LICENSE_GROUPS,
  licenseGroupKey,
  licenseGroupLabel,
} from "@workspace/calendar-core/third-party-notices";
import { PublicInformationPage } from "@/components/public-information-page";
import server from "./server-notices.json";

export const metadata: Metadata = {
  title: "Licenses",
  description:
    "The license Solace is published under and the open source software Solace Calendar and Solace Mail include.",
};

export default function LicensesPage() {
  return (
    <PublicInformationPage
      eyebrow="Licenses"
      title="Open source licenses"
      description="Licenses and credits for the Solace web and mobile apps, artwork and server software."
      currentPath={PRODUCT_ROUTES.licenses}
      wallpaper="forest"
    >
      <section aria-labelledby="licenses-solace">
        <h2
          id="licenses-solace"
          className="text-base font-semibold text-foreground"
        >
          Solace
        </h2>
        <p className="mt-2">
          {PRODUCT_LICENSE_NOTICE}{" "}
          <a
            href={PRODUCT_SOURCE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent underline underline-offset-4 cursor-pointer"
          >
            Read the source code
          </a>
          .
        </p>
      </section>
      <section aria-labelledby="licenses-artwork">
        <h2
          id="licenses-artwork"
          className="text-base font-semibold text-foreground"
        >
          Artwork
        </h2>
        <p className="mt-2">
          Background illustrations on the home, sign-in, privacy and licenses
          pages are by{" "}
          <a
            href="https://www.gracile.jp/gallery"
            target="_blank"
            rel="noopener noreferrer"
            className="text-accent underline underline-offset-4 cursor-pointer"
          >
            Gracile
          </a>{" "}
          (&copy; Gracile). Solace is a non-commercial project built for
          private, personal use rather than as a commercial product, and these
          illustrations are used under the artist&apos;s personal-use terms.
          They remain the artist&apos;s property and are not covered by
          Solace&apos;s AGPL-3.0 license.
        </p>
        <p className="mt-2">{MAP_ICON_NOTICE}</p>
        <p className="mt-2 [overflow-wrap:anywhere]">{LIST_CAT_NOTICE}</p>
      </section>
      <section aria-labelledby="licenses-third-party">
        <h2
          id="licenses-third-party"
          className="text-base font-semibold text-foreground"
        >
          Web and mobile apps
        </h2>
        <p className="mt-2">
          Packages that share a license text are grouped. Open a group to read
          its packages, their copyright notices and the license.
        </p>
        <div className="mt-4 flex flex-col gap-2">
          {THIRD_PARTY_LICENSE_GROUPS.map((group) => {
            const label = licenseGroupLabel(group);
            return (
              <details
                key={licenseGroupKey(group)}
                className="rounded-lg border border-border"
              >
                <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-3 px-3 py-2 text-foreground">
                  <span className="min-w-0 break-words font-medium">
                    {label.title}
                  </span>
                  <span className="text-right text-xs text-muted-foreground">
                    {label.detail}
                  </span>
                </summary>
                <div className="border-t border-border p-3 text-xs leading-5">
                  <ul className="flex flex-col gap-2">
                    {group.packages.map((pkg) => (
                      <li key={`${pkg.name}@${pkg.version}`}>
                        <span className="font-medium text-foreground">
                          {pkg.name}
                        </span>{" "}
                        {pkg.version}
                        {pkg.copyright.map((line) => (
                          <span key={line} className="block">
                            {line}
                          </span>
                        ))}
                        {pkg.notice ? (
                          <span className="mt-1 block whitespace-pre-wrap">
                            {pkg.notice}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                  {group.text ? (
                    <p className="mt-4 whitespace-pre-wrap break-words">
                      {group.text}
                    </p>
                  ) : null}
                </div>
              </details>
            );
          })}
        </div>
      </section>
      <section aria-labelledby="licenses-server">
        <h2
          id="licenses-server"
          className="text-base font-semibold text-foreground"
        >
          Server software
        </h2>
        <p className="mt-2">
          Solace uses Stalwart under AGPL-3.0-only. The{" "}
          <a
            href={`${PRODUCT_SOURCE_URL}/releases/tag/${server.release}`}
            className="text-accent underline underline-offset-4"
          >
            Stalwart source release
          </a>{" "}
          includes the patches, license and build instructions.
        </p>
        <details className="mt-4 rounded-lg border border-border">
          <summary className="cursor-pointer px-3 py-3 font-medium text-foreground">
            API and notification worker dependencies (
            {Object.keys(server.crates).length})
          </summary>
          <p className="px-3 pb-3">
            These are the licenses declared by Rust packages in the Linux
            dependency tree. Each link opens the package source.
          </p>
          <ul className="flex flex-col gap-2 border-t border-border p-3 text-xs">
            {Object.entries(server.crates).map(([id, license]) => (
              <li key={id} className="break-words">
                <a
                  href={`https://docs.rs/crate/${id.replace("@", "/")}/source/`}
                  className="text-accent underline underline-offset-4"
                >
                  {id}
                </a>{" "}
                {license}
              </li>
            ))}
          </ul>
        </details>
      </section>
    </PublicInformationPage>
  );
}
