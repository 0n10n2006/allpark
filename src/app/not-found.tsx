import Link from "next/link";
import { SearchX } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";

// Renders inside the root layout's <main id="main">: one h1, no second main landmark.
export default function NotFound() {
  return (
    <section
      className="mx-auto flex max-w-md flex-col items-center gap-3 rounded-xl border border-dashed p-8 text-center"
      aria-labelledby="not-found-title"
    >
      <SearchX aria-hidden="true" className="text-primary size-10" />
      <h1 id="not-found-title" className="text-2xl font-bold">
        Page not found
      </h1>
      <p className="text-muted-foreground">The page you requested does not exist.</p>
      <Link href="/explore" className={buttonVariants({ className: "mt-2 h-11" })}>
        Explore parking
      </Link>
    </section>
  );
}
