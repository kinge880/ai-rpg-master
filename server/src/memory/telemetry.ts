export interface MemoryRetrievalTelemetry {
  campaignId: string;
  timestamp: string;
  durationMs: number;
  totalChars: number;
  estimatedTokens: number;
  toolSchemaEstimatedTokens?: number;
  totalRequestEstimatedTokens?: number;
  actualInputTokens?: number;
  budgetBreakdown?: {
    tier1Chars: number;
    tier2Chars: number;
    rulesChars: number;
    recentEventsChars: number;
  };
  retrieved: {
    npcsCount: number;
    npcNames: string[];
    charactersCount: number;
    mapNodesCount: number;
    summariesCount: number;
    recentEventsCount: number;
    privateEventsIncluded: number;
    wikiChars: number;
    wikiLocationsIncluded: string[];
    wikiNpcsIncluded: string[];
    wikiRulesIncluded: string[];
  };
  discarded: {
    totalEventsInDb: number;
    olderEventsOmitted: number;
    wikiLocationsOmitted: string[];
    wikiNpcsOmitted: string[];
  };
  selectionReasons: string[];
  privacyWarnings: string[];
}

const telemetryByCampaign = new Map<string, MemoryRetrievalTelemetry[]>();
const MAX_ENTRIES_PER_CAMPAIGN = 10;

export function recordMemoryTelemetry(entry: MemoryRetrievalTelemetry): void {
  const list = telemetryByCampaign.get(entry.campaignId) ?? [];
  list.push(entry);
  if (list.length > MAX_ENTRIES_PER_CAMPAIGN) {
    list.splice(0, list.length - MAX_ENTRIES_PER_CAMPAIGN);
  }
  telemetryByCampaign.set(entry.campaignId, list);
}

export function getMemoryTelemetry(campaignId: string): MemoryRetrievalTelemetry[] {
  return [...(telemetryByCampaign.get(campaignId) ?? [])];
}

export function clearCampaignTelemetry(campaignId: string): void {
  telemetryByCampaign.delete(campaignId);
}
