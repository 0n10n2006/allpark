/**
 * Keyboard-reachable horizontal scroll area for wide admin tables. The shadcn
 * Table container scrolls on its own but cannot take focus, so tables without
 * focusable cells could not be scrolled from the keyboard. This wrapper does
 * the scrolling instead and takes focus.
 */
export function ScrollRegion({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className="focus-visible:ring-ring w-full overflow-x-auto rounded-md outline-none focus-visible:ring-2 [&>[data-slot=table-container]]:overflow-visible"
    >
      {children}
    </div>
  );
}
