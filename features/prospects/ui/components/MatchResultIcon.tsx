import type { ComponentProps } from "react";
import { CircleCheck, CircleX, Clock } from "lucide-react";
import { cn } from "@/shared/lib/utils";
import type { QualificationPresentation } from "../../lib/qualificationUi";

const icons = {
  match: CircleCheck,
  "not-match": CircleX,
  pending: Clock,
};

export function MatchResultIcon({
  result,
  className,
  ...props
}: ComponentProps<typeof CircleCheck> & {
  result: QualificationPresentation["icon"];
}) {
  const Icon = icons[result];
  return <Icon className={cn("size-4", className)} {...props} />;
}
