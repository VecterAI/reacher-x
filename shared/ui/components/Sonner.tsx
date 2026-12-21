"use client";

import { useTheme } from "next-themes";
import { Toaster as Sonner } from "sonner";
import { CheckCircle2, CircleAlert, Info } from "lucide-react";

type ToasterProps = React.ComponentProps<typeof Sonner>;

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme();

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      position="bottom-right"
      className="toaster group"
      icons={{
        success: <CheckCircle2 className="mt-0.5 size-4 shrink-0 self-start" />,
        error: <CircleAlert className="mt-0.5 size-4 shrink-0 self-start" />,
        info: <Info className="mt-0.5 size-4 shrink-0 self-start" />,
      }}
      toastOptions={{
        classNames: {
          toast:
            "group toast !items-start group-[.toaster]:bg-background group-[.toaster]:text-foreground group-[.toaster]:border-border group-[.toaster]:shadow-lg [&>svg]:!mt-0.5 [&>svg]:!self-start [&>svg]:!shrink-0 [&_[data-icon]]:!mt-0.5 [&_[data-icon]]:!self-start [&_[data-icon]]:!shrink-0",
          description: "group-[.toast]:text-muted-foreground",
          actionButton:
            "group-[.toast]:bg-primary group-[.toast]:text-primary-foreground",
          cancelButton:
            "group-[.toast]:bg-muted group-[.toast]:text-muted-foreground",
        },
      }}
      {...props}
    />
  );
};

export { Toaster };
