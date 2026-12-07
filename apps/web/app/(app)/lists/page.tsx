import type { Metadata } from "next";
import { ListsPageContent } from "./_client";

export const metadata: Metadata = {
  title: "Lists",
  description: "Ideas to do together in Solace.",
};

export default function ListsPage() {
  return <ListsPageContent />;
}
