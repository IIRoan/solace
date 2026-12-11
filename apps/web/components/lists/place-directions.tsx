import Image from "next/image";
import { LIST_MAPS_APPS, listPlaceMapsUrl, type ListMapsApp, type ListPlace } from "@workspace/calendar-core";
import { Button } from "@workspace/ui/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@workspace/ui/components/ui/dropdown-menu";
import { cn } from "@workspace/ui/lib/utils";

// The apps' own icons, from Wikimedia Commons' public-domain copies; the marks stay Apple's and Google's trademarks.
const MAPS_APP_ICONS = { apple: "/icons/maps/apple-maps.png", google: "/icons/maps/google-maps.png" } satisfies Record<ListMapsApp, string>;

/** One button of just both apps' icons, whose menu opens the place in either. */
export function PlaceDirections({ place, tabIndex }: { place: ListPlace; tabIndex?: number }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          tabIndex={tabIndex}
          aria-label={`Directions to ${place.name}`}
          title="Directions"
          className="px-1.5 max-md:h-11"
        >
          <span aria-hidden className="flex">
            {LIST_MAPS_APPS.map(({ app }, index) => (
              <Image
                key={app}
                src={MAPS_APP_ICONS[app]}
                alt=""
                width={20}
                height={20}
                unoptimized
                className={cn("size-5 rounded-[5px] ring-2 ring-secondary", index > 0 && "-ml-1.5")}
              />
            ))}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="flex w-60 flex-col gap-1 rounded-[14px] p-1.5">
        {LIST_MAPS_APPS.map(({ app, label }) => (
          <DropdownMenuItem key={app} asChild className="gap-3 rounded-[10px] py-2">
            <a href={listPlaceMapsUrl(place, app)} target="_blank" rel="noopener noreferrer">
              <Image src={MAPS_APP_ICONS[app]} alt="" width={26} height={26} unoptimized className="size-[26px] shrink-0" />
              <span className="flex min-w-0 flex-col">
                <span className="text-[14px] font-medium">{label}</span>
                <span className="text-[12.5px] text-muted-foreground">Open the place there</span>
              </span>
            </a>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
