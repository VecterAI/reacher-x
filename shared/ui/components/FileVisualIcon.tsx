import {
  Code,
  File,
  FileArchive,
  FileAudio,
  Image as ImageIcon,
  Presentation,
  SquarePlay,
  Table as TableIcon,
} from "lucide-react";
import { inferFileVisualKind } from "@/shared/lib/utils/media/inferFileVisualKind";
import { cn } from "@/shared/lib/utils";

interface FileVisualIconProps {
  fileName?: string | null;
  mimeType?: string | null;
  url?: string | null;
  className?: string;
}

export function FileVisualIcon({
  fileName,
  mimeType,
  url,
  className,
}: FileVisualIconProps) {
  const iconClassName = cn("size-4", className);
  const visualKind = inferFileVisualKind({ fileName, mimeType, url });

  switch (visualKind) {
    case "archive":
      return <FileArchive className={iconClassName} aria-hidden="true" />;
    case "audio":
      return <FileAudio className={iconClassName} aria-hidden="true" />;
    case "code":
      return <Code className={iconClassName} aria-hidden="true" />;
    case "image":
      return <ImageIcon className={iconClassName} aria-hidden="true" />;
    case "presentation":
      return <Presentation className={iconClassName} aria-hidden="true" />;
    case "spreadsheet":
      return <TableIcon className={iconClassName} aria-hidden="true" />;
    case "video":
      return <SquarePlay className={iconClassName} aria-hidden="true" />;
    case "pdf":
    case "document":
    default:
      return <File className={iconClassName} aria-hidden="true" />;
  }
}
