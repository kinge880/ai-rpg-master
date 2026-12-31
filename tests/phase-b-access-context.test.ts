import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import {
  AccessContextFactory,
  assertTrustedAccessContext,
  assertTrustedGlobalAdminAccessContext,
  CAMPAIGN_CAPABILITIES,
  canReadPrivateMemory,
  GLOBAL_CAPABILITIES,
  GlobalAdminAccessContextFactory,
} from '../server/src/auth/accessContext.js';
import { GameDatabase } from '../server/src/db/database.js';
import { assertTrustedGenerationToken } from '../server/src/db/lifecycleGuard.js';
import { CampaignReadModelProjector } from '../server/src/projection/campaignProjector.js';

describe('Fase B — B-01: AuthenticatedAccessContext, Capacidades, Memórias Privadas e DTOs', () => {
  it('rejeita contextos literais fabricados, tokens de geração fabricados e mutação de objetos congelados', () => {
    const forgedCtx = {
      principal: { type: 'host', hostId: 'evil', campaignId: 'c1', capabilities: ['campaign:read_secrets'] },
      campaignId: 'c1',
      allowedAudiences: ['public', 'party', 'private', 'gm_only'],
    };
    expect(() => assertTrustedAccessContext(forgedCtx as never)).toThrow(/ACCESS_CONTEXT_UNTRUSTED/);

    const hostCtx = AccessContextFactory.createHost({
      campaignId: 'c1',
      hostId: 'h1',
      capabilities: [CAMPAIGN_CAPABILITIES.READ_ADMIN_VIEW],
    });
    // Host de campanha NÃO pode ser aceito como GlobalAdminAccessContext
    expect(() => assertTrustedGlobalAdminAccessContext(hostCtx as never)).toThrow(/GLOBAL_ADMIN_CONTEXT_UNTRUSTED/);

    // Objetos e arrays internos são congelados em runtime
    expect(() => {
      (hostCtx.allowedAudiences as string[]).push('gm_only');
    }).toThrow();

    const forgedToken = { campaignId: 'c1', generation: 1, capturedAtUtc: new Date().toISOString() };
    expect(() => assertTrustedGenerationToken(forgedToken as never)).toThrow(/GENERATION_TOKEN_UNTRUSTED/);
  });

  it('valida principal anonymous (public apenas), canReadPrivateMemory e rejeita memória private sem destinatário', () => {
    const db = new GameDatabase(':memory:');
    try {
      const c1 = db.createCampaign({ title: 'Mesa 1', theme: 'Fantasia' });
      const p1 = db.joinPlayer(c1.id, 'Alice');
      const p2 = db.joinPlayer(c1.id, 'Bob');

      // Escrita de memória private sem destinatário deve ser rejeitada
      expect(() =>
        db.addCampaignMemory({
          campaignId: c1.id,
          memoryType: 'episodic',
          subject: 'Segredo',
          predicate: 'pertence',
          object: 'Alice',
          aliases: '',
          content: 'Alice encontrou a chave oculta.',
          status: 'confirmed',
          sourceEventIds: [],
          visibility: 'private',
          knownBy: [],
          importance: 0.9,
          confidence: 1,
        })
      ).toThrow(/PRIVATE_MEMORY_RECIPIENT_REQUIRED/);

      const memAlice = db.addCampaignMemory({
        campaignId: c1.id,
        memoryType: 'episodic',
        subject: 'Chave',
        predicate: 'guardada_por',
        object: 'Alice',
        aliases: '',
        content: 'Alice guarda a chave dos três corvos.',
        status: 'confirmed',
        sourceEventIds: [],
        visibility: 'private',
        knownBy: [p1.id],
        recipientPrincipalType: 'player',
        recipientPrincipalId: p1.id,
        importance: 0.9,
        confidence: 1,
      });

      const memNpc = db.addCampaignMemory({
        campaignId: c1.id,
        memoryType: 'semantic',
        subject: 'Borin',
        predicate: 'esconde',
        object: 'Traição',
        aliases: '',
        content: 'Borin planeja trair a guilda.',
        status: 'confirmed',
        sourceEventIds: [],
        visibility: 'private',
        knownBy: ['npc-borin'],
        recipientPrincipalType: 'npc',
        recipientPrincipalId: 'npc-borin',
        importance: 0.9,
        confidence: 1,
      });

      const anonCtx = AccessContextFactory.createAnonymous(c1.id);
      const aliceCtx = AccessContextFactory.createPlayer({
        campaignId: c1.id,
        playerId: p1.id,
        controlledCharacterIds: ['char-alice'],
      });
      const bobCtx = AccessContextFactory.createPlayer({
        campaignId: c1.id,
        playerId: p2.id,
        controlledCharacterIds: ['char-bob'],
      });
      const gmSecretsCtx = AccessContextFactory.createHost({
        campaignId: c1.id,
        hostId: 'gm',
        capabilities: [CAMPAIGN_CAPABILITIES.READ_ADMIN_VIEW, CAMPAIGN_CAPABILITIES.READ_SECRETS],
      });

      expect(anonCtx.allowedAudiences).toEqual(['public']);
      expect(canReadPrivateMemory(anonCtx, memAlice)).toBe(false);
      expect(canReadPrivateMemory(aliceCtx, memAlice)).toBe(true);
      expect(canReadPrivateMemory(bobCtx, memAlice)).toBe(false);
      // Jogador com allowedAudiences=['public','private'] NUNCA lê memória privada de NPC
      expect(canReadPrivateMemory(aliceCtx, memNpc)).toBe(false);
      expect(canReadPrivateMemory(gmSecretsCtx, memNpc)).toBe(true);

      // Host sem READ_GLOBAL_USAGE_LOGS não acessa logs globais; player nunca acessa logs
      expect(() => db.listAIUsageLogs(aliceCtx, 10)).toThrow(/FORBIDDEN_CAMPAIGN_USAGE_LOGS/);
      const globalAdmin = GlobalAdminAccessContextFactory.create({
        hostId: 'root',
        capabilities: [GLOBAL_CAPABILITIES.READ_GLOBAL_USAGE_LOGS],
      });
      expect(Array.isArray(db.listAIUsageLogs(globalAdmin, 10))).toBe(true);
    } finally {
      db.close();
    }
  });

  it('valida matriz de capacidades em AdminCampaignView, PublicCombatDTO sem HP de inimigos e teste negativo de propriedade extra', async () => {
    const db = new GameDatabase(':memory:');
    try {
      const c1 = db.createCampaign({ title: 'Mesa Matriz', theme: 'Mistério' });
      const p1 = db.joinPlayer(c1.id, 'Bruno');
      db.saveCharacter({
        id: 'char-1',
        campaignId: c1.id,
        playerId: p1.id,
        name: 'Vesk',
        archetype: 'Lâmina',
        race: 'Humano',
        appearance: 'Capa escura',
        backstory: '...',
        personality: '...',
        level: 2,
        xp: 120,
        hpCurrent: 18,
        hpMax: 20,
        peCurrent: 6,
        peMax: 8,
        armorBonus: 2,
        defense: 14,
        defenses: { fortitude: 12, reflexos: 14, vontade: 11 },
        stance: 'normal',
        deathThreshold: -5,
        attributes: { FOR: 2, DES: 3, CON: 1, INT: 0, SAB: 1, CAR: 0 },
        attributeScores: { FOR: 14, DES: 16, CON: 12, INT: 10, SAB: 12, CAR: 10 },
        proficientSkills: ['Furtividade'],
        abilities: [{ id: 'ab1', name: 'Golpe Sombrio', costPE: 2, description: '...' }],
        inventory: [{ id: 'it1', name: 'Adaga', type: 'weapon', quantity: 1, description: '...' }],
        conditions: [],
        gold: 50,
        avatarColor: '#000',
        // Propriedade extra indevida que NÃO pode vazar para PublicCampaignView
        ...({ internalNotes: 'SEGREDO_INTERNO_NAO_VAZAR' } as Record<string, unknown>),
      } as never);

      db.saveTacticalMap(c1.id, {
        title: 'Cripta',
        width: 10,
        height: 10,
        tiles: [],
        tokens: [
          {
            id: 'tok-p1',
            name: 'Vesk',
            kind: 'player',
            x: 1,
            y: 1,
            hpCurrent: 18,
            hpMax: 20,
            defense: 14,
            color: '#0f0',
            avatarInitials: 'VE',
            characterId: 'char-1',
          },
          {
            id: 'tok-e1',
            name: 'Gárgula',
            kind: 'enemy',
            x: 5,
            y: 5,
            hpCurrent: 10,
            hpMax: 30,
            defense: 13,
            color: '#f00',
            avatarInitials: 'GA',
          },
          {
            id: 'tok-hidden',
            name: 'Assassino Oculto',
            kind: 'enemy',
            x: 8,
            y: 8,
            hpCurrent: 25,
            hpMax: 25,
            defense: 15,
            color: '#333',
            avatarInitials: 'AO',
            ...({ hidden: true } as Record<string, unknown>),
          } as never,
        ],
      });

      db.saveCombat(c1.id, {
        id: 'cmb-1',
        campaignId: c1.id,
        active: true,
        round: 1,
        currentTurnIndex: 0,
        initiativeOrder: [
          { tokenId: 'tok-p1', name: 'Vesk', kind: 'player', initiative: 18, playerId: p1.id, characterId: 'char-1' },
          { tokenId: 'tok-e1', name: 'Gárgula', kind: 'enemy', initiative: 12 },
        ],
      });

      db.saveDiceRequest({
        id: 'dr-1',
        campaignId: c1.id,
        targetPlayerId: p1.id,
        targetCharacterName: 'Vesk',
        reason: 'Percepção',
        attribute: 'SAB',
        dc: 16,
        die: 'd20',
        resolved: false,
      });

      db.addEvent({
        campaignId: c1.id,
        type: 'system',
        visibility: 'party',
        content: 'Evento exclusivo da party',
      });
      db.addEvent({
        campaignId: c1.id,
        type: 'narration',
        visibility: 'public',
        content: 'Evento público da praça',
      });

      const projector = new CampaignReadModelProjector({
        getCampaignById: (id) => db.getCampaignById(id),
        listPlayers: (id) => db.listPlayers(id),
        listCharacters: (id) => db.listCharacters(id),
        getWorldMap: (id) => db.getWorldMap(id),
        getTacticalMap: (id) => db.getTacticalMap(id),
        getCombat: (id) => db.getCombat(id),
        listPendingDiceRequests: (id) => db.listPendingDiceRequests(id),
        listEvents: (id, lim) => db.listEvents(id, lim),
        getCampaignSecrets: (id) => db.getCampaignSecrets(id),
        getLastConsistencyReport: () => ({
          passed: true,
          criticalFailure: false,
          dimensions: {
            mechanics: true,
            state: true,
            continuity: true,
            intent: true,
            narrative: true,
            resourceIntegrity: true,
            npcContinuity: true,
            privacy: true,
            rollQuality: true,
          },
          violations: [],
          checkedAt: new Date().toISOString(),
        }),
      });

      // 1. PublicCampaignView: apenas 'public' (sem 'party'), sem HP numérico de inimigos, sem token oculto, sem internalNotes
      const anonView = await projector.projectView(AccessContextFactory.createAnonymous(c1.id));
      expect(anonView?.viewKind).toBe('public');
      expect(anonView?.events.map((e) => e.content)).toEqual(['Evento público da praça']);
      expect(anonView?.tacticalMap?.visibleTokens.map((t) => t.label)).toEqual(['Vesk', 'Gárgula']);
      expect(anonView?.combat?.enemyParticipants[0]).toEqual({ id: 'tok-e1', name: 'Gárgula', status: 'wounded' });
      expect((anonView?.characters[0] as unknown as Record<string, unknown>).internalNotes).toBeUndefined();

      // 2. Host apenas com READ_ADMIN_VIEW: recebe AdminCampaignView válida SEM campos privilegiados
      const minHostCtx = AccessContextFactory.createHost({
        campaignId: c1.id,
        hostId: 'host-min',
        capabilities: [CAMPAIGN_CAPABILITIES.READ_ADMIN_VIEW],
      });
      const minAdminView = await projector.projectView(minHostCtx);
      expect(minAdminView?.viewKind).toBe('admin');
      if (minAdminView?.viewKind === 'admin') {
        expect(minAdminView.secrets).toBeUndefined();
        expect(minAdminView.consistencyReport).toBeUndefined();
        expect((minAdminView.combat as unknown as Record<string, unknown>).enemyNumericStats).toBeUndefined();
        expect(minAdminView.characters[0].internalNotes).toBeUndefined();
        expect(minAdminView.characters[0].attributes).toBeUndefined();
        expect(minAdminView.characters[0].gold).toBeUndefined();
        expect((minAdminView.pendingDiceRequests[0] as unknown as Record<string, unknown>).dc).toBeUndefined();
        expect((minAdminView.pendingDiceRequests[0] as unknown as Record<string, unknown>).targetPlayerId).toBeUndefined();
      }
    } finally {
      db.close();
    }
  });
});

describe('Fase B — B-02: Auditoria AST Fail-Closed em server/src/', () => {
  it('verifica que métodos de dados de campanha usam campaignId e caches fora da allowlist estão escopados', () => {
    const serverSrcDir = path.resolve(process.cwd(), 'server', 'src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.ts')) files.push(full);
      }
    };
    walk(serverSrcDir);

    const dbFile = path.join(serverSrcDir, 'db', 'database.ts');
    const dbSource = ts.createSourceFile(dbFile, fs.readFileSync(dbFile, 'utf8'), ts.ScriptTarget.Latest, true);

    // Allowlist explícita de métodos globais de host ou infraestrutura
    const globalMethodAllowlist = new Set([
      'close',
      'initSchema',
      'getInternalAIConfig',
      'getPublicAIConfig',
      'listKeyPool',
      'listPublicKeyPool',
      'addKeyToPool',
      'removeKeyFromPool',
      'toggleKeyInPool',
      'recordKeySuccess',
      'recordKeyFailure',
      'updateAIConfig',
      'generateRoomCode',
      'mapCampaignRow',
      'listCampaigns',
      'getCampaignById',
      'getCampaignByRoomCode',
      'createCampaign',
      'logAIUsage',
      'listAIUsageLogs',
      'rebuildFtsIndexes',
      'mapMemoryRow',
    ]);

    const astAuditFindings: Array<{
      file: string;
      line: number;
      symbol: string;
      classification: 'PASS_STATICALLY_VERIFIED' | 'FAIL' | 'REQUIRES_MANUAL_REVIEW';
    }> = [];

    const visitDb = (node: ts.Node) => {
      if (ts.isMethodDeclaration(node) && node.name && ts.isIdentifier(node.name)) {
        const name = node.name.text;
        const line = dbSource.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        if (globalMethodAllowlist.has(name)) {
          astAuditFindings.push({ file: 'db/database.ts', line, symbol: name, classification: 'PASS_STATICALLY_VERIFIED' });
        } else {
          const params = node.parameters.map((p) => (ts.isIdentifier(p.name) ? p.name.text : ''));
          const bodyText = node.body?.getText(dbSource) ?? '';
          const acceptsCampaignId = params.some((p) => p === 'campaignId' || p === 'id' || p === 'character' || p === 'npc' || p === 'req' || p === 'event' || p === 'input' || p === 'entry');
          const usesCampaignInSql =
            bodyText.includes('campaign_id') ||
            bodyText.includes('lifecycleGuard') ||
            bodyText.includes('assertCampaignId');
          astAuditFindings.push({
            file: 'db/database.ts',
            line,
            symbol: name,
            classification: acceptsCampaignId && usesCampaignInSql ? 'PASS_STATICALLY_VERIFIED' : 'FAIL',
          });
        }
      }
      ts.forEachChild(node, visitDb);
    };
    visitDb(dbSource);

    const failures = astAuditFindings.filter((f) => f.classification !== 'PASS_STATICALLY_VERIFIED');
    expect(failures).toEqual([]);
    expect(astAuditFindings.length).toBeGreaterThan(20);

    // 2. Varredura AST completa em TODOS os arquivos server/src/**/*.ts:
    //    (a) Todas as chamadas .prepare(...) e (b) todos os new Map / new Set em escopo de módulo/classe
    const allowedUnscopedPreparePatterns = [
      /sqlite_master/,
      /PRAGMA /i,
      /\bFROM app_config\b/i,
      /\bINTO app_config\b/i,
      /\bFROM ai_key_pool\b/i,
      /\bINTO ai_key_pool\b/i,
      /\bUPDATE ai_key_pool\b/i,
      /\bDELETE FROM ai_key_pool\b/i,
      /\bFROM schema_migrations\b/i,
      /\bINTO schema_migrations\b/i,
      /\bFROM campaigns\b/i,
      /\bUPDATE campaigns\b/i,
      /\bDELETE FROM campaigns\b/i,
      /\bINTO campaigns\b/i,
      /\bDELETE FROM events_fts\b/i,
      /\bDELETE FROM campaign_memories_fts\b/i,
      /\bINSERT INTO events_fts\b/i,
      /\bINSERT INTO campaign_memories_fts\b/i,
      /\bFROM ai_usage_logs ORDER BY\b/i, // Protegido por assertTrustedGlobalAdminAccessContext
      /\bINTO ai_usage_logs\b/i,
      /\bSELECT COUNT\(\*\) as c FROM \$\{table\}/, // Validação de paridade por tabela na migração
      /\bSELECT COUNT\(\*\) as c FROM \$\{t\}/, // Precheck de contagem por tabela na migração
      /^sql$/, // Helper checkCount em runMigrationPrecheck (queries estáticas com campaign_id)
      /\bDELETE FROM \$\{table\} WHERE campaign_id = \?/, // Exclusão topológica com campaign_id = ?
      /\bWHERE \$\{clauses\.join\(' AND '\)\}/, // Queries parametrizadas em database.ts com campaign_id = ? obrigatório
    ];

    const allowedModuleOrClassMaps = new Set([
      'trustedAccessContexts',
      'trustedGlobalAdminContexts',
      'trustedTokens',
      'customProviders',
      'lastConsistencyReports', // limpo por clearCampaignState(campaignId)
      'telemetryByCampaign', // limpo por clearCampaignTelemetry(campaignId)
      'coordinatorActiveGenerations', // indexado por campaignId
      'cacheInvalidationListeners',
      'scenes', // indexado por campaignId, limpo por clearCampaignRuntimeState
      'playedTurns', // indexado por campaignId
      'themeVotes', // indexado por campaignId
      'explorationActed', // indexado por campaignId
      'explorationRoundNum', // indexado por campaignId
      'entries', // ActionDeduplicator indexado por (campaignId, actorType, actorId, actionId)
    ]);

    const globalAstViolations: Array<{ file: string; line: number; symbol: string; classification: string }> = [];

    for (const filePath of files) {
      const rel = path.relative(serverSrcDir, filePath).replace(/\\/g, '/');
      const sf = ts.createSourceFile(filePath, fs.readFileSync(filePath, 'utf8'), ts.ScriptTarget.Latest, true);
      const visitAll = (node: ts.Node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'prepare' &&
          node.arguments.length > 0
        ) {
          const argText = node.arguments[0].getText(sf);
          const hasCampaignFilter =
            argText.includes('campaign_id') ||
            allowedUnscopedPreparePatterns.some((pat) => pat.test(argText));
          if (!hasCampaignFilter) {
            const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
            globalAstViolations.push({
              file: rel,
              line,
              symbol: `.prepare(${argText.slice(0, 60)})`,
              classification: 'REQUIRES_MANUAL_REVIEW',
            });
          }
        }
        if (
          (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) &&
          node.initializer &&
          ts.isNewExpression(node.initializer) &&
          ts.isIdentifier(node.initializer.expression) &&
          (node.initializer.expression.text === 'Map' || node.initializer.expression.text === 'Set' || node.initializer.expression.text === 'WeakSet')
        ) {
          const isModuleOrClassLevel = ts.isPropertyDeclaration(node) || ts.isSourceFile(node.parent.parent);
          if (isModuleOrClassLevel && ts.isIdentifier(node.name)) {
            const varName = node.name.text;
            if (!allowedModuleOrClassMaps.has(varName)) {
              const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
              globalAstViolations.push({
                file: rel,
                line,
                symbol: varName,
                classification: 'REQUIRES_MANUAL_REVIEW',
              });
            }
          }
        }
        ts.forEachChild(node, visitAll);
      };
      visitAll(sf);
    }

    expect(globalAstViolations).toEqual([]);
  });
});
