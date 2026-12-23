"use client";

import Link from "next/link";
import type { MouseEventHandler } from "react";
import type { VariantProps } from "class-variance-authority";
import { useAuth } from "@workos-inc/authkit-nextjs/components";
import { cn } from "@/shared/lib/utils";
import {
  type AuthRouteHref,
  buildLoginHref,
  NEW_WORKSPACE_SETUP_AUTH_RETURN_TO,
} from "@/shared/lib/urls/authRoutes";
import { buttonVariants } from "@/shared/ui/components/Button";
import { Triangle } from "lucide-react";
import { LandingAuthLink } from "./LandingAuthLink";

interface LandingPrimaryCtaProps {
  anonymousHref?: AuthRouteHref;
  className?: string;
  variant?: VariantProps<typeof buttonVariants>["variant"];
  size?: VariantProps<typeof buttonVariants>["size"];
  onClick?: MouseEventHandler<HTMLAnchorElement>;
}

export function LandingPrimaryCta({
  anonymousHref = buildLoginHref(NEW_WORKSPACE_SETUP_AUTH_RETURN_TO),
  className,
  variant = "default",
  size = "default",
  onClick,
}: LandingPrimaryCtaProps) {
  const { user, loading } = useAuth();
  const classNames = cn(
    buttonVariants({ variant, size }),
    "rounded-full",
    className
  );

  // AuthKit resolves the session asynchronously. Never guess that a loading
  // user is anonymous: an external OAuth redirect during Convex provisioning
  // can trigger Convex's native "unsaved changes" unload warning.
  if (loading) {
    return (
      <span className={classNames} aria-busy="true" aria-disabled="true">
        <Triangle className="size-4" aria-hidden="true" />
        <span data-rx-anon-only="">Get started</span>
        <span data-rx-auth-pending="">Dashboard</span>
      </span>
    );
  }

  if (user) {
    return (
      <Link href="/" className={classNames} onClick={onClick}>
        <Triangle className="size-4" aria-hidden="true" />
        Dashboard
      </Link>
    );
  }

  return (
    <>
      <LandingAuthLink
        href={anonymousHref}
        className={classNames}
        onClick={onClick}
        data-rx-anon-only=""
      >
        <Triangle className="size-4" aria-hidden="true" />
        Get started
      </LandingAuthLink>
      <span
        data-rx-auth-pending=""
        className={classNames}
        aria-busy="true"
        aria-disabled="true"
      >
        <Triangle className="size-4" aria-hidden="true" />
        Dashboard
      </span>
    </>
  );
}
