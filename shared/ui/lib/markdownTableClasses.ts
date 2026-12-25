/**
 * Table classes shared by agent chat Markdown and blog MDX, so both render
 * the same table: tinted header, column dividers, rounded border.
 * Kept in a plain module so server components (MDX) can import it.
 */
export const markdownTableClasses = {
  frame:
    "border-border/80 max-w-full overflow-x-auto [overflow-y:clip] rounded-xl border",
  table: "m-0 w-max min-w-full border-separate border-spacing-0 text-sm",
  thead: "bg-muted/30 border-border/80 border-b",
  tr: "border-border/80 border-b last:border-b-0",
  th: "border-border/80 text-foreground min-w-36 border-r border-b px-3 py-2 text-left align-top font-semibold whitespace-nowrap last:border-r-0",
  td: "border-border/80 min-w-36 border-r border-b px-3 py-2 align-top break-words whitespace-normal last:border-r-0 [tr:last-child_&]:border-b-0",
} as const;
