"use node";

// convex/integrations/linkedin/getProfile.ts
// Fetch LinkedIn user profile and contact info via LinkdAPI

import { internalAction } from "../../lib/functionBuilders";
import { v } from "convex/values";
import { logger } from "../../../shared/lib/logger";
import { extractLinkedInUsername } from "../../../shared/lib/utils/url/socialProfiles";
import { LinkdApiRequestError, requestLinkdApiData } from "./linkdapiClient";
import { ProviderCircuitOpenError } from "../../lib/providerReliability";
import { isTregLinkedInProvider } from "./providerConfig";
import { withLinkedInProfileUrnFallback } from "./profileIdentity";
import { TregRequestError } from "./tregClient";
import {
  fetchTregLinkedInContactInfo,
  fetchTregLinkedInProfile,
} from "./tregOperations";
const linkedInProfileLogger = logger.withScope("LinkedInGetProfile");

// ============================================================================
// Types
// ============================================================================

/** LinkedIn position/job */
export interface LinkedInPosition {
  companyId: number;
  companyName: string;
  companyUsername: string;
  companyURL: string;
  companyLogo: string;
  companyIndustry: string;
  companyStaffCountRange: string;
  title: string;
  location: string;
  description: string;
  employmentType: string;
  start: { year: number; month: number; day: number };
  end: { year: number; month: number; day: number };
}

/** LinkedIn geo info */
export interface LinkedInGeo {
  country: string;
  city: string;
  full: string;
  countryCode: string;
}

/** LinkedIn profile from LinkdAPI full profile endpoint */
export interface LinkedInProfile {
  id: number;
  urn: string;
  username: string;
  firstName: string;
  lastName: string;
  isCreator: boolean;
  isPremium: boolean;
  isOpenToWork?: boolean;
  isHiring?: boolean;
  profilePicture: string;
  summary: string;
  headline: string;
  geo: LinkedInGeo;
  position: LinkedInPosition[];
  fullPositions: LinkedInPosition[];
  skills: Array<{ name: string; passedSkillAssessment: boolean }>;
  languages: Array<{ name: string; proficiency: string }>;
  educations: unknown[];
  certifications: unknown[];
}

/** LinkedIn contact info */
export interface LinkedInContactInfo {
  emailAddress: string | null;
  phoneNumber: string | null;
  websites: Array<{
    url: string;
    category: string;
  }>;
  /** 1 of the lookups failed, so a missing email or phone may still exist. */
  incomplete?: boolean;
}

/** Combined profile result */
export interface ProfileResult {
  success: boolean;
  profile?: LinkedInProfile;
  contactInfo?: LinkedInContactInfo;
  /** LinkdAPI has these on its own overview endpoint instead. */
  overview?: {
    backgroundImageURL?: string;
    connectionsCount?: number;
    followerCount?: number;
  };
  error?: string;
}

/** Contact-info-only result */
export interface ContactInfoResult {
  success: boolean;
  contactInfo?: LinkedInContactInfo;
  error?: string;
}

// ============================================================================
// Helpers
// ============================================================================

// ============================================================================
// Internal Actions
// ============================================================================

/**
 * Fetch LinkedIn user profile by username or URN.
 * Optionally includes contact info.
 */
export const getProfile = internalAction({
  args: {
    username: v.optional(v.string()),
    urn: v.optional(v.string()),
    includeContactInfo: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<ProfileResult> => {
    if (!args.username && !args.urn) {
      return {
        success: false,
        error: "Either username or urn must be provided",
      };
    }

    try {
      if (isTregLinkedInProvider()) {
        const result = await fetchTregLinkedInProfile(ctx, {
          username: args.username,
          urn: args.urn,
          includeContactInfo: args.includeContactInfo,
        });
        return {
          success: true,
          // A provider payload without an id must not leave the profile with an
          // empty URN: downstream posts lookups gate on it.
          profile: withLinkedInProfileUrnFallback(result.profile, [
            args.urn,
            args.username,
          ]),
          contactInfo: result.contactInfo,
          overview: {
            backgroundImageURL: result.supplemental.backgroundImageUrl,
            connectionsCount: result.supplemental.connectionsCount,
            followerCount: result.supplemental.followerCount,
          },
        };
      }

      const profile = await requestLinkdApiData<LinkedInProfile>(ctx, {
        path: "/api/v1/profile/full",
        query: {
          username: args.username,
          urn: args.urn,
        },
        consumer: `linkedin.getProfile:${args.username ?? args.urn ?? "unknown"}`,
      });

      // Optionally fetch contact info
      let contactInfo: LinkedInContactInfo | undefined;

      if (args.includeContactInfo && (args.username || profile.username)) {
        try {
          contactInfo = await requestLinkdApiData<LinkedInContactInfo>(ctx, {
            path: "/api/v1/profile/contact-info",
            query: {
              username: args.username || profile.username,
            },
            consumer: `linkedin.getProfileContactInfo:${args.username ?? profile.username}`,
          });
        } catch (contactError) {
          linkedInProfileLogger.warn(
            "Contact info fetch failed",
            {
              username: args.username ?? profile.username,
              urn: args.urn,
            },
            contactError
          );
        }
      }

      return {
        success: true,
        profile,
        contactInfo,
      };
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error";
      linkedInProfileLogger.error(
        "Profile fetch failed",
        { username: args.username, urn: args.urn },
        error instanceof Error ? error : new Error(String(errorMessage))
      );
      return {
        success: false,
        error: errorMessage,
      };
    }
  },
});

/** Says in plain words why a contact lookup failed, for the profile panel. */
export function getContactLookupErrorMessage(error: unknown): string {
  const status =
    error instanceof TregRequestError || error instanceof LinkdApiRequestError
      ? error.status
      : undefined;
  if (error instanceof ProviderCircuitOpenError || status === 429) {
    return "Contact lookup is busy right now. Try again in a few minutes.";
  }
  if (status === 401 || status === 402 || status === 403) {
    return "Contact lookup is paused on our side. Please contact support.";
  }
  if (status === 400 || status === 404 || status === 422) {
    return "This LinkedIn profile couldn't be looked up.";
  }
  if (error instanceof Error && error.name === "TimeoutError") {
    return "Contact lookup took too long. Try again.";
  }
  return "Contact lookup isn't responding right now. Try again in a few minutes.";
}

/**
 * Fetch ONLY LinkedIn contact info without re-fetching `/profile/full`.
 * Supports both `treg.to` (email and phone lookups) and LinkdAPI
 * (`/api/v1/profile/contact-info`).
 */
export const getContactInfo = internalAction({
  args: {
    username: v.optional(v.string()),
    urn: v.optional(v.string()),
    profileUrl: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<ContactInfoResult> => {
    const resolvedUsername =
      args.username?.trim() ||
      (args.profileUrl ? extractLinkedInUsername(args.profileUrl) : undefined);

    if (!resolvedUsername && !args.urn?.trim() && !args.profileUrl?.trim()) {
      return {
        success: false,
        error: "Either username, urn, or profileUrl must be provided",
      };
    }

    try {
      if (isTregLinkedInProvider()) {
        const contactInfo = await fetchTregLinkedInContactInfo(ctx, {
          username: resolvedUsername,
          urn: args.urn,
          profileUrl: args.profileUrl,
        });
        return {
          success: true,
          contactInfo,
        };
      }

      if (!resolvedUsername) {
        return {
          success: false,
          error:
            "LinkedIn username is required to fetch contact info from LinkdAPI",
        };
      }

      const contactInfo = await requestLinkdApiData<LinkedInContactInfo>(ctx, {
        path: "/api/v1/profile/contact-info",
        query: {
          username: resolvedUsername,
        },
        consumer: `linkedin.getProfileContactInfo:${resolvedUsername}`,
      });

      return {
        success: true,
        contactInfo,
      };
    } catch (error) {
      linkedInProfileLogger.warn(
        "Standalone contact info fetch failed",
        {
          username: resolvedUsername,
          urn: args.urn,
        },
        error
      );
      return {
        success: false,
        error: getContactLookupErrorMessage(error),
      };
    }
  },
});
