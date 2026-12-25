import { BlogAppDemo } from "@/features/blog/ui/components/app-demo/BlogAppDemo";
import { BlogVideo } from "@/features/blog/ui/components/BlogVideo";
import { BlogGif } from "@/features/blog/ui/components/BlogGif";
import { ContactHitRateChart } from "@/features/blog/ui/components/contact-benchmark/ContactHitRateChart";
import { ContactWaterfallChart } from "@/features/blog/ui/components/contact-benchmark/ContactWaterfallChart";
import type { MDXComponents } from "mdx/types";
import type { ComponentProps } from "react";
import { cn } from "@/shared/lib/utils";
import { markdownTableClasses } from "@/shared/ui/lib/markdownTableClasses";
import {
  BlogPre,
  BlogImage,
  BlogMediaPlaceholder,
  BlogCallout,
  BlogAnchor,
  BlogInlineCode,
  BlogTable,
} from "@/features/blog/ui/components/BlogMdx";

function Heading({
  as: Tag,
  id,
  children,
  ...props
}: ComponentProps<"h2"> & { as: "h2" | "h3" | "h4" }) {
  return (
    <Tag id={id} {...props}>
      <a
        href={`#${id}`}
        className="no-underline hover:underline hover:underline-offset-4"
      >
        {children}
      </a>
    </Tag>
  );
}
const components: MDXComponents = {
  h2: (props) => <Heading as="h2" {...props} />,
  h3: (props) => <Heading as="h3" {...props} />,
  h4: (props) => <Heading as="h4" {...props} />,
  pre: BlogPre,
  code: BlogInlineCode,
  a: BlogAnchor,
  BlogImage,
  BlogMediaPlaceholder,
  BlogAppDemo,
  BlogVideo,
  BlogGif,
  BlogCallout,
  ContactHitRateChart,
  ContactWaterfallChart,
  td: ({ style, className, ...props }) => (
    <td
      {...props}
      style={style}
      className={cn(
        markdownTableClasses.td,
        style?.textAlign === "right" &&
          "blog-table-number font-mono tabular-nums",
        className
      )}
    />
  ),
  th: ({ className, ...props }) => (
    <th
      scope="col"
      className={cn(markdownTableClasses.th, className)}
      {...props}
    />
  ),
  thead: ({ className, ...props }) => (
    <thead className={cn(markdownTableClasses.thead, className)} {...props} />
  ),
  tr: ({ className, ...props }) => (
    <tr className={cn(markdownTableClasses.tr, className)} {...props} />
  ),
  table: BlogTable,
};
export function useMDXComponents(): MDXComponents {
  return components;
}
