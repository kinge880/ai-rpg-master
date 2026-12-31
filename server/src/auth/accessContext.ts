export type AudienceScope = 'public' | 'party' | 'private' | 'gm_only';
export type MemoryRecipientPrincipalType = 'player' | 'character' | 'npc';

export const CAMPAIGN_CAPABILITIES = {
  READ_ADMIN_VIEW: 'campaign:read_admin_view',
  READ_CHARACTER_SHEETS: 'campaign:read_character_sheets',
  READ_INTERNAL_NOTES: 'campaign:read_internal_notes',
  READ_COMBAT_INTERNALS: 'campaign:read_combat_internals',
  READ_EVENT_METADATA: 'campaign:read_event_metadata',
  READ_DICE_REQUEST_DETAILS: 'campaign:read_dice_request_details',
  READ_CONSISTENCY_REPORT: 'campaign:read_consistency_report',
  READ_SECRETS: 'campaign:read_secrets',
  READ_USAGE_LOGS: 'campaign:read_usage_logs',
} as const;

export const GLOBAL_CAPABILITIES = {
  READ_GLOBAL_USAGE_LOGS: 'system:read_global_usage_logs',
} as const;

export const ALL_HOST_CAMPAIGN_CAPABILITIES: readonly string[] = Object.freeze(
  Object.values(CAMPAIGN_CAPABILITIES)
);

export type AuthenticatedPrincipal =
  | {
      readonly type: 'anonymous';
      readonly campaignId: string;
    }
  | {
      readonly type: 'player';
      readonly playerId: string;
      readonly campaignId: string;
      readonly controlledCharacterIds: readonly string[];
    }
  | {
      readonly type: 'host';
      readonly hostId: string;
      readonly campaignId: string;
      readonly capabilities: readonly string[];
    }
  | {
      readonly type: 'system';
      readonly serviceId: string;
      readonly campaignId: string;
      readonly capabilities: readonly string[];
    };

declare const AccessContextBrand: unique symbol;
declare const GlobalAdminBrand: unique symbol;

export type AuthenticatedAccessContext = Readonly<{
  readonly [AccessContextBrand]: true;
  readonly principal: AuthenticatedPrincipal;
  readonly campaignId: string;
  readonly allowedAudiences: readonly AudienceScope[];
  readonly partyId?: string;
}>;

export type GlobalAdminAccessContext = Readonly<{
  readonly [GlobalAdminBrand]: true;
  readonly principal: Readonly<{
    readonly type: 'global_admin';
    readonly hostId: string;
    readonly capabilities: readonly string[];
  }>;
}>;

const trustedAccessContexts = new WeakSet<object>();
const trustedGlobalAdminContexts = new WeakSet<object>();

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

export function assertCampaignId(campaignId: string): string {
  const trimmed = typeof campaignId === 'string' ? campaignId.trim() : '';
  if (!trimmed) {
    throw new Error('CampaignId obrigatório para operação isolada.');
  }
  return trimmed;
}

export function assertTrustedAccessContext(ctx: AuthenticatedAccessContext): AuthenticatedAccessContext {
  if (!ctx || typeof ctx !== 'object' || !trustedAccessContexts.has(ctx as object)) {
    throw new Error('ACCESS_CONTEXT_UNTRUSTED: contexto de acesso não emitido pelo servidor.');
  }
  assertCampaignId(ctx.campaignId);
  if (ctx.principal.campaignId !== ctx.campaignId) {
    throw new Error('ACCESS_CONTEXT_CAMPAIGN_MISMATCH: divergência entre principal.campaignId e context.campaignId.');
  }
  return ctx;
}

export function assertTrustedGlobalAdminAccessContext(ctx: GlobalAdminAccessContext): GlobalAdminAccessContext {
  if (!ctx || typeof ctx !== 'object' || !trustedGlobalAdminContexts.has(ctx as object)) {
    throw new Error('GLOBAL_ADMIN_CONTEXT_UNTRUSTED: contexto administrativo global não emitido pelo servidor.');
  }
  if (ctx.principal.type !== 'global_admin') {
    throw new Error('GLOBAL_ADMIN_CONTEXT_INVALID_PRINCIPAL');
  }
  return ctx;
}

export function hasCampaignCapability(ctx: AuthenticatedAccessContext, capability: string): boolean {
  assertTrustedAccessContext(ctx);
  if (ctx.principal.type !== 'host' && ctx.principal.type !== 'system') {
    return false;
  }
  return ctx.principal.capabilities.includes(capability);
}

export function hasGlobalCapability(ctx: GlobalAdminAccessContext, capability: string): boolean {
  assertTrustedGlobalAdminAccessContext(ctx);
  return ctx.principal.capabilities.includes(capability);
}

export const AccessContextFactory = {
  createAnonymous(campaignId: string): AuthenticatedAccessContext {
    const cid = assertCampaignId(campaignId);
    const ctx = deepFreeze({
      principal: { type: 'anonymous' as const, campaignId: cid },
      campaignId: cid,
      allowedAudiences: ['public'] as const,
    }) as unknown as AuthenticatedAccessContext;
    trustedAccessContexts.add(ctx as object);
    return ctx;
  },

  createPlayer(params: {
    campaignId: string;
    playerId: string;
    controlledCharacterIds: readonly string[];
    serverVerifiedPartyId?: string;
  }): AuthenticatedAccessContext {
    const cid = assertCampaignId(params.campaignId);
    const pid = params.playerId?.trim();
    if (!pid) {
      throw new Error('playerId obrigatório para principal player.');
    }
    const partyId = params.serverVerifiedPartyId?.trim() || undefined;
    const allowedAudiences: AudienceScope[] = partyId
      ? ['public', 'party', 'private']
      : ['public', 'private'];
    const ctx = deepFreeze({
      principal: {
        type: 'player' as const,
        playerId: pid,
        campaignId: cid,
        controlledCharacterIds: [...params.controlledCharacterIds],
      },
      campaignId: cid,
      allowedAudiences,
      ...(partyId ? { partyId } : {}),
    }) as unknown as AuthenticatedAccessContext;
    trustedAccessContexts.add(ctx as object);
    return ctx;
  },

  createHost(params: {
    campaignId: string;
    hostId: string;
    capabilities: readonly string[];
  }): AuthenticatedAccessContext {
    const cid = assertCampaignId(params.campaignId);
    const hostId = params.hostId?.trim();
    if (!hostId) {
      throw new Error('hostId obrigatório para principal host.');
    }
    const caps = [...new Set(params.capabilities)];
    const allowedAudiences: AudienceScope[] = caps.includes(CAMPAIGN_CAPABILITIES.READ_SECRETS)
      ? ['public', 'party', 'private', 'gm_only']
      : ['public'];
    const ctx = deepFreeze({
      principal: {
        type: 'host' as const,
        hostId,
        campaignId: cid,
        capabilities: caps,
      },
      campaignId: cid,
      allowedAudiences,
    }) as unknown as AuthenticatedAccessContext;
    trustedAccessContexts.add(ctx as object);
    return ctx;
  },

  createSystem(params: {
    campaignId: string;
    serviceId: string;
    capabilities?: readonly string[];
  }): AuthenticatedAccessContext {
    const cid = assertCampaignId(params.campaignId);
    const serviceId = params.serviceId?.trim();
    if (!serviceId) {
      throw new Error('serviceId obrigatório para principal system.');
    }
    const caps = params.capabilities ? [...new Set(params.capabilities)] : [...ALL_HOST_CAMPAIGN_CAPABILITIES];
    const ctx = deepFreeze({
      principal: {
        type: 'system' as const,
        serviceId,
        campaignId: cid,
        capabilities: caps,
      },
      campaignId: cid,
      allowedAudiences: ['public', 'party', 'private', 'gm_only'] as const,
    }) as unknown as AuthenticatedAccessContext;
    trustedAccessContexts.add(ctx as object);
    return ctx;
  },
};

export const GlobalAdminAccessContextFactory = {
  create(params: { hostId: string; capabilities: readonly string[] }): GlobalAdminAccessContext {
    const hostId = params.hostId?.trim();
    if (!hostId) {
      throw new Error('hostId obrigatório para GlobalAdminAccessContext.');
    }
    const ctx = deepFreeze({
      principal: {
        type: 'global_admin' as const,
        hostId,
        capabilities: [...new Set(params.capabilities)],
      },
    }) as unknown as GlobalAdminAccessContext;
    trustedGlobalAdminContexts.add(ctx as object);
    return ctx;
  },
};

export interface PrivateMemoryAuthorizationSubject {
  campaignId: string;
  visibility: string;
  recipientPrincipalType?: string | null;
  recipientPrincipalId?: string | null;
}

/**
 * Regra central obrigatória de autorização para memórias (inclusive FTS).
 * Nunca reduz autorização a `visibility IN allowedAudiences`.
 */
export function canReadPrivateMemory(
  ctx: AuthenticatedAccessContext,
  memory: PrivateMemoryAuthorizationSubject
): boolean {
  assertTrustedAccessContext(ctx);
  if (memory.campaignId !== ctx.campaignId) {
    return false;
  }
  const vis = memory.visibility as AudienceScope;
  if (!ctx.allowedAudiences.includes(vis)) {
    return false;
  }
  if (vis === 'public') {
    return true;
  }
  if (vis === 'party') {
    return ctx.principal.type === 'player'
      ? Boolean(ctx.partyId)
      : hasCampaignCapability(ctx, CAMPAIGN_CAPABILITIES.READ_SECRETS);
  }
  if (vis === 'gm_only') {
    return hasCampaignCapability(ctx, CAMPAIGN_CAPABILITIES.READ_SECRETS);
  }
  // vis === 'private'
  if (hasCampaignCapability(ctx, CAMPAIGN_CAPABILITIES.READ_SECRETS)) {
    return true;
  }
  if (ctx.principal.type !== 'player') {
    return false;
  }
  const rType = memory.recipientPrincipalType;
  const rId = memory.recipientPrincipalId?.trim();
  if (!rType || !rId) {
    return false;
  }
  if (rType === 'npc') {
    // Memórias privadas de NPC são acessíveis exclusivamente a host/system com READ_SECRETS.
    return false;
  }
  if (rType === 'player') {
    return rId === ctx.principal.playerId;
  }
  if (rType === 'character') {
    return ctx.principal.controlledCharacterIds.includes(rId);
  }
  return false;
}
