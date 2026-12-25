import Image from "next/image";
import { cn } from "@workspace/ui/lib/utils";

/** BoardGameGeek's linked logo, which its API terms ask for wherever its data shows. */
export function BoardGameGeekCredit({ href, tabIndex, className }: { href: string; tabIndex?: number; className?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      tabIndex={tabIndex}
      className={cn("flex w-fit items-center rounded-lg focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11", className)}
    >
      {/* The logo's text is dark only, so its copy sits on white. */}
      <Image src="/icons/lists/powered-by-bgg.png" alt="Powered by BoardGameGeek" width={110} height={36} unoptimized className="rounded-lg" />
    </a>
  );
}
