import { Badge } from "@/components/ui/badge";

type StatusBadgeProps = {
  status: string | null | undefined;
  className?: string;
};

export function StatusBadge({ status, className }: StatusBadgeProps) {
  if (!status) return <span className="text-muted-foreground text-xs">—</span>;

  const s = status.toUpperCase();
  let variant: "default" | "secondary" | "destructive" | "outline" = "outline";
  let customClasses = "";

  if (["VERIFIED", "PUBLISHED", "COMPLETED", "PAID", "RESOLVED", "APPROVED", "SUCCESS", "SUCCEEDED"].includes(s)) {
    variant = "default";
    customClasses = "bg-emerald-800 hover:bg-emerald-900 text-white";
  } else if (["PENDING", "UNDER_REVIEW", "DRAFT", "HOLD", "EXTENDED", "ORDER_CREATED"].includes(s)) {
    variant = "secondary";
    customClasses = "bg-amber-100 text-amber-900 border-amber-300 dark:bg-amber-950 dark:text-amber-200";
  } else if (["REJECTED", "SUSPENDED", "CANCELLED", "FAILED", "DEAD", "DISPUTED", "DISMISSED"].includes(s)) {
    variant = "destructive";
    // The stock destructive badge is red on light red at 12px, which fails AA contrast.
    customClasses = "bg-red-50 text-red-800 border-red-200 dark:bg-red-950 dark:text-red-200";
  }

  return (
    <Badge variant={variant} className={`text-xs font-medium ${customClasses} ${className ?? ""}`}>
      {label(status)}
    </Badge>
  );
}

/** "ORDER_CREATED" -> "Order created". */
function label(status: string) {
  const words = status.replace(/_/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
