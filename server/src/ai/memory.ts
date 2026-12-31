import type { AIMessage } from './types.js';
import { GameDatabase } from '../db/database.js';
import type { WikiEngine } from '../wiki/wikiEngine.js';
import { compileGMContext, type ContextCompilerOptions } from '../memory/contextCompiler.js';
import type { RetrievedCampaignMemory } from '../memory/memoryEngine.js';
import type { MemoryRetrievalTelemetry } from '../memory/telemetry.js';

export function buildStructuredGMContextWithTelemetry(
  db: GameDatabase,
  campaignId: string,
  wiki?: WikiEngine,
  options?: ContextCompilerOptions
): {
  messages: AIMessage[];
  telemetry: MemoryRetrievalTelemetry | null;
  retrieval?: RetrievedCampaignMemory;
} {
  return compileGMContext(db, campaignId, wiki, options);
}

export function buildStructuredGMContext(
  db: GameDatabase,
  campaignId: string,
  wiki?: WikiEngine,
  options?: ContextCompilerOptions
): AIMessage[] {
  return compileGMContext(db, campaignId, wiki, options).messages;
}
