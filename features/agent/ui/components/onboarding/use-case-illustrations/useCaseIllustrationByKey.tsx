import type { WorkspaceUseCaseKey } from "@/shared/lib/workspaceUseCases";
import { workspaceUseCaseIcons } from "@/shared/ui/components/icons/workspaceUseCaseIconHelpers";

export function UseCaseIllustration({
  useCaseKey,
}: {
  useCaseKey: WorkspaceUseCaseKey;
}) {
  const Cmp = workspaceUseCaseIcons[useCaseKey];
  return (
    <div className="border-border flex size-16 shrink-0 items-center justify-center rounded-xl border">
      <Cmp className="text-foreground size-10" strokeWidth={1.5} />
    </div>
  );
}
