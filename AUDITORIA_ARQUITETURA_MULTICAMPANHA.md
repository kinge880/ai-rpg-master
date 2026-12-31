# Auditoria Arquitetural, Contratos Consolidados e Plano de Migração Multicampanha — AI RPG Master (Revisão 2 Consolidada)

**Data da Auditoria:** 2026-12-30  
**Base Auditada:** Workspace local após conclusão do `GAUNTLET-01` (sucessor do commit [`c8d30e3`](https://github.com/kinge880/ai-rpg-master/commit/c8d30e3ed73ec5a8c17c6772b31afa52130355cb))  
**Regra de Governança:** Este documento (Revisão 2 Consolidada) consolida a **Fase A (Auditoria, Contratos Transversais e Plano A→K)** como autoridade-mãe para as Fases `B→K`, sem introduzir motores duplicados e **sem modificar código de produção** antes da aprovação do plano.

---

## 1. Auditoria Completa da Versão Atual

### 1.1. Inventário Real Verificado em Disco

- **Servidor (`server/src/` — 30 arquivos TypeScript):**
  - Core & Rotas: `index.ts`, `routes/api.ts`, `rooms/roomManager.ts`, `auth/adminAuth.ts`
  - Banco: `db/database.ts` (**16 tabelas relacionais + 2 tabelas virtuais FTS5**: `campaigns`, `campaign_secrets`, `players`, `characters`, `entities`, `world_maps`, `tactical_maps`, `combats`, `dice_requests`, `events`, `memory_summaries`, `ai_usage_logs`, `app_config`, `ai_key_pool`, `campaign_memories`, `memory_telemetry`, `events_fts`, `campaign_memories_fts`)
  - Motor & Mundo: `engine/rules.ts`, `engine/dice.ts`, `engine/combat.ts`, `engine/transactions.ts`, `world/worldManager.ts`
  - IA & Avaliação: `ai/orchestrator.ts`, `ai/intentAnalyzer.ts`, `ai/responseEvaluator.ts`, `ai/tools.ts`, `ai/prompts.ts`, `ai/premiseGenerator.ts`, `ai/memory.ts`, `ai/types.ts` + 5 provedores (`nvidia`, `gemini`, `anthropic`, `openai`, `mock`)
  - Memória & Wiki: `memory/memoryEngine.ts`, `memory/contextCompiler.ts`, `memory/telemetry.ts`, `wiki/wikiEngine.ts`
  - Mídia: `media/imageGenerator.ts`, `media/portraitPrompt.ts`, `media/voiceGenerator.ts`
- **Testes & Verificação:**
  - `npm test` (Vitest): **13 arquivos, 103/103 testes aprovados**
  - `tests/gauntlet/` (GAUNTLET-01): `deterministic` (**62/62**), `stress` (**65/65**), `live` NVIDIA NIM (**4/4**)
- **Documentação (`specs/` & `dev-wiki/`):**
  - `specs/001` a `006`, `dev-wiki/index.md`, `dev-wiki/architecture/memory-engine.md`, `dev-wiki/decisions/001` e `002`.

### 1.2. Auditoria dos 12 Pontos Obrigatórios

| # | Ponto Auditado | Estado Real | Evidência & Diagnóstico |
|---|---|---|---|
| 1 | **LadybugDB integrado ao servidor?** | **Inexistente no runtime** | Existe apenas em `specs/006-knowledge-graph-ladybugdb.md`, `dev-wiki/decisions/002` e PoC isolada em scratch. Não consta no `package.json` do servidor. |
| 2 | **Inicialização do grafo no Windows / Node 24** | **Bloqueado por DLL nativa** | PoC com `@ladybugdb/core@0.24.1` no Node `v24.19.0` (`win32 x64`) falhou em `process.dlopen` (`ERR_DLOPEN_FAILED: The specified module could not be found`), exigindo OpenSSL 3 / VC++ Redistributable no `PATH`. |
| 3 | **Ingestão real SQLite → Grafo / Outbox** | **Inexistente** | Não há `transactional_outbox` nem `operation_ledger`; `worldManager.upsertNPC` grava `campaign_memories` diretamente de forma síncrona. |
| 4 | **Travessia relacional na recuperação** | **Parcial (1-hop SQL)** | `memoryEngine.ts` executa FTS5 pré-`LIMIT` + `listCampaignMemoriesBySubjects` (1-hop em `subject`/`object`). Não há travessia multi-salto (2–5 hops) tipada. |
| 5 | **Isolamento do Knowledge Graph por campanha** | **Lógico (sem chaves compostas)** | Todas as tabelas filtram por `campaign_id`, mas usam `id` simples como PK e não há isolamento físico por arquivo no grafo. |
| 6 | **Risco de cruzamento em campanhas simultâneas** | **Baixo no SQLite / Médio em memória** | SQLite isola por `campaign_id`; porém `RoomManager.processedActionIds` e caches em RAM não têm teste de 4 campanhas simultâneas com NPCs/itens homônimos após restart/restore. |
| 7 | **Memória individual de NPCs e personagens** | **Parcial** | `NPCEntity.knows`/`wants`/`hiddenAgenda` e `campaign_memories.known_by_json` existem, mas não há `KnowledgeTransferEngine` nem separação entre método de aquisição e domínio (`mastery`). |
| 8 | **Permissões antes da exposição ao LLM** | **Existente (para eventos/memórias)** | `MemoryAudience` + filtro SQL FTS5 pré-`LIMIT` impedem eventos `private` em prompts públicos, mas ainda falta separar `GM Internal Context` de `Narration Context`. |
| 9 | **Temporalidade e proveniência** | **Parcial** | Existem `valid_from`, `valid_to`, `supersedes_id`, `source_event_ids`, `status`. Faltam bitemporalidade real (mundo vs registro), `SourceGrade` e `FactAuthorityResolver` por domínio. |
| 10 | **Persistência e recuperação do grafo / estado** | **Parcial** | SQLite WAL persiste mutações e `exportCampaignBackup` exporta JSON, mas não existe ponteiro `WORKING_HEAD` distinto de checkpoint `VERIFIED_S0` (testado por restauração + criptografado). |
| 11 | **Orçamento total real no Context Compiler** | **Parcial** | `telemetry` mede `estimatedTokens` + `toolSchemaEstimatedTokens` (`2.242`), mas o `actualInputTokens` real no NVIDIA NIM fica em `~7.2k–8.0k` contra `~4.5k–5.1k` estimados. |
| 12 | **Testes exercitam rotas e fluxos reais?** | **Existente (com lacunas de longo prazo)** | `103` Vitest + `GAUNTLET-01` cobrem Fastify, Socket.IO (4 clientes), SQLite em disco e NVIDIA NIM. Faltam testes de ciclo de vida de 10 capítulos, rebuild integral do grafo e 4 campanhas homônimas após cache/restart. |

### 1.3. Classificação de Componentes, Causas-Raiz e Decisões

| Categoria | Componentes | Decisão |
|---|---|---|
| **Preservar** | `SQLite` (SSOT), `engine/rules.ts`, `engine/transactions.ts`, `engine/combat.ts`, `memory/memoryEngine.ts` (FTS5 pré-`LIMIT`), `memory/contextCompiler.ts`, `ai/responseEvaluator.ts`, `auth/adminAuth.ts`, `tests/gauntlet/`, `dev-wiki/` | **Manter como núcleo** |
| **Modificar / Evoluir** | `db/database.ts` (chaves compostas, operation ledger, outbox, modelo canônico normalizado de entidades/claims, clock, quests), `world/worldManager.ts`, `ai/orchestrator.ts` (2 contextos + TurnIntegrityGate), `routes/api.ts` (Operations API tipada) | **Refatorar incrementalmente** |
| **Substituir / Consolidar** | `campaigns.objectives_json` livre (vira projeção de `quests`), `NPCEntity.knows[]` isolado (vira projeção de `KNOWS`), qualquer tentativa de criar `graph_nodes`/`graph_edges` editáveis independentemente de `claims` | **Consolidar em SSOT único** |

---

## 2. Diagrama Arquitetural Consolidado e Contratos de Dados

### 2.1. Arquitetura Unificada (Dois Contextos + Grafo como Projeção + SSOT Único)

```mermaid
flowchart TD
    Clients["Clientes Mobile (Socket.IO) & Host Admin (HTTP)"] --> Auth["Session Governance & Auth (PIN / Player Token)"]
    Auth --> OpsCheck{"Comando OOC / Admin?"}
    OpsCheck -- "Sim" --> OpsAPI["Operations API Tipada (Pause, Checkpoint S0, Export, Audit)"]
    OpsCheck -- "Não (Ação de Jogo)" --> OpLedger["Operation Ledger (Idempotência + Estados Duráveis)"]
    OpLedger --> Rules["Motor Determinístico (Rules, Combat, Economy, WorldClock)"]
    Rules --> SQLite[("SQLite Authoritative Engine — SSOT\nEstado · Event Ledger · Claims Canônicos · Quests · Outbox")]
    SQLite --> Outbox["Transactional Outbox + Watermark + Reconciler"]
    Outbox --> GraphRepo["CampaignGraphRepository (Projeção)\n(SQLite CTE Recursiva primeiro · LadybugDB só após benchmark)"]
    GraphRepo --> Retriever["HybridMemoryRetriever (FTS + Vetor Seletivo + Grafo)"]
    SQLite --> ReadModel["CampaignReadModelProjector (Por Audiência Autenticada)"]
    Retriever --> GMInternal["GM Internal Context (Privilegiado: Planejamento & Segredos)"]
    GMInternal --> Disclosure["InternalDisclosurePlan (Retenções & Motivos — Apenas Servidor)"]
    Disclosure --> Validator["Validador Determinístico de Divulgação"]
    ReadModel --> NarrationCtx["SanitizedNarrationContext (Claims/Entidades Autorizadas + Diretivas Estruturadas)"]
    Validator --> NarrationCtx
    NarrationCtx --> Narrator["AI Narrator (LLM)"]
    Narrator --> Gate["TurnIntegrityGate (15 Verificações Determinísticas)"]
    Gate -- "Válido" --> SQLite
    Gate -- "Inválido após 1 reescrita" --> SafeFallback["Resposta Segura Neutra"]
    SQLite --> Delivery["Entrega Persistida + Recibos por Destinatário + Deduplicação Cliente"]
```

### 2.2. Princípios Inegociáveis e Matriz Anti-Duplicação (SSOT)

1. **SQLite é a ÚNICA fonte canônica de entidades, `Claim`s, eventos e transferências de conhecimento.** O Knowledge Graph (`CampaignGraphRepository`) é uma **projeção otimizada para consultas e travessias**, nunca uma segunda fonte de verdade editável de forma independente.
2. **A arquitetura de grafo é obrigatória; LadybugDB como implementação não é.** Antes de integrar `@ladybugdb/core`, ele precisa vencer um benchmark comparativo real contra `SQLite CTE recursiva + FTS5` (profundidade 1–5, RAM, concorrência, rebuild, persistência e restauração no ambiente-alvo).
3. **`projectionWatermark` obrigatório:** identifica até qual `eventSequence` confirmado o grafo foi atualizado; memórias recém-confirmadas no turno atual são lidas diretamente do SQLite mesmo se a outbox estiver atrasada.
4. **Separação de contextos (`GM Internal Context` vs `Narration Context` mínimo):** o planejador consulta o contexto privilegiado do Mestre para decidir consequências e divulgações permitidas; o narrador recebe apenas `SanitizedNarrationContext` com DTOs narrativos mínimos (`NarrationClaimDTO`), sem `accessContext` interno, IDs de controle, destinatários, metadados de visibilidade nem `ClaimRecord` cru.
5. **Autoridade transversal das operações (Regra para todas as fases):** o LLM nunca declara uma operação executada nem inventa resultado mecânico. O fluxo obrigatório é: `Intenção interpretada (LLM) → Operação solicitada → Autorização pelo servidor (ator, campanha, estado, capacidades) → Validação determinística das regras → Commit transacional → Resultado confirmado → Narração do resultado`.
6. **W0–W5 como taxonomia conceitual ortogonal:** nenhuma memória fica presa a um único enum `W0..W5`; ela combina dimensões independentes (`Canonicality`, `EpistemicStatus`, `Conhecedores`, `AccessVisibility`, `TemporalState`, `SourceGrade`).

| Domínio | Fonte Única de Verdade (SSOT) | O que deixa de ser fonte independente |
|---|---|---|
| **Estado Mecânico & Operações** | `SQLite` (`characters`, `combats`, `events`, `operation_ledger`) | Nenhum grafo/resumo altera PV, PE, XP, ouro ou inventário. |
| **Entidades, Claims & Relações** | Tabelas canônicas normalizadas no `SQLite` | `CampaignGraphRepository` (SQLite CTE ou LadybugDB) apenas projeta e indexa com `projectionWatermark`. |
| **Missões (`QuestEngine`)** | Tabelas `quests` + `quest_objectives` | `campaigns.objectives_json` vira projeção somente-leitura derivada. |
| **Memória Individual (PC/NPC)** | `claims` + `knowledge_transfers` + `entity_knowledge` | `NPCEntity.knows[]` vira projeção resumida derivada. |
| **Relógio Mundial** | `world_clocks` (`campaign_id` PK) | `created_at` é apenas UTC de parede; OOC e restarts avançam `0` min. |
| **Regras** | `campaign_rule_profiles` | Versão do `RuleSystemAdapter` travada por campanha. |

### 2.3. Contratos de Dados Oficiais Revisados (TypeScript)

```typescript
// --- 1. Dimensões Ortogonais (W0–W5 como taxonomia conceitual, nunca enum único) ---
export type Canonicality = 'canonical' | 'disputed' | 'non_canonical';
export type EpistemicStatus = 'fact' | 'reported' | 'rumor' | 'hypothesis' | 'belief';
export type AccessVisibility = 'public' | 'party' | 'private' | 'gm_only';
export type TemporalState = 'current' | 'superseded' | 'expired'; // Derivado de validFrom/validTo/supersedesClaimId (nunca coluna mutável duplicada)
export type SourceGrade = 'VERBATIM_AVAILABLE' | 'SOURCE_BACKED_SUMMARY' | 'RECONSTRUCTED' | 'UNKNOWN';

// --- 1.1. Identidade, Audiência e Capacidades Separadas (Nominal Opaco, Construído EXCLUSIVAMENTE pelo Servidor) ---
// Regra: nenhuma consulta de memória, grafo, evento ou entidade aceita identidade, audiência ou booleano hasGmCapability do chamador.
export type AuthenticatedPrincipal =
  | { type: 'anonymous'; campaignId: string }
  | { type: 'player'; playerId: string; campaignId: string; controlledCharacterIds: readonly string[] }
  | { type: 'host'; hostId: string; campaignId: string; capabilities: readonly string[] }
  | { type: 'system'; serviceId: string; campaignId: string; capabilities: readonly string[] };

declare const AccessContextBrand: unique symbol;

export type AuthenticatedAccessContext = Readonly<{
  readonly [AccessContextBrand]: true;
  readonly principal: AuthenticatedPrincipal;
  readonly campaignId: string;
  readonly allowedAudiences: readonly AccessVisibility[];
  readonly partyId?: string;
}>;

// --- 2. Separação entre Canal de Aquisição e Grau de Compreensão ---
export type AcquisitionMethod = 'observed' | 'heard' | 'read' | 'told' | 'witnessed' | 'inferred';
export type KnowledgeMastery = 'unknown' | 'recognized' | 'understood' | 'mastered';

// --- 3. Claim Canônica (União Discriminada + Bitemporalidade Completa + Fontes Tipadas) ---
export type ClaimObject =
  | { kind: 'entity'; entityId: string }
  | { kind: 'literal'; value: string | number | boolean; dataType: string; unit?: string };

export interface ClaimTemporalValidity {
  // Intervalos semiabertos [início, fim); comparação isolada por timelineId.
  // Correções retroativas preservam integralmente o histórico de registro (recordedFromUtc..recordedToUtc).
  validFromWorldMin: number;
  validToWorldMin?: number;
  recordedFromUtc: string;
  recordedToUtc?: string;
  timelineId?: string;
}

export type AuthorizedTransactionalTable =
  | 'characters'
  | 'combats'
  | 'events'
  | 'entities'
  | 'quests'
  | 'world_clocks';

export type ClaimSourceRef =
  | { kind: 'event'; campaignId: string; eventId: string }
  | { kind: 'canonical_doc'; docId: string; docVersion: string } // Docs globais explicitamente autorizados
  | { kind: 'transactional_record'; campaignId: string; table: AuthorizedTransactionalTable; recordId: string };

export interface ClaimSourceRecord {
  id: string;
  claimId: string;
  campaignId: string;
  sourceRef: ClaimSourceRef;
  sourceGrade: SourceGrade;
  assertedByEntityId?: string;
  // Regra: 'llm_inference' isoladamente NUNCA promove hipótese a fato canônico.
  validationMethod: 'transactional_rule' | 'official_event' | 'owner_canon' | 'npc_statement' | 'llm_inference';
  reliability: 'verified' | 'corroborated' | 'unverified' | 'contradicted';
}

export interface ClaimRecord {
  id: string;
  campaignId: string;
  subjectEntityId: string;
  predicate: string;
  object: ClaimObject;
  canonicality: Canonicality;
  epistemicStatus: EpistemicStatus;
  visibility: AccessVisibility;
  // Obrigatório sempre que visibility === 'private'; proibido 'private' genérico sem destinatário.
  authorizedRecipient?: { principalId: string; principalType: 'player' | 'character' | 'npc' };
  validity: ClaimTemporalValidity;
  supersedesClaimId?: string;
  // Derivado via projector/query a partir de validity e cadeia de supersessão (somente leitura).
  readonly derivedTemporalState?: TemporalState;
}

// --- 4. InternalDisclosurePlan vs SanitizedNarrationContext (Anti-Vazamento Indireto) ---
export interface StructuredNarrativeDirective {
  kind: 'reveal_claim' | 'describe_entity' | 'request_roll' | 'describe_consequence' | 'maintain_tension';
  targetEntityId?: string;
  allowedClaimId?: string;
  attribute?: string;
  dc?: number;
}

export interface InternalDisclosurePlan {
  campaignId: string;
  accessContext: AuthenticatedAccessContext;
  authorizedClaimIds: string[];
  authorizedEntityIds: string[];
  structuredDirectives: StructuredNarrativeDirective[];
  withheldClaimIds: string[]; // Fica APENAS no servidor; nunca chega ao Narrador
  withholdReasons: Record<string, string>; // Fica APENAS no servidor para auditoria
}

export interface NarrationClaimDTO {
  subjectName: string;
  predicate: string;
  objectDescription: string;
  temporalDescription?: string;
  narrativeRelevance: string;
}

export interface SanitizedNarrationContext {
  campaignId: string;
  audience: 'public' | 'party' | 'player';
  resolvedClaims: NarrationClaimDTO[]; // DTO narrativo mínimo; zero metadados internos de visibilidade/destinatário/autorização
  resolvedEntitySummaries: Array<{ name: string; kind: string; publicSummary: string }>;
  structuredDirectives: StructuredNarrativeDirective[];
}

// --- 5. Transferência de Conhecimento (Aquisição + Domínio + Eventos Concretos) ---
export interface KnowledgeTransferRecord {
  id: string;
  campaignId: string;
  sourceEntityId: string;
  recipientEntityId: string;
  claimId: string;
  channel: 'spoken' | 'letter' | 'observation' | 'rumor' | 'whisper';
  acquisitionMethod: AcquisitionMethod;
  masteryHistory: Array<{ mastery: KnowledgeMastery; atWorldMin: number; sourceEventId: string }>;
  dispatchedAtWorldMin: number;
  dispatchedEventId: string;
  deliveredAtWorldMin?: number;
  deliveredEventId?: string;
  readAtWorldMin?: number;
  readEventId?: string;
  acquiredEventId?: string;
}

// --- 6. Autoridade Factual por Domínio ---
export type AuthorityDomain =
  | 'mechanical_state'
  | 'historical_event'
  | 'narrative_canon'
  | 'individual_knowledge'
  | 'rumor';

export interface AuthorityPolicyDecision {
  claimId: string;
  domain: AuthorityDomain;
  authoritativeSource: 'transactional_engine' | 'official_event_log' | 'campaign_owner_canon' | 'acquisition_event' | 'unverified_source';
  canOverrideTarget: boolean;
  contradictsClaimIds: string[];
  supersededByClaimId?: string;
}

export interface FactAuthorityResolver {
  resolveConflicts(campaignId: string, domain: AuthorityDomain, claims: ClaimRecord[]): AuthorityPolicyDecision[];
}

// --- 7. Repositório de Grafo (Modos Explícitos + Semântica de Watermark) ---
export interface GraphTraversalBudget {
  maxDepth: number;        // 1..5
  maxVisitedNodes: number; // Limite anti-explosão (ex: facção com 300 NPCs)
  maxReturnedClaims: number;
  maxPaths: number;
  timeoutMs: number;
}

export type GraphBackendMode = 'sqlite-live-cte' | 'materialized-projection' | 'ladybugdb';
// 'materialized-projection' = projeção relacional derivada no próprio SQLite (antes de eventual benchmark do 'ladybugdb').

export interface GraphWatermarkStatus {
  backendMode: GraphBackendMode;
  watermarkKind: 'live_snapshot_sequence' | 'projected_outbox_sequence';
  sequence: number; // live_snapshot_sequence (SSOT lido agora) ou última sequência contígua projetada pela Outbox
  status: 'READY' | 'DEGRADED' | 'RECONCILIATION_REQUIRED';
  deadLetterCount: number;
  updatedAtUtc: string;
}

export interface CampaignGraphRepository {
  readonly backendName: GraphBackendMode;
  getProjectionWatermark(campaignId: string): Promise<GraphWatermarkStatus>;
  projectConfirmedEvents(campaignId: string, fromSequence: number): Promise<{ projectedSequence: number }>;
  traverseRelations(campaignId: string, params: {
    seedTerms: string[];
    budget: GraphTraversalBudget;
    accessContext: AuthenticatedAccessContext; // Construído exclusivamente pelo servidor
    includeSuperseded?: boolean;
    turnLocalCommittedClaimIds?: string[]; // Apenas IDs confirmados no SQLite; nunca conteúdo livre do LLM
  }): Promise<{ claims: ClaimRecord[]; paths: string[][]; watermark: GraphWatermarkStatus }>;
  rebuildFromSqlite(campaignId: string): Promise<{
    processedEvents: number;
    processedEventIdsHash: string;
    projectedClaimCount: number;
    duplicateRelationCount: number; // Deve ser 0
    projectionWatermark: number;
  }>;
  reconcileWithCanonical(campaignId: string): Promise<{
    equivalent: boolean;
    crossCampaignLeakCount: number; // Deve ser 0
    missingClaims: number;
    extraClaims: number;
  }>;
}

// --- 8. OperationLedger (Todos os Atores + Commit Atômico) vs DeliveryLedger ---
export type OperationStatus = 'RECEIVED' | 'VALIDATED' | 'COMMITTED' | 'REJECTED' | 'FAILED' | 'CANCELLED';
export type DeliveryStatus = 'PENDING' | 'SENT' | 'ACKNOWLEDGED' | 'RETRY_PENDING' | 'EXPIRED';
export type OperationActorType = 'player' | 'gm' | 'system' | 'ai_agent';

export interface OperationIdentity {
  campaignId: string;
  actorType: OperationActorType;
  actorId: string; // Autenticado pelo servidor
  actionId: string; // UNIQUE (campaign_id, actor_type, actor_id, action_id)
}

export interface OperationLedgerRecord {
  operationId: string;
  identity: OperationIdentity;
  operationType: string;
  payloadSchemaVersion: number;
  payloadHash: string; // Calculado sobre payload normalizado com versão explícita de esquema
  status: OperationStatus; // Regra: COMMITTED NUNCA regride para FAILED por falha de entrega Socket.IO
  committedEventId?: string;
  persistedResultJson?: string; // Resultado mecânico persistido para recuperação pós-crash sem reexecutar a operação
  committedAtUtc?: string;
}

export interface DeliveryLedgerRecord {
  id: string;
  campaignId: string;
  eventId: string;
  recipientPlayerId: string;
  status: DeliveryStatus;
  attempts: number;
  ackedAtUtc?: string;
}

// --- 9. Relógio Mundial (Idempotência por Evento), Regras Estruturadas e Checkpoints Verificáveis ---
export interface WorldClockState {
  campaignId: string;
  worldMinutes: number;
  calendarLabel: string;
  updatedAtUtc: string;
  // Idempotência via tabela world_clock_advances UNIQUE(campaign_id, event_id), não ponteiro único
}

export interface StructuredHouseRule {
  id: string;
  ruleType: 'dc_modifier' | 'damage_multiplier' | 'rest_recovery' | 'resource_cap' | 'death_save_policy';
  parametersJson: Record<string, string | number | boolean>; // Executável pelo RuleSystemAdapter
  description: string; // Apenas documentação humana
  approvedBy: string;
  version: string;
}

export interface CampaignRuleProfile {
  campaignId: string;
  systemId: string;
  adapterVersion: string;
  profileHash: string; // Referência imutável
  houseRules: StructuredHouseRule[];
  lockedAtUtc: string;
}

export interface WorkingHeadPointer {
  campaignId: string;
  latestEventId: string;
  eventSequence: number;
  projectionWatermark: number;
  updatedAtUtc: string;
}

export interface VerifiedSnapshotS0 {
  snapshotId: string;
  campaignId: string;
  verifiedEventSequence: number;
  projectionWatermark: number;
  restoreVerified: boolean;
  restoreReportSha256: string;
  graphReconciled: boolean;
  graphReconciliationHash: string;
  encryptedAtRest: boolean; // Obrigatório quando contém segredos/privados
  encryptionKeyVersion?: string;
  manifestSha256: string;
  verifiedAtUtc: string;
}
```

---

## 3. Plano de Migração Faseado (Ordem A → K) & Governança por Contratos

### 3.1. Regra de Bloqueio por Fase, Execução Sequencial e Não-Regressão de Garantias

**Nenhuma fase pode iniciar enquanto os critérios de aceitação e as migrações da fase anterior não estiverem aprovados.** Embora o diagrama DAG abaixo ilustre apenas **dependências técnicas** entre os módulos (não autorização para paralelismo), **nesta primeira migração todas as fases (`B` → `C` → `D` → `E` → `F` → `G` → `H` → `I` → `J` → `K`) serão executadas estritamente em sequência, uma de cada vez**.

**Cláusula Normativa de Não-Regressão:**
- A arquitetura evolui **por adição de capacidades, nunca por substituição ou enfraquecimento de garantias**. Nenhuma fase posterior pode relaxar uma garantia estabelecida em fase anterior (ex.: a Fase E não pode introduzir consulta de grafo que ignore o isolamento da Fase B; a Fase I não pode enviar ao narrador tipos canônicos proibidos; a Fase C não pode permitir que falha de entrega reverta operação `COMMITTED`).
- Os contratos da Fase B (`specs/014-multicampaign-isolation.md`) constituem uma implementação incremental de isolamento estrutural, sem antecipar `OperationLedger`, `Outbox`, `ClaimRecord` ou `CampaignGraphRepository` das fases `C–I`.

Cada fase (`B` até `K`) deve entregar obrigatoriamente:
1. Especificação formal (`specs/007`..`014`)
2. Migração de banco SQLite
3. Interfaces TypeScript
4. Implementação
5. Testes unitários
6. Testes de integração
7. Testes de regressão
8. Auditoria de compatibilidade
9. Evidências de aceitação
10. Atualização da documentação (`dev-wiki/` e `AUDITORIA.md`)

> Decisões arquiteturais encerradas e congeladas: ver [ADR 003](dev-wiki/decisions/003-frozen-multicampaign-architecture-decisions.md).

```mermaid
flowchart LR
    A["A: Auditoria & Contratos"] --> B["B: Isolamento Multicampanha"]
    B --> C["C: OperationLedger + DeliveryLedger + Outbox"]
    C --> D["D: Entidades & Claims Canônicos"]
    D --> E["E: Graph Repo & Projeção (Watermark)"]
    E --> F["F: W0-W5, Proveniência & Transferências"]
    F --> G["G: WorldClock, Quests & Commitments"]
    B --> H["H: Governança & Regras Versionadas"]
    F --> I["I: GraphRAG (DisclosurePlan) + Integrity Gate"]
    G --> I
    H --> I
    C --> J["J: Working Head, S0 & Portabilidade"]
    E --> J
    I --> K["K: GAUNTLET Multicampanha"]
    J --> K
```

| Ordem | Fase | Escopo & Dependências | Specs / Docs | Testes de Aceitação Obrigatórios |
|---|---|---|---|---|
| **A** | **Auditoria e Contratos** | Documento atual com os 7 ajustes P0 + 3 refinamentos + ADR 003 | `AUDITORIA_ARQUITETURA_MULTICAMPANHA.md`, `ADR 003` | Aprovação formal antes da Fase B |
| **B** | **Isolamento Multicampanha** | PKs/FKs compostas `(campaign_id, id)` no SQLite; `AuthenticatedAccessContext`; `CampaignReadModelProjector`; eliminação de caches globais sem escopo | `specs/014-multicampaign-isolation.md` | 4 campanhas simultâneas com NPCs (`Borin`), itens homônimos e IDs locais colidentes: busca cruzada, ID de outra mesa, Socket.IO e export = **0 vazamentos** |
| **C** | **OperationLedger + DeliveryLedger + Outbox** | `operation_ledger` (`UNIQUE(campaign_id, actor_type, actor_id, action_id)`, `payloadSchemaVersion`, `persistedResultJson` recuperável pós-crash, rejeita `payloadHash` divergente; `COMMITTED` nunca regride para `FAILED`), `delivery_ledger` por destinatário, commit atômico SQLite (estado + evento + ledger + outbox na mesma transação) | `specs/012-transaction-and-recovery.md` | Crash simulado após `COMMITTED` e antes da entrega Socket.IO: reconexão entrega `persistedResultJson` confirmado sem reexecutar transação |
| **D** | **Modelo Canônico de Entidades e Claims** | Tabelas normalizadas no SQLite para `entities`, `claims` (`ClaimObject` união discriminada + `ClaimTemporalValidity` bitemporal `[início, fim)` + `derivedTemporalState` sem coluna duplicada) e `claim_sources` (`ClaimSourceRef` fechado; `llm_inference` nunca promove fato sozinho). **Transição Fase B→D:** `campaign_memories` é mantida com destinatário explícito na Fase B, migrada/projetada para `claims`+`claim_sources` na Fase D e descontinuada como escrita primária após paridade 100% | `specs/007-campaign-knowledge-and-authority.md` | Nenhuma segunda fonte paralela; histórico bitemporal preservado sem sobrescrever transcrições originais; sobreposições contraditórias resolvidas por `FactAuthorityResolver` |
| **E** | **Graph Repository e Projeção** | `CampaignGraphRepository` (`sqlite-live-cte` vs `materialized-projection` relacional no próprio SQLite, com `WatermarkKind` explícito), `GraphTraversalBudget`, `projectionWatermark` contíguo e `OutboxReconciler`; benchmark comparativo `SQLite` vs `LadybugDB` (1–5 hops, RAM, concorrência, rebuild) | `specs/006` (atualizar) | **Reconstrução e Reconciliação Integral:** apagar projeção do grafo, reconstruir 100% do SQLite + Event Log e comprovar `reconcileWithCanonical` (contagem/identidade de eventos, claims resultantes, 0 duplicações, 0 vazamentos, equivalência funcional); LadybugDB só entra se vencer benchmark e carregar estável no Windows |
| **F** | **W0–W5, Proveniência e Transferências** | `AcquisitionMethod` vs `KnowledgeMastery` (com `masteryHistory[]`), `KnowledgeTransferEngine` (eventos concretos `dispatchedEventId`/`deliveredEventId`/`readEventId`/`acquiredEventId`), `FactAuthorityResolver` por `AuthorityDomain` | `specs/007` (completar) | Carta enviada ≠ entregue ≠ lida ≠ compreendida; relato de NPC não sobrescreve evento oficial; correção de cânone não altera ouro/PV |
| **G** | **WorldClock, Quests e Commitments** | `WorldClockService` idempotente por `(campaign_id, event_id)` em `world_clock_advances`, `Planned/Predicted/ConfirmedEvent`, `QuestEngine` (substituindo `objectives_json`), `CommitmentEngine`, `DecisionLedger` | `specs/008`, `specs/009` | OOC/restart avança `0` min; missão não conclui sem pré-requisitos; promessa vencida exige validação antes de marcar quebra |
| **H** | **Governança e Regras Versionadas** | `CampaignRuleProfile` com `profileHash` e `houseRules` estruturadas executáveis, `Rulebook Importer` (`Draft -> Tests -> Approved`), `Delegation` (níveis 1–3 sem gasto de recursos), `SessionSafetyController`, `Operations API` | `specs/010`, `specs/011` | Campanha antiga preserva adaptador travado; delegação não consome itens/PE; comandos OOC não avançam relógio |
| **I** | **GraphRAG (`DisclosurePlan`) e TurnIntegrityGate** | `GM Internal Context -> InternalDisclosurePlan -> Validador Determinístico -> SanitizedNarrationContext` (com `NarrationClaimDTO` mínimo, zero tipos canônicos internos), `HybridMemoryRetriever` com `turnLocalCommittedClaimIds`, calibração de tokens reais, `TurnIntegrityGate`, `AgentCapabilityRegistry` | `specs/005` (atualizar) | **Benchmark rotulado fechado** com métricas independentes (fatos > 500 eventos, 3–5 hops, contradições temporais, memória individual, isolamento): `Recall@5 >= 95%`, `Precision@5` alto e **taxa de vazamento = 0%** |
| **J** | **Working Head, VERIFIED_S0 e Portabilidade** | `WorkingHeadPointer` distinto de `VerifiedSnapshotS0` (vinculado a `restoreReportSha256`, `graphReconciliationHash`, `encryptionKeyVersion`), export incremental/completo e traduções derivadas | `specs/013-campaign-portability.md` | **Lifecycle 10 Capítulos:** jogar 10 capítulos, gerar `VERIFIED_S0` criptografado, encerrar servidor, restaurar em ambiente isolado e validar 100% paridade |
| **K** | **GAUNTLET Multicampanha (Aprovação Final)** | Ampliação do `tests/gauntlet/` incluindo: (1) **Isolamento após cache, reinício e restauração** entre campanhas homônimas; (2) **Reconstrução integral do grafo** sem depender de nenhum dado exclusivo do próprio grafo | `AUDITORIA.md`, `dev-wiki/` | **0** vazamentos pós-cache/restart/restore, **0** mutações não autorizadas, **100%** equivalência no rebuild do grafo sem dados exclusivos do grafo, aprovação em `deterministic`, `stress` e `live` |
