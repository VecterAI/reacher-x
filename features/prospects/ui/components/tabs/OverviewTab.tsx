"use client";

/**
 * OverviewTab
 * Displays the main overview content for a prospect profile.
 */

import { Separator } from "@/shared/ui/components/Separator";
import { BriefIntro } from "../BriefIntro";
import { PipelineTimeline, type PipelineStage } from "../PipelineTimeline";
import { ProspectDetailsCard } from "../ProspectDetailsCard";
import { PainSolutionGrid, type PainPoint } from "../PainSolutionGrid";
import { SocialProfileLinks, type SocialProfiles } from "../SocialProfileLinks";
import type { Doc } from "@/convex/_generated/dataModel";
import type { TwitterUrlEntity } from "@/shared/lib/twitter/profileLinks";
import type { ProspectContactSource } from "@/shared/lib/utils/contact/contactUtils";
import {
  getWorkspaceUseCase,
  type WorkspaceUseCaseKey,
} from "@/shared/lib/workspaceUseCases";

export interface OverviewTabProps {
  briefIntro?: string;
  pipelineStage?: PipelineStage;
  stageTimestamps?: Partial<Record<PipelineStage, number>>;
  qualificationStatus?: Doc<"prospects">["qualificationStatus"];
  qualificationScore?: number;
  status?: "new" | "contacted" | "in_progress" | "converted" | "archived";
  company?: string;
  websiteUrl?: string;
  websiteHref?: string;
  websiteDisplayText?: string;
  bioUrlEntities?: TwitterUrlEntity[];
  email?: string;
  emailSource?: ProspectContactSource;
  phone?: string;
  phoneSource?: ProspectContactSource;
  finance?: { displayValue: string };
  location?: string;
  foundViaLabel?: string;
  painPoints?: PainPoint[];
  useCaseKey?: WorkspaceUseCaseKey;
  socialProfiles?: SocialProfiles;
  onPainClick?: (painPoint: PainPoint) => void;
  onFinanceClick?: () => void;
  onTwitterClick?: (username: string) => void;
}

export function OverviewTab({
  briefIntro,
  pipelineStage = "new",
  stageTimestamps,
  qualificationStatus,
  qualificationScore,
  status,
  company,
  websiteUrl,
  websiteHref,
  websiteDisplayText,
  bioUrlEntities,
  email,
  emailSource,
  phone,
  phoneSource,
  finance,
  location,
  foundViaLabel,
  painPoints,
  useCaseKey,
  socialProfiles,
  onPainClick,
  onFinanceClick,
  onTwitterClick,
}: OverviewTabProps) {
  const { profileSignals } = getWorkspaceUseCase(useCaseKey);

  return (
    <>
      {briefIntro && <BriefIntro text={briefIntro} urls={bioUrlEntities} />}

      <Separator />

      <section className="px-4 pt-4">
        <PipelineTimeline
          currentStage={pipelineStage}
          stageTimestamps={stageTimestamps}
        />
      </section>

      <Separator />

      <section className="px-4 py-4">
        <ProspectDetailsCard
          qualificationStatus={qualificationStatus}
          qualificationScore={qualificationScore}
          status={status}
          company={company}
          websiteUrl={websiteUrl}
          websiteHref={websiteHref}
          websiteDisplayText={websiteDisplayText}
          email={email}
          emailSource={emailSource}
          phone={phone}
          phoneSource={phoneSource}
          finance={finance?.displayValue}
          location={location}
          foundViaLabel={foundViaLabel}
          onFinanceClick={onFinanceClick}
        />
      </section>

      <Separator />

      {painPoints && painPoints.length > 0 && (
        <>
          <section className="px-4 py-4">
            <PainSolutionGrid
              painPoints={painPoints}
              signalLabel={profileSignals.signalColumnLabel}
              fitLabel={profileSignals.fitColumnLabel}
              onPainClick={onPainClick}
            />
          </section>
          <Separator />
        </>
      )}

      <section className="px-4 py-4">
        <SocialProfileLinks
          profiles={socialProfiles}
          onTwitterClick={onTwitterClick}
        />
      </section>
    </>
  );
}
