"use client";
import { ErrorState } from "@/components/common/error-state";

// Route-level error boundary: the page's one h1, then the shared inline error card.
export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="space-y-4">
      <h1 className="text-3xl font-bold">Something went wrong</h1>
      <ErrorState message="Please try again in a moment." onRetry={reset} />
    </div>
  );
}
