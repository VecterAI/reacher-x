/**
 * ProspectProfilePanel
 * Main profile panel displaying enriched prospect details.
 * Can be rendered as a side panel or full page.
 * Uses panel stack for navigation to sub-panels.
 */
"use client";

import * as React from "react";
import { useAction } from "convex/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { cn, parseText } from "@/shared/lib/utils";
import {
  PageLayout,
  PageHeader,
  PageContent,
} from "@/features/webapp/ui/components";
import { ScrollArea } from "@/shared/ui/components/ScrollArea";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/shared/ui/components/Tabs";
import { Separator } from "@/shared/ui/components/Separator";
import { Skeleton } from "@/shared/ui/components/Skeleton";
import { Button } from "@/shared/ui/components/Button";
import { usePanelStack } from "../../contexts/PanelStackContext";
import {
  ProspectProfileHeader,
  type ProspectProfileHeaderProps,
} from "./ProspectProfileHeader";
import { PipelineTimeline, type PipelineStage } from "./PipelineTimeline";
import { ProspectDetailsCard } from "./ProspectDetailsCard";
import type { ProspectContactSource } from "@/shared/lib/utils/contact/contactUtils";
import { PainSolutionGrid, type PainPoint } from "./PainSolutionGrid";
import { SocialProfileLinks, type SocialProfiles } from "./SocialProfileLinks";
import { RelevantActivityTab } from "./tabs/RelevantActivityTab";
import { YourInteractionsTab } from "./tabs/YourInteractionsTab";
import { ActivityLogTab } from "./tabs/ActivityLogTab";
import { OutreachPlanSection } from "./OutreachPlanSection";
import { useIsMobile } from "@/shared/ui/hooks/useMobile";
import { Drawer, DrawerContent } from "@/shared/ui/components/Drawer";
import { useTwitterProfileNavigation } from "@/features/webapp/ui/components/tweet/useTwitterProfileNavigation";
import { extractTwitterUsername } from "@/shared/lib/utils/url/socialProfiles";
import { getTwitterPostId } from "@/shared/lib/twitter/contracts";
import type { TwitterUrlEntity } from "@/shared/lib/twitter/profileLinks";
import { useActiveUseCaseLabels } from "@/shared/hooks";
import { getProspectDisplayTimestamp } from "../../lib/getProspectDisplayTimestamp";
import {
  UI_PREVIEW_ACTIVITY,
  UI_PREVIEW_INTERACTIONS,
} from "../../lib/uiPreviewData";

export interface ProspectProfileData {
  id: string;
  workspaceId?: string;
  displayName?: string;
  verified?: boolean;
  title?: string;
  avatarUrl?: string;
  profileUrl?: string;
  platform?: "twitter" | "linkedin";
  prospectType?: "individual" | "organization" | "unknown";
  briefIntro?: string;
  qualificationReasoning?: string;
  pipelineStage?: PipelineStage;
  stageTimestamps?: Partial<Record<PipelineStage, number>>;
  qualificationStatus?: "pending" | "qualified" | "disqualified";
  qualificationScore?: number;
  status?: "new" | "contacted" | "in_progress" | "converted" | "archived";
  qualifiedAt?: number;
  readyAt?: number;
  createdAt?: number;
  company?: string;
  websiteUrl?: string;
  websiteHref?: string;
  websiteDisplayText?: string;
  bioUrlEntities?: TwitterUrlEntity[];
  email?: string;
  emailSource?: ProspectContactSource;
  phone?: string;
  phoneSource?: ProspectContactSource;
  contactInfoFetchedAt?: number;
  finance?: {
    displayValue: string;
    evidencePosts?: unknown[];
  };
  qualificationSources?: Array<{
    sourceId?: string;
    sourcePost: unknown;
  }>;
  location?: string;
  evidencePosts?: unknown[];
  painPoints?: PainPoint[];
  socialProfiles?: SocialProfiles;
  discoverySource?: "search_post" | "search_people" | "conversation_reply";
  updatedAt?: number;
}

export interface ProspectProfilePanelProps {
  preview?: ProspectProfileHeaderProps["preview"];
  initialTab?: ProfileTab;
  onOpenConversation?: () => void;
  /** Prospect data to display */
  prospect?: ProspectProfileData;
  /** Loading state */
  loading?: boolean;
  /** Handler for Chat with Agent button */
  onChatWithAgent?: () => void;
  /** Handler for back button (defaults to popPanel) */
  onBack?: () => void;
  /** Additional className */
  className?: string;
  /** Disable mobile drawer wrap (for dedicated page) */
  disableMobileDrawer?: boolean;
  /** Read-only onboarding preview mode */
  mode?: "default" | "onboarding_preview" | "ui_preview";
  /** Override evidence panel behavior for embedded/read-only surfaces */
  onOpenEvidencePosts?: (args: {
    title: string;
    posts: unknown[];
    platform: "twitter" | "linkedin";
  }) => void;
  /** Override X/Twitter profile panel behavior for embedded surfaces */
  onOpenTwitterProfile?: (username: string) => void;
  /** Override LinkedIn profile panel behavior for embedded surfaces */
  onOpenLinkedInProfile?: (args: { prospectId: string; url?: string }) => void;
  /**
   * Optional replacement for the Convex-wired OutreachPlanSection, rendered
   * at the exact same spot (directly under the profile header). Used by
   * read-only surfaces (ui_preview) that supply their own plan content.
   */
  renderOutreachPlanSection?: (prospectId: string) => React.ReactNode;
}

type ProfileTab =
  | "overview"
  | "relevant-activity"
  | "interactions"
  | "activity-log";

export function ProspectProfilePanel({
  prospect,
  loading = false,
  onChatWithAgent,
  onBack,
  className,
  disableMobileDrawer = false,
  mode = "default",
  onOpenEvidencePosts,
  onOpenTwitterProfile,
  onOpenLinkedInProfile,
  renderOutreachPlanSection,
  preview,
  initialTab = "overview",
  onOpenConversation,
}: ProspectProfilePanelProps) {
  const { entitySingular } = useActiveUseCaseLabels();
  const entitySingularLower = entitySingular.toLowerCase();
  const { popPanel, pushPanel } = usePanelStack();
  const { openProfile } = useTwitterProfileNavigation();
  const [activeTab, setActiveTab] = React.useState<ProfileTab>(initialTab);
  const [showFullIntro, setShowFullIntro] = React.useState(false);
  const isMobile = useIsMobile();
  const isUiPreview = mode === "ui_preview";
  const isReadOnlyPreview = mode !== "default";

  // Handle pain point click - push evidence panel
  const handlePainClick = (painPoint: PainPoint) => {
    const evidencePosts = Array.isArray(painPoint.evidencePosts)
      ? painPoint.evidencePosts
      : [];
    if (evidencePosts.length === 0) {
      return;
    }

    const payload = {
      title: "Posts",
      posts: evidencePosts,
      platform: prospect?.platform || "twitter",
    } as const;

    if (onOpenEvidencePosts) {
      onOpenEvidencePosts(payload);
      return;
    }

    pushPanel("evidence-posts", payload);
  };

  // Handle finance click - push evidence panel
  const handleFinanceClick = () => {
    if (!prospect) {
      return;
    }

    const evidencePosts = Array.isArray(prospect?.finance?.evidencePosts)
      ? prospect.finance.evidencePosts
      : [];
    if (evidencePosts.length > 0) {
      const payload = {
        title: "Posts",
        posts: evidencePosts,
        platform: prospect.platform || "linkedin",
      } as const;

      if (onOpenEvidencePosts) {
        onOpenEvidencePosts(payload);
        return;
      }

      pushPanel("evidence-posts", payload);
    }
  };

  const handleQualificationSourcesClick = () => {
    if (!prospect) {
      return;
    }

    const posts = (prospect.qualificationSources ?? []).flatMap((source) =>
      source.sourcePost ? [source.sourcePost] : []
    );
    if (posts.length === 0) {
      return;
    }

    const payload = {
      title: "Source",
      posts,
      platform: prospect.platform || "twitter",
    } as const;

    if (onOpenEvidencePosts) {
      onOpenEvidencePosts(payload);
      return;
    }

    pushPanel("evidence-posts", payload);
  };

  // Handle Twitter button - push Twitter profile panel
  const handleTwitterClick = React.useCallback(
    (username: string) => {
      if (onOpenTwitterProfile) {
        onOpenTwitterProfile(username);
        return;
      }

      void openProfile({ username });
    },
    [onOpenTwitterProfile, openProfile]
  );

  const handleLinkedInProfileClick = React.useCallback(() => {
    if (!prospect) {
      return;
    }

    if (prospect.id) {
      if (onOpenLinkedInProfile) {
        onOpenLinkedInProfile({
          prospectId: prospect.id,
          url: prospect.socialProfiles?.linkedin?.url ?? prospect.profileUrl,
        });
        return;
      }

      pushPanel("linkedin-profile", { prospectId: prospect.id });
      return;
    }

    const profileUrl =
      prospect.socialProfiles?.linkedin?.url ?? prospect.profileUrl;
    if (profileUrl) {
      window.open(profileUrl, "_blank", "noopener,noreferrer");
    }
  }, [onOpenLinkedInProfile, prospect, pushPanel]);

  const handleViewPlatformProfile = React.useCallback(() => {
    if (!prospect) return;

    if (prospect.platform === "twitter") {
      const username =
        prospect.socialProfiles?.twitter?.username ||
        (prospect.profileUrl
          ? extractTwitterUsername(prospect.profileUrl)
          : undefined);

      if (!username) return;

      handleTwitterClick(username);
      return;
    }

    if (prospect.platform === "linkedin") {
      handleLinkedInProfileClick();
      return;
    }

    if (prospect.profileUrl) {
      window.open(prospect.profileUrl, "_blank", "noopener,noreferrer");
    }
  }, [handleLinkedInProfileClick, handleTwitterClick, prospect]);

  const handleOpenDmPanel = () => {
    if (onOpenConversation) {
      onOpenConversation();
      return;
    }
    if (!prospect?.id) {
      return;
    }

    pushPanel("platform-conversation", {
      prospectId: prospect.id,
      platform: prospect.platform,
    });
  };

  // Close handler - use onBack if provided, otherwise popPanel
  const handleClose = () => {
    if (onBack) {
      onBack();
    } else {
      popPanel();
    }
  };

  const relevantActivityPosts = React.useMemo(() => {
    if (!prospect) return [];

    return dedupePostsById([
      ...(prospect.evidencePosts || []),
      ...(prospect.painPoints?.flatMap((pp) => pp.evidencePosts || []) || []),
      ...(prospect.finance?.evidencePosts || []),
      ...(prospect.qualificationSources?.map((source) => source.sourcePost) ||
        []),
    ]);
  }, [prospect]);

  const panel = (
    <aside
      className={cn(
        "flex h-full min-h-0 w-full max-w-lg flex-1 overflow-hidden md:min-w-0",
        className
      )}
    >
      <PageLayout className="flex flex-col md:w-full">
        <PageHeader title="Profile" onBack={handleClose} />
        <ScrollArea
          className="prospect-profile-scrollarea min-h-0 flex-1"
          viewportClassName="pb-8"
        >
          <PageContent>
            {loading ? (
              <ProfileSkeleton />
            ) : prospect ? (
              <div>
                {/* Header */}
                <ProspectProfileHeader
                  prospectId={prospect.id}
                  status={prospect.status}
                  name={prospect.displayName}
                  verified={prospect.verified}
                  title={prospect.title}
                  avatarUrl={prospect.avatarUrl}
                  profileUrl={prospect.profileUrl}
                  platform={prospect.platform}
                  prospectType={prospect.prospectType}
                  timestamp={getProspectDisplayTimestamp(prospect)}
                  onChatWithAgent={onChatWithAgent}
                  onViewPlatformProfile={handleViewPlatformProfile}
                  onOpenDmPanel={handleOpenDmPanel}
                  mode={mode}
                  preview={preview}
                />

                {/* Outreach Plan Section - directly under header */}
                {mode === "default" ? (
                  <section className="px-4 pb-4">
                    <OutreachPlanSection prospectId={prospect.id} />
                  </section>
                ) : renderOutreachPlanSection ? (
                  <section className="px-4 pb-4">
                    {renderOutreachPlanSection(prospect.id)}
                  </section>
                ) : null}

                <Separator orientation="horizontal" className="my-0" />

                {/* Tabs */}
                <Tabs
                  value={activeTab}
                  onValueChange={(v) => setActiveTab(v as ProfileTab)}
                >
                  {/* Scrollable tabs container */}
                  <div className="border-border relative border-b">
                    <div className="scroll-fade-x scrollbar-none overflow-x-auto [overflow-y:clip] px-4 [&::-webkit-scrollbar]:hidden">
                      <TabsList variant="underline">
                        <TabsTrigger value="overview" variant="underline">
                          Overview
                        </TabsTrigger>
                        <TabsTrigger
                          value="relevant-activity"
                          variant="underline"
                        >
                          Relevant activity
                        </TabsTrigger>
                        <TabsTrigger value="interactions" variant="underline">
                          Your interactions
                        </TabsTrigger>
                        <TabsTrigger value="activity-log" variant="underline">
                          Activity log
                        </TabsTrigger>
                      </TabsList>
                    </div>
                  </div>

                  {/* Overview Tab */}
                  <TabsContent value="overview" className="mt-0">
                    {/* Brief Intro */}
                    {prospect.briefIntro && (
                      <section className="space-y-2 p-4">
                        <h3 className="text-sm font-medium">Brief intro</h3>
                        <p
                          className={cn(
                            "text-foreground [&_a]:text-muted-foreground text-sm whitespace-pre-line [&_a]:hover:underline",
                            !showFullIntro && "line-clamp-3"
                          )}
                        >
                          {parseText(
                            prospect.briefIntro,
                            { urls: prospect.bioUrlEntities },
                            {
                              onMentionClick: (username) =>
                                void openProfile({ username }),
                            }
                          )}
                        </p>
                        {prospect.briefIntro.length > 150 && (
                          <Button
                            variant="outline"
                            size="xs"
                            onClick={() => setShowFullIntro((prev) => !prev)}
                          >
                            {showFullIntro ? "Show less" : "Show more"}
                          </Button>
                        )}
                      </section>
                    )}

                    <Separator orientation="horizontal" className="my-0" />

                    {/* Pipeline Timeline */}
                    <section className="px-4 pt-4">
                      <PipelineTimeline
                        currentStage={prospect.pipelineStage || "new"}
                        stageTimestamps={prospect.stageTimestamps}
                      />
                    </section>

                    <Separator orientation="horizontal" className="my-0" />

                    {/* Details */}
                    <section className="px-4 py-4">
                      {mode === "default" ? (
                        <LiveProspectDetailsCard
                          prospect={prospect}
                          onFinanceClick={handleFinanceClick}
                          onQualificationSourcesClick={
                            handleQualificationSourcesClick
                          }
                        />
                      ) : (
                        <ProspectDetailsCard
                          qualificationReasoning={
                            prospect.qualificationReasoning
                          }
                          qualificationStatus={prospect.qualificationStatus}
                          qualificationScore={prospect.qualificationScore}
                          qualificationSourceCount={
                            prospect.qualificationSources?.length
                          }
                          status={prospect.status}
                          company={prospect.company}
                          websiteUrl={prospect.websiteUrl}
                          websiteHref={prospect.websiteHref}
                          websiteDisplayText={prospect.websiteDisplayText}
                          email={prospect.email}
                          emailSource={prospect.emailSource}
                          phone={prospect.phone}
                          phoneSource={prospect.phoneSource}
                          finance={prospect.finance?.displayValue}
                          location={prospect.location}
                          foundViaLabel={
                            prospect.platform === "twitter"
                              ? prospect.discoverySource ===
                                "conversation_reply"
                                ? "X reply"
                                : "X search"
                              : undefined
                          }
                          onFinanceClick={handleFinanceClick}
                          onQualificationSourcesClick={
                            handleQualificationSourcesClick
                          }
                        />
                      )}
                    </section>

                    <Separator orientation="horizontal" className="my-0" />

                    {/* Pain Points / Solutions */}
                    {prospect.painPoints && prospect.painPoints.length > 0 && (
                      <section className="px-4 py-4">
                        <PainSolutionGrid
                          painPoints={prospect.painPoints}
                          onPainClick={handlePainClick}
                        />
                      </section>
                    )}

                    <Separator orientation="horizontal" className="my-0" />

                    {/* Social Profiles */}
                    <section className="px-4 py-4">
                      <SocialProfileLinks
                        profiles={prospect.socialProfiles}
                        onTwitterClick={handleTwitterClick}
                        onLinkedInClick={handleLinkedInProfileClick}
                      />
                    </section>
                  </TabsContent>

                  {/* Relevant Activity Tab */}
                  <TabsContent value="relevant-activity" className="mt-0">
                    <RelevantActivityTab
                      offline={isReadOnlyPreview}
                      prospectId={prospect.id}
                      platform={prospect.platform || "twitter"}
                      evidencePosts={relevantActivityPosts}
                      discoverySource={prospect.discoverySource}
                      readOnly={isReadOnlyPreview}
                    />
                  </TabsContent>

                  {/* Your Interactions Tab */}
                  <TabsContent value="interactions" className="mt-0">
                    <YourInteractionsTab
                      prospectId={prospect.id}
                      platform={prospect.platform || "twitter"}
                      readOnly={isReadOnlyPreview}
                      syncEnabled={activeTab === "interactions"}
                      previewInteractions={
                        isUiPreview ? UI_PREVIEW_INTERACTIONS : undefined
                      }
                    />
                  </TabsContent>

                  {/* Activity Log Tab */}
                  <TabsContent value="activity-log" className="mt-0">
                    <ActivityLogTab
                      prospectId={prospect.id}
                      prospectName={prospect.displayName}
                      prospectAvatarUrl={prospect.avatarUrl}
                      prospectPlatform={prospect.platform}
                      previewActivities={
                        isUiPreview ? UI_PREVIEW_ACTIVITY : undefined
                      }
                    />
                  </TabsContent>
                </Tabs>
              </div>
            ) : (
              <div className="text-muted-foreground py-8 text-center text-sm">
                No {entitySingularLower} selected.
              </div>
            )}
          </PageContent>
        </ScrollArea>
      </PageLayout>
    </aside>
  );

  if (isMobile && !disableMobileDrawer) {
    return (
      <Drawer open onOpenChange={(o) => !o && handleClose()}>
        <DrawerContent className="mt-0 flex h-dvh max-h-dvh">
          <div className="flex h-full w-full flex-col">
            <div className="scroll-fade min-h-0 flex-1 overflow-y-auto">
              {panel}
            </div>
          </div>
        </DrawerContent>
      </Drawer>
    );
  }

  return panel;
}

/**
 * Connected details card mounted only in live (`mode="default"`) views so
 * read-only preview surfaces outside ConvexProvider never invoke `useAction`.
 */
function LiveProspectDetailsCard({
  prospect,
  onFinanceClick,
  onQualificationSourcesClick,
}: {
  prospect: ProspectProfileData;
  onFinanceClick?: () => void;
  onQualificationSourcesClick?: () => void;
}) {
  const [isLoadingContactInfo, setIsLoadingContactInfo] = React.useState(false);
  const [contactInfoError, setContactInfoError] = React.useState<string | null>(
    null
  );
  const getProspectContactInfo = useAction(api.linkedin.getProspectContactInfo);
  const requestGenerationRef = React.useRef(0);

  React.useEffect(() => {
    requestGenerationRef.current += 1;
    setIsLoadingContactInfo(false);
    setContactInfoError(null);
  }, [prospect.id]);

  const canLoadContactInfo =
    prospect.platform === "linkedin" &&
    Boolean(prospect.id) &&
    !prospect.email &&
    !prospect.phone &&
    prospect.contactInfoFetchedAt === undefined;

  const contactInfoChecked =
    prospect.platform === "linkedin" &&
    !prospect.email &&
    !prospect.phone &&
    prospect.contactInfoFetchedAt !== undefined;

  const handleLoadContactInfo = React.useCallback(async () => {
    if (!prospect.id || isLoadingContactInfo) {
      return;
    }

    const requestGeneration = requestGenerationRef.current + 1;
    requestGenerationRef.current = requestGeneration;
    setIsLoadingContactInfo(true);
    setContactInfoError(null);

    try {
      const result = await getProspectContactInfo({
        prospectId: prospect.id as Id<"prospects">,
        force: contactInfoChecked,
      });

      if (requestGenerationRef.current !== requestGeneration) {
        return;
      }

      if (result?.error) {
        setContactInfoError(result.error);
      }
    } catch {
      if (requestGenerationRef.current === requestGeneration) {
        setContactInfoError(
          "Couldn't load contact details right now. Try again."
        );
      }
    } finally {
      if (requestGenerationRef.current === requestGeneration) {
        setIsLoadingContactInfo(false);
      }
    }
  }, [
    contactInfoChecked,
    getProspectContactInfo,
    isLoadingContactInfo,
    prospect.id,
  ]);

  return (
    <ProspectDetailsCard
      qualificationReasoning={prospect.qualificationReasoning}
      qualificationStatus={prospect.qualificationStatus}
      qualificationScore={prospect.qualificationScore}
      qualificationSourceCount={prospect.qualificationSources?.length}
      status={prospect.status}
      company={prospect.company}
      websiteUrl={prospect.websiteUrl}
      websiteHref={prospect.websiteHref}
      websiteDisplayText={prospect.websiteDisplayText}
      email={prospect.email}
      emailSource={prospect.emailSource}
      phone={prospect.phone}
      phoneSource={prospect.phoneSource}
      canLoadContactInfo={canLoadContactInfo}
      isLoadingContactInfo={isLoadingContactInfo}
      contactInfoChecked={contactInfoChecked}
      contactInfoError={contactInfoError}
      onLoadContactInfo={handleLoadContactInfo}
      finance={prospect.finance?.displayValue}
      location={prospect.location}
      foundViaLabel={
        prospect.platform === "twitter"
          ? prospect.discoverySource === "conversation_reply"
            ? "X reply"
            : "X search"
          : undefined
      }
      onFinanceClick={onFinanceClick}
      onQualificationSourcesClick={onQualificationSourcesClick}
    />
  );
}

function dedupePostsById(posts: unknown[]): unknown[] {
  const seen = new Set<string>();

  return posts.filter((post) => {
    const postId = getPostId(post);
    if (!postId) return true;
    if (seen.has(postId)) return false;
    seen.add(postId);
    return true;
  });
}

function getPostId(post: unknown): string | null {
  if (!post || typeof post !== "object") return null;

  const twitterPostId = getTwitterPostId(post);
  if (twitterPostId) {
    return twitterPostId;
  }

  const postRecord = post as Record<string, unknown>;

  if (typeof postRecord.id_str === "string" && postRecord.id_str.length > 0) {
    return postRecord.id_str;
  }

  if (typeof postRecord.postID === "string" && postRecord.postID.length > 0) {
    return postRecord.postID;
  }

  if (typeof postRecord.id === "string" && postRecord.id.length > 0) {
    return postRecord.id;
  }

  if (typeof postRecord.id === "number") {
    return String(postRecord.id);
  }

  if (typeof postRecord.urn === "string" && postRecord.urn.length > 0) {
    return postRecord.urn;
  }

  return null;
}

/** Loading skeleton for the profile panel */
function ProfileSkeleton() {
  return (
    <div className="space-y-0">
      {/* Header skeleton */}
      <div className="flex flex-wrap items-start gap-3 px-4 py-4">
        <Skeleton className="size-12 rounded-full" />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex items-center gap-1">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-3 w-16" />
          </div>
          <Skeleton className="h-3 w-32" />
        </div>
        <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto">
          <Skeleton className="h-8 w-8 rounded" />
          <Skeleton className="h-8 w-24 rounded" />
        </div>
      </div>

      {/* Outreach Plan Section skeleton */}
      <section className="px-4 py-4">
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-3 w-16" />
            </div>
            <div className="flex gap-2">
              <Skeleton className="h-8 w-16 rounded" />
              <Skeleton className="h-8 w-20 rounded" />
            </div>
          </div>
          <Skeleton className="h-20 w-full rounded-lg" />
          <div className="space-y-2">
            <Skeleton className="h-16 w-full rounded" />
            <Skeleton className="h-16 w-full rounded" />
          </div>
        </div>
      </section>

      <Separator orientation="horizontal" className="my-0" />

      {/* Tabs skeleton */}
      <div className="border-border relative border-b">
        <div className="scroll-fade-x scrollbar-none overflow-x-auto [overflow-y:clip] px-4 [&::-webkit-scrollbar]:hidden">
          <div className="inline-flex items-center gap-1">
            <Skeleton className="h-6 w-20" />
            <Skeleton className="h-6 w-28" />
            <Skeleton className="h-6 w-28" />
            <Skeleton className="h-6 w-24" />
          </div>
        </div>
      </div>

      {/* Overview Tab Content skeleton */}
      <div className="space-y-0">
        {/* Brief intro skeleton */}
        <section className="space-y-2 p-4">
          <Skeleton className="h-4 w-20" />
          <div className="space-y-1">
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-3/4" />
          </div>
          <Skeleton className="h-4 w-16" />
        </section>

        <Separator orientation="horizontal" className="my-0" />

        {/* Pipeline Timeline skeleton */}
        <section className="px-4 pt-4">
          <div className="mb-2 flex items-center justify-between">
            <Skeleton className="h-4 w-16" />
            <div className="flex gap-1">
              <Skeleton className="h-8 w-8 rounded" />
              <Skeleton className="h-8 w-8 rounded" />
            </div>
          </div>
          <div className="flex gap-4 pb-4">
            {[1, 2, 3, 4, 5].map((i) => (
              <div
                key={i}
                className="flex min-w-[100px] flex-col items-center gap-2"
              >
                <Skeleton className="h-2 w-2 rounded-full" />
                <Skeleton className="h-3 w-12" />
                <Skeleton className="h-3 w-16" />
              </div>
            ))}
          </div>
        </section>

        <Separator orientation="horizontal" className="my-0" />

        {/* Details Card skeleton */}
        <section className="px-4 py-4">
          <div className="space-y-1">
            {/* Fit row */}
            <div className="flex items-center gap-3 py-1.5">
              <div className="flex w-28 shrink-0 items-center gap-2">
                <Skeleton className="h-4 w-4" />
                <Skeleton className="h-4 w-8" />
              </div>
              <div className="flex items-center gap-2">
                <Skeleton className="h-3 w-24" />
                <Skeleton className="h-4 w-10" />
              </div>
            </div>
            {/* Status row */}
            <div className="flex items-center gap-3 py-1.5">
              <div className="flex w-28 shrink-0 items-center gap-2">
                <Skeleton className="h-4 w-4" />
                <Skeleton className="h-4 w-12" />
              </div>
              <Skeleton className="h-5 w-20 rounded-full" />
            </div>
            {/* Company row */}
            <div className="flex items-center gap-3 py-1.5">
              <div className="flex w-28 shrink-0 items-center gap-2">
                <Skeleton className="h-4 w-4" />
                <Skeleton className="h-4 w-14" />
              </div>
              <Skeleton className="h-4 w-32" />
            </div>
            {/* Website row */}
            <div className="flex items-center gap-3 py-1.5">
              <div className="flex w-28 shrink-0 items-center gap-2">
                <Skeleton className="h-4 w-4" />
                <Skeleton className="h-4 w-20" />
              </div>
              <Skeleton className="h-4 w-40" />
            </div>
            {/* Show more button */}
            <Skeleton className="mt-2 h-8 w-24 rounded" />
          </div>
        </section>

        <Separator orientation="horizontal" className="my-0" />

        {/* Pain Solution Grid skeleton */}
        <section className="px-4 py-4">
          <div className="space-y-3">
            {/* Header */}
            <div className="grid grid-cols-2 gap-4">
              <div className="relative pl-3">
                <Skeleton className="absolute top-0 left-0 h-full w-1" />
                <Skeleton className="h-4 w-20" />
              </div>
              <div className="relative pl-3">
                <Skeleton className="absolute top-0 left-0 h-full w-1" />
                <Skeleton className="h-4 w-16" />
              </div>
            </div>
            {/* Rows */}
            <div className="space-y-2">
              {[1, 2].map((i) => (
                <div key={i} className="grid grid-cols-2 gap-4">
                  <div className="relative pl-3">
                    <Skeleton className="absolute top-0 left-0 h-full w-1" />
                    <Skeleton className="h-8 w-full" />
                  </div>
                  <div className="relative pl-3">
                    <Skeleton className="absolute top-0 left-0 h-full w-1" />
                    <Skeleton className="h-8 w-full" />
                  </div>
                </div>
              ))}
            </div>
            {/* Show more button */}
            <Skeleton className="h-8 w-full rounded" />
          </div>
        </section>

        <Separator orientation="horizontal" className="my-0" />

        {/* Social Profiles skeleton */}
        <section className="px-4 py-4">
          <div className="space-y-2">
            <Skeleton className="h-4 w-28" />
            <div className="flex gap-2">
              <Skeleton className="h-8 w-24 rounded" />
              <Skeleton className="h-8 w-24 rounded" />
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
