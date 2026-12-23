import type { UnifiedPost } from "../platforms/types";

export interface LinkedInProfileIdentity {
  entityType: "person" | "company";
  displayName?: string;
  headline?: string;
  avatarUrl?: string;
  profileUrl?: string;
  providerId?: string;
  username?: string;
}

export interface LinkedInProfileData {
  entityType?: "person" | "company";
  username: string;
  firstName: string;
  lastName: string;
  displayName: string;
  headline: string;
  summary?: string;
  profilePictureUrl?: string;
  backgroundImageUrl?: string;
  profileUrl?: string;
  urn?: string;
  isCreator?: boolean;
  isPremium?: boolean;
  location?: string;
  followerCount?: number;
  connectionCount?: number;
  connectionStatus?: "connected" | "pending" | "not_connected";
  relationshipStatusKnown?: boolean;
  viewerAccountConnected?: boolean;
  viewerAccountStatus?:
    | "connected"
    | "connecting"
    | "reconnect_required"
    | "action_required"
    | "restricted"
    | "disconnected";
  contact?: {
    emailAddress?: string | null;
    websites?: Array<{ url: string; category: string }>;
  };
  positions: Array<{
    title: string;
    companyName: string;
    companyId?: string;
    companyLogo?: string;
    companyUrl?: string;
    location?: string;
    description?: string;
    employmentType?: string;
    start?: { year: number; month?: number };
    end?: { year: number; month?: number };
    isCurrent: boolean;
  }>;
  education: Array<{
    school: string;
    schoolLogo?: string;
    degree?: string;
    fieldOfStudy?: string;
    start?: { year: number };
    end?: { year: number };
  }>;
  skills: Array<{
    name: string;
    passedAssessment?: boolean;
  }>;
  languages?: Array<{
    name: string;
    proficiency?: string;
  }>;
  featuredPosts?: Array<{
    url: string;
    text?: string;
    title?: string;
    imageUrl?: string;
    type?: string;
  }>;
  currentCompany?: {
    name: string;
    description?: string;
    website?: string;
    logoUrl?: string;
    staffCount?: number;
    industry?: string;
    headquarter?: string;
    specialities?: string[];
    founded?: number;
  };
  recentPosts: UnifiedPost[];
  recentPostsCursor?: string | null;
}

export type LinkedInProfileSupplementalData = Partial<
  Pick<
    LinkedInProfileData,
    | "backgroundImageUrl"
    | "connectionCount"
    | "connectionStatus"
    | "contact"
    | "currentCompany"
    | "featuredPosts"
    | "followerCount"
    | "isCreator"
    | "isPremium"
    | "relationshipStatusKnown"
  >
> & {
  contactSource?: "provider" | "cached";
};

function toNonEmptyString(
  value: string | null | undefined
): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value
    : undefined;
}

function mergeLinkedInContact(
  base: LinkedInProfileData["contact"],
  supplemental: LinkedInProfileSupplementalData["contact"],
  contactSource: LinkedInProfileSupplementalData["contactSource"]
): LinkedInProfileData["contact"] {
  if (!supplemental) {
    return base;
  }
  if (!base) {
    return supplemental;
  }

  if (contactSource === "cached") {
    return {
      emailAddress:
        toNonEmptyString(base.emailAddress) ??
        toNonEmptyString(supplemental.emailAddress) ??
        base.emailAddress ??
        supplemental.emailAddress,
      websites:
        (base.websites?.length ?? 0) > 0
          ? base.websites
          : supplemental.websites,
    };
  }

  return {
    emailAddress:
      toNonEmptyString(supplemental.emailAddress) ??
      toNonEmptyString(base.emailAddress) ??
      supplemental.emailAddress ??
      base.emailAddress,
    websites:
      (supplemental.websites?.length ?? 0) > 0
        ? supplemental.websites
        : base.websites,
  };
}

function mergeLinkedInCurrentCompany(
  base: LinkedInProfileData["currentCompany"],
  supplemental: LinkedInProfileSupplementalData["currentCompany"]
): LinkedInProfileData["currentCompany"] {
  if (!supplemental) {
    return base;
  }
  if (!base) {
    return supplemental;
  }

  return {
    ...base,
    ...(supplemental.name !== undefined ? { name: supplemental.name } : {}),
    ...(supplemental.description !== undefined
      ? { description: supplemental.description }
      : {}),
    ...(supplemental.website !== undefined
      ? { website: supplemental.website }
      : {}),
    ...(supplemental.logoUrl !== undefined
      ? { logoUrl: supplemental.logoUrl }
      : {}),
    ...(supplemental.staffCount !== undefined
      ? { staffCount: supplemental.staffCount }
      : {}),
    ...(supplemental.industry !== undefined
      ? { industry: supplemental.industry }
      : {}),
    ...(supplemental.headquarter !== undefined
      ? { headquarter: supplemental.headquarter }
      : {}),
    ...(supplemental.specialities !== undefined
      ? { specialities: supplemental.specialities }
      : {}),
    ...(supplemental.founded !== undefined
      ? { founded: supplemental.founded }
      : {}),
  };
}

/**
 * Merge supplemental LinkedIn profile fields onto a base profile without
 * letting undefined supplemental values overwrite populated base fields.
 */
export function mergeLinkedInProfileSupplemental(
  baseProfile: LinkedInProfileData,
  supplemental: LinkedInProfileSupplementalData | null | undefined
): LinkedInProfileData {
  if (!supplemental) {
    return baseProfile;
  }

  const definedSupplemental: Omit<
    LinkedInProfileSupplementalData,
    "contact" | "contactSource" | "currentCompany"
  > = {
    ...(supplemental.backgroundImageUrl !== undefined
      ? { backgroundImageUrl: supplemental.backgroundImageUrl }
      : {}),
    ...(supplemental.connectionCount !== undefined
      ? { connectionCount: supplemental.connectionCount }
      : {}),
    ...(supplemental.connectionStatus !== undefined
      ? { connectionStatus: supplemental.connectionStatus }
      : {}),
    ...(supplemental.featuredPosts !== undefined
      ? { featuredPosts: supplemental.featuredPosts }
      : {}),
    ...(supplemental.followerCount !== undefined
      ? { followerCount: supplemental.followerCount }
      : {}),
    ...(supplemental.isCreator !== undefined
      ? { isCreator: supplemental.isCreator }
      : {}),
    ...(supplemental.isPremium !== undefined
      ? { isPremium: supplemental.isPremium }
      : {}),
    ...(supplemental.relationshipStatusKnown !== undefined
      ? { relationshipStatusKnown: supplemental.relationshipStatusKnown }
      : {}),
  };

  const contact = mergeLinkedInContact(
    baseProfile.contact,
    supplemental.contact,
    supplemental.contactSource
  );
  const currentCompany = mergeLinkedInCurrentCompany(
    baseProfile.currentCompany,
    supplemental.currentCompany
  );

  return {
    ...baseProfile,
    ...definedSupplemental,
    ...(contact !== undefined ? { contact } : {}),
    ...(currentCompany !== undefined ? { currentCompany } : {}),
    positions: baseProfile.positions,
    recentPosts: baseProfile.recentPosts,
    recentPostsCursor: baseProfile.recentPostsCursor,
  };
}
