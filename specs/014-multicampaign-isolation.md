# Spec 014 — Fase B: Isolamento Multicampanha (Revisão 9 — Congelada para Execução)

**Status:** Revisão 9 (Congelada para Execução)  
**Fase do Plano:** Fase B (`AUDITORIA_ARQUITETURA_MULTICAMPANHA.md` §3)  
**Dependência Anterior:** Fase A aprovada (`AUDITORIA_ARQUITETURA_MULTICAMPANHA.md` Revisão 2 + `ADR 003`) + Auditoria Read-Only do DDL concluída ([AUDITORIA_DDL_FASE_B.md](../AUDITORIA_DDL_FASE_B.md))  
**Regra de Bloqueio:** Ordem obrigatória de execução: (1) backup WAL-safe + migração em cópia de staging do banco legado; (2) repositórios + `writer.lock` unificado + identidade nominal + fencing persistido (banco, caches e recuperação pós-crash); (3) `CampaignReadModelProjector` + caches + Socket.IO; (4) execução integral de `B-01`..`B-08` sem relaxar `GAUNTLET-01`; (5) auditoria independente das evidências antes da Fase C.

---

## 1. Contexto, Objetivo e Escopo Fechado

### 1.1. Princípio Central
Isolamento multicampanha **não** é garantido apenas por chaves primárias compostas no SQLite. Ele exige que **banco de dados, identidade autenticada, projeções por audiência, caches em RAM, operações assíncronas (fencing), exportações e comunicação Socket.IO/HTTP** operem como uma **única fronteira de segurança**.

### 1.2. Escopo da Fase B (O que ENTRA)
1. **Isolamento estrutural no SQLite:** PKs e FKs compostas `(campaign_id, id)` com `ON DELETE RESTRICT` nas referências opcionais e desvinculação transacional explícita.
2. **Protocolo de migração WAL-safe + Lockfile interprocesso exclusivo:** exclusão mútua via lockfile atômico (sem prometer semântica de lock de kernel), backup via SQLite Backup API / `VACUUM INTO` validado (`PRAGMA integrity_check`), precheck integral, `PRAGMA foreign_key_check` pré-`COMMIT`, protocolo Windows-safe de troca de staging e política de recuperação controlada pós-commit.
3. **Identidade, Audiência e Capacidades separadas:** `AuthenticatedPrincipal` + `AuthenticatedAccessContext` construídos exclusivamente no servidor (`AccessContextFactory`), com política explícita de `allowedAudiences` e `partyId` validado no servidor.
4. **Fronteira de segurança `CampaignReadModelProjector`:** DTOs estritos campo a campo (`PublicEventDTO`, `PlayerEventDTO`, `AdminEventDTO`, `PublicCharacterDTO`, `OwnCharacterDTO`, `AdminCharacterDTO`, `PublicDiceRequestDTO`, `PlayerDiceRequestDTO`, `PublicCombatDTO`, `PublicTacticalMapDTO`) — zero exposição de objetos crus do banco e `PublicCampaignView` estritamente `public`.
5. **Fencing atômico e persistido (`CampaignLifecycleGuard`):** `campaign_generation` e `lifecycle_state` persistidos na tabela `campaigns` e validados **dentro da mesma transação SQLite** que executa mutações assíncronas.
6. **Destinatário explícito em memórias privadas (`campaign_memories`):** colunas `recipient_principal_type` e `recipient_principal_id` com `CHECK` para `visibility = 'private'` (sem antecipar `ClaimRecord` da Fase D).
7. **Auditoria AST aprofundada + Allowlist explícita de caches globais:** verificação rastreável de uso efetivo de `campaignId` (detectando parâmetros ignorados e resoluções indiretas) e deduplicação transitória por `(campaignId, actorType, actorId, actionId)` com rejeição de `payloadHash` divergente.
8. **Contrato FTS5 derivado:** triggers transacionais + `JOIN` canônico obrigatório + remoção por `campaign_id` + `rebuildFtsIndexes`.

### 1.3. Fora do Escopo da Fase B (Não Antecipar Motores)
- `operation_ledger`, `delivery_ledger` e `transactional_outbox` → **Fase C** (`specs/012`)
- `ClaimRecord`, `claim_sources` e bitemporalidade canônica → **Fase D** (`specs/007`)
- `CampaignGraphRepository` e projeção de grafo → **Fase E** (`specs/006`)
- `KnowledgeTransferEngine` e `FactAuthorityResolver` → **Fase F**
- `WorldClockService` e `QuestEngine` → **Fase G**
- `GM Internal Context -> InternalDisclosurePlan -> SanitizedNarrationContext` → **Fase I**

---

## 2. Auditoria do Esquema, FTS5, Memórias Privadas e Aplicação

### 2.1. Classificação das 16 Tabelas + 2 Virtuais FTS5 (`server/src/db/database.ts`)

| Grupo | Tabelas | Ação na Fase B |
|---|---|---|
| **Raiz** | `campaigns` | Manter `id TEXT PRIMARY KEY`; preservar `public_briefing` e `content_limits` do legado; adicionar `campaign_generation INTEGER NOT NULL DEFAULT 1` e `lifecycle_state TEXT NOT NULL DEFAULT 'active'` (`CHECK (lifecycle_state IN ('active','resetting','deleting'))` — Modelo A: exclusão física em transação única) |
| **Globais de Host (Allowlist)** | `app_config`, `ai_key_pool` | Manter globais (allowlist explícita) |
| **1-por-campanha** | `campaign_secrets`, `world_maps`, `tactical_maps`, `combats` | Preservar `campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE` |
| **N-por-campanha (PK/FK composta)** | `players`, `characters`, `entities`, `dice_requests`, `events`, `memory_summaries`, `campaign_memories`, `memory_telemetry` | Migrar para `PRIMARY KEY (campaign_id, id)` + FKs compostas (`ON DELETE CASCADE` para donos obrigatórios; `ON DELETE RESTRICT` para referências opcionais). Preservar `players.ready`; criar `campaign_memories` (com `recipient_principal_type` e `recipient_principal_id`) e `memory_telemetry` se ausentes no banco legado (ver [AUDITORIA_DDL_FASE_B.md](../AUDITORIA_DDL_FASE_B.md)) |
| **Logs de Uso IA** | `ai_usage_logs` | `campaign_id TEXT NULL REFERENCES campaigns(id) ON DELETE CASCADE`; converter **apenas** marcador legado `'global'` para `NULL`; `campaign_id` inexistente gera diagnóstico no precheck (nunca vira `NULL` silenciosamente) |
| **FTS5 Virtuais (Derivadas)** | `events_fts`, `campaign_memories_fts` | Índices derivados sincronizados transacionalmente (ver §2.2) |

### 2.2. Contrato FTS5 como Índice Derivado (DDL, Identidade Técnica e Reconstrução)
1. **SSOT relacional:** `events` e `campaign_memories` são a fonte canônica; `events_fts` e `campaign_memories_fts` são índices derivados (tabelas virtuais FTS5 standalone com `rowid` técnico gerado automaticamente pelo SQLite/FTS5, único entre os documentos atualmente indexados, sem estabilidade garantida entre reconstruções e nunca utilizado como identidade de domínio).
2. **DDL obrigatório dos índices FTS5:**
   ```sql
   CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
     content,
     actor_name,
     campaign_id UNINDEXED,
     event_id UNINDEXED
   );

   CREATE VIRTUAL TABLE IF NOT EXISTS campaign_memories_fts USING fts5(
     content,
     subject,
     aliases,
     campaign_id UNINDEXED,
     memory_id UNINDEXED
   );
   ```
3. **Mapeamento determinístico e triggers transacionais:** `AFTER INSERT`, `AFTER UPDATE` e `AFTER DELETE` nas tabelas canônicas mantêm o índice sincronizado na mesma transação usando exclusivamente o par composto:
   - `INSERT`: insere `(content, ..., campaign_id, id)` gerando novo `rowid` técnico;
   - `UPDATE` / `DELETE`: executa `DELETE FROM <fts> WHERE campaign_id = OLD.campaign_id AND <id_col> = OLD.id` (e reinsere `NEW.*` no `UPDATE`), garantindo que `event_id = 'evt-1'` ou `memory_id = 'mem-1'` em campanhas distintas nunca colidam.
4. **Filtros pré-`LIMIT` + `JOIN` canônico obrigatório:** toda busca FTS5 deve aplicar os filtros de `campaign_id`, visibilidade e destinatário (via `canReadPrivateMemory`) **no SQL antes do `LIMIT`** (em conjunto com `JOIN` na tabela canônica por `(campaign_id, event_id)` / `(campaign_id, memory_id)`), impedindo que registros inacessíveis interfiram nos resultados retornados.
5. **Reconstrução integral vs seletiva (dentro de transação):**
   - `rebuildFtsIndexes()` *(sem argumento)*: reconstrução integral (`DELETE FROM <fts>` + reinserção de todas as campanhas a partir das tabelas relacionais).
   - `rebuildFtsIndexes(campaignId)` *(seletiva)*: **nunca** usa o comando especial `'rebuild'` do FTS5 (que reconstrói o índice inteiro). Executa `DELETE FROM <fts> WHERE campaign_id = ?` seguido de `INSERT` das linhas daquela campanha a partir da tabela relacional **na mesma transação SQLite**.
6. **Limpeza:** excluir campanha remove explicitamente suas linhas FTS por `campaign_id`.

### 2.3. Destinatário Explícito em `campaign_memories` e Política de Legados (Sem Antecipar Fase D)
Para impedir memórias `private` sem dono ou vazamentos entre jogadores no modelo atual:
- Adicionar colunas em `campaign_memories`:
  - `recipient_principal_type TEXT NULL CHECK (recipient_principal_type IS NULL OR recipient_principal_type IN ('player', 'character', 'npc'))`
  - `recipient_principal_id TEXT NULL`
- **Restrição normativa:** `CHECK (visibility != 'private' OR (recipient_principal_type IS NOT NULL AND recipient_principal_id IS NOT NULL AND length(trim(recipient_principal_id)) > 0))`.
- **Escrita:** rejeita qualquer inserção/atualização com `visibility = 'private'` sem `recipientPrincipalType` e `recipientPrincipalId`.
- **Política de leitura (`canReadPrivateMemory(ctx, memory)`):** toda consulta SQL, filtro de memória e FTS deve passar por uma função/regra central de autorização combinando: (1) `campaign_id` correspondente; (2) audiência permitida; (3) principal autenticado; (4) destinatário correspondente quando `visibility = 'private'`; (5) vínculo com `controlledCharacterIds` quando aplicável; e (6) capacidade privilegiada `campaign:read_secrets` para `host`/`system`. É **proibido** tratar `visibility IN allowedAudiences` como verificação suficiente.
  - `player` / `character`: acessível apenas ao jogador cujo `playerId` ou `controlledCharacterIds` corresponda ao destinatário, além de `host`/`system` com `campaign:read_secrets`.
  - `npc`: memórias privadas com `recipient_principal_type = 'npc'` são acessíveis **exclusivamente** a `host`/`system` com `campaign:read_secrets` — **nunca** a jogadores pelo simples fato de possuírem `'private'` em `allowedAudiences`.
- **Política executável para dados legados (Bloqueio na Migração):** se o precheck encontrar qualquer registro `campaign_memories` com `visibility = 'private'` sem destinatário válido, **a migração aborta (`MigrationPrecheckError`)** listando `(campaignId, memoryId, motivo)`. Os dados permanecem intactos no backup original e exigem classificação explícita antes de prosseguir — **nunca** são convertidos silenciosamente em `public` nem movidos para quarentena na Fase B.

### 2.4. Política de `ai_usage_logs` e Contexto Administrativo Global
- Jogadores e sessões `anonymous` **nunca** acessam `ai_usage_logs`.
- Host de campanha consulta apenas logs da `campaignId` autorizada no `AuthenticatedAccessContext` (exige capacidade `campaign:read_usage_logs`).
- Logs globais (`campaign_id IS NULL`) exigem um contexto administrativo global dedicado (`GlobalAdminAccessContext`, distinto de `host` escopado por campanha) com capacidade `system:read_global_usage_logs` validada no servidor — possuir capacidade de leitura de uma campanha **não** concede acesso aos logs globais.

### 2.5. Auditoria AST Fail-Closed (`B-02`) e Allowlist Explícita de Caches
A auditoria estática (TypeScript Compiler API / AST) em `server/src/` deve gerar relatório rastreável (`arquivo`, `linha`, `símbolo`, `classificação`) com **política fail-closed**, classificando cada ocorrência em:
- `PASS_STATICALLY_VERIFIED`
- `FAIL`
- `REQUIRES_MANUAL_REVIEW`

Qualquer query SQL dinâmica não resolvida, caminho indireto não compreendido ou cache sem classificação explícita é marcado como `REQUIRES_MANUAL_REVIEW` ou `FAIL` e **impede aprovação** (nunca conta como aprovado por ausência de erro). A aprovação da auditoria exige conjuntamente **três categorias de evidência**: (1) **Verificação estática** (parâmetros, SQL, propagação, caches e caminhos indiretos); (2) **Verificação dinâmica** (`B-01`..`B-08`); e (3) **Revisão manual** obrigatória para qualquer ocorrência `REQUIRES_MANUAL_REVIEW` (nunca convertida em aprovação automática). A auditoria verifica:
1. **Métodos de dados que recebem `campaignId` e efetivamente o aplicam** na query/repositório (detectando parâmetros recebidos e ignorados).
2. **Ausência de resoluções indiretas por ID global** (ex.: receber `characterId` e descobrir `campaign_id` via lookup global).
3. **Queries SQL dinâmicas** sem cláusula/escopo `campaign_id`.
4. **Propagação entre camadas** (identificar chamadas onde `campaignId` é descartado).
5. **Todos os `Map`, `Set` e caches em RAM indexados por IDs.**

**Allowlist explícita e fechada de estruturas globais permitidas:**
- `app_config` e `ai_key_pool` (configurações e pool de chaves do host);
- Registry de instâncias de provedores de IA (`customProviders` / adaptadores sem estado de campanha);
- Lockfile global interprocesso de migração de esquema.
Qualquer outro cache global sem escopo por `(campaignId, generation)` falha a auditoria `B-02`.

#### Deduplicação Transitória `processedActionIds` (Reserva Atômica Pós-Commit Segura)
- Chave composta: `(campaignId, actorType, actorId, actionId)` com `{ state: 'in_flight' | 'completed' | 'uncertain', payloadHash, cachedResult?, expiresAtMs }` + limpeza no delete/reset.
- **Políticas diferenciadas de expiração e eviction (Obrigatórias):**
  - `'completed'`: TTL e eviction determinística permitidos quando houver pressão de capacidade.
  - `'in_flight'`: **nunca** remover por TTL ou pressão de capacidade enquanto a operação não tiver resultado comprovado.
  - `'uncertain'`: **nunca** remover por TTL ou pressão de capacidade; só pode ser liberada após reconciliação explícita que comprove o resultado ou o rollback.
  - **Saturação de capacidade:** quando o limite for atingido e não houver entradas `'completed'` elegíveis para eviction, o servidor aplica **backpressure / rejeição** de novas operações em vez de remover silenciosamente uma reserva `'in_flight'` ou `'uncertain'`.
- **Reserva antes da execução:** a chave é reservada como `'in_flight'` **antes** de executar a ação, impedindo que duas requisições concorrentes com o mesmo identificador passem pelo teste de ausência.
- **Política de retorno, conflito e falha:**
  - `'in_flight'` + mesmo `payloadHash` → retorna `{ status: 'IN_PROGRESS', actionId }` (o cliente consulta o status/resultado sem reenviar a ação com outro `actionId`);
  - `'completed'` + mesmo `payloadHash` → retorna `{ status: 'DUPLICATE_COMPLETED', result: cachedResult }` sem reexecutar;
  - `'uncertain'` + mesmo `payloadHash` → mantém bloqueada (`{ status: 'IN_PROGRESS', actionId }`) mesmo após ultrapassar o TTL e sob pressão máxima do cache, **nunca** reexecutando;
  - `'in_flight' | 'completed' | 'uncertain'` + **`payloadHash` divergente** → **rejeita com `ACTION_ID_CONFLICT`** sem reexecutar;
  - **Transição de estado:** marca `'completed'` **somente** após confirmação explícita do `COMMIT` no SQLite; libera a reserva **somente** quando houver confirmação de que a transação sofreu rollback ou não produziu efeitos. Se o resultado do `COMMIT` for incerto (ex.: exceção pós-commit antes de atualizar RAM), transiciona para `'uncertain'` (nunca libera permitindo duplicação).
- **Limite de escopo:** esta proteção em RAM **não** oferece idempotência após reinicialização nem entre processos distintos (garantia exclusiva do `OperationLedger` da Fase C).

---

## 3. Contratos TypeScript Executáveis da Fase B

### 3.1. `AuthenticatedPrincipal`, `AuthenticatedAccessContext` (Nominal Opaco) e `GlobalAdminAccessContext`

```typescript
export type AudienceScope = 'public' | 'party' | 'private' | 'gm_only';

export type AuthenticatedPrincipal =
  | {
      type: 'anonymous';
      campaignId: string;
    }
  | {
      type: 'player';
      playerId: string;
      campaignId: string;
      controlledCharacterIds: readonly string[];
    }
  | {
      type: 'host';
      hostId: string;
      campaignId: string; // Escopo validado no servidor para a sessão/rota atual
      capabilities: readonly string[];
    }
  | {
      type: 'system';
      serviceId: string;
      campaignId: string;
      capabilities: readonly string[];
    };

declare const AccessContextBrand: unique symbol;
declare const GlobalAdminBrand: unique symbol;

// Tipo nominal opaco: módulos externos NÃO podem construir objetos literais compatíveis.
export type AuthenticatedAccessContext = Readonly<{
  readonly [AccessContextBrand]: true;
  readonly principal: AuthenticatedPrincipal;
  readonly campaignId: string;
  readonly allowedAudiences: readonly AudienceScope[];
  readonly partyId?: string;
}>;

// Contexto administrativo global separado (ex.: logs globais de sistema), nunca escopado a jogador/campanha.
export type GlobalAdminAccessContext = Readonly<{
  readonly [GlobalAdminBrand]: true;
  readonly principal: {
    readonly type: 'global_admin';
    readonly hostId: string;
    readonly capabilities: readonly string[];
  };
}>;
```

**Política Explícita de Construção, Validação em Runtime e Cálculo de `allowedAudiences`:**
1. **Construção exclusiva por fábricas dedicadas (`AccessContextFactory` e `GlobalAdminAccessContextFactory` em `auth/accessContext.ts`):** além dos brands TypeScript (`unique symbol`), os contextos emitidos são registrados em `WeakSet`s distintos (`trustedAccessContexts` e `trustedGlobalAdminContexts`) validados em runtime por `assertTrustedAccessContext(ctx)` e `assertTrustedGlobalAdminAccessContext(ctx)` (além de `principal.campaignId === ctx.campaignId`). Qualquer objeto literal vindo de payload/rota/Socket.IO é rejeitado, e um `AuthenticatedAccessContext` de `host` nunca é aceito como `GlobalAdminAccessContext`.
2. **Cópias defensivas e congelamento profundo:** ambas as fábricas criam cópias defensivas e aplicam `Object.freeze` recursivamente nos objetos e arrays internos (`controlledCharacterIds`, `capabilities`, `allowedAudiences`) para impedir mutação em runtime.
3. **`anonymous` (sessão pública / espectador sem token):** `allowedAudiences = ['public']` exclusivamente; nenhum `playerId`, personagem, `partyId` ou capacidade privilegiada pode ser associado.
4. **`player` autenticado por `(campaignId, session_token)`:**
   - `allowedAudiences` = `['public', 'private']` + `'party'` **somente** se o servidor confirmar vínculo do jogador à `partyId` ativa daquela campanha.
   - `'private'` passa obrigatoriamente por `canReadPrivateMemory(ctx, memory)` (nunca `visibility IN allowedAudiences` isolado), autorizando apenas registros destinados a `principal.playerId` ou `principal.controlledCharacterIds`.
5. **`host` autenticado por `adminToken` (PIN validado):**
   - `campaignId` é validado contra `campaigns(id)` no servidor; `allowedAudiences` = `['public', 'party', 'private', 'gm_only']` somente quando possuir capacidades GM explícitas validadas pelo servidor.
6. **`GlobalAdminAccessContext`:** construído exclusivamente por `GlobalAdminAccessContextFactory` após validação administrativa global no servidor; `system:read_global_usage_logs` exige este contexto.
7. **NPCs** não são principais autenticados nesta fase.

### 3.2. Fencing Atômico, Nominal e Persistido (SQLite + Caches em RAM + Exclusão Ordenada)

```typescript
export type CampaignLifecycleState = 'active' | 'resetting' | 'deleting'; // Modelo A: exclusão física em transação única

declare const CampaignGenerationBrand: unique symbol;

// Tipo nominal opaco: criado EXCLUSIVAMENTE dentro de CampaignLifecycleGuard (nunca via JSON/HTTP/Socket.IO/LLM).
export type CampaignGenerationToken = Readonly<{
  readonly [CampaignGenerationBrand]: true;
  readonly campaignId: string;
  readonly generation: number;
  readonly capturedAtUtc: string;
}>;

export interface CampaignLifecycleGuard {
  capture(campaignId: string): Promise<CampaignGenerationToken>;

  // Callback estritamente SÍNCRONO (T nunca pode ser PromiseLike): apenas mutações SQLite síncronas na mesma transação.
  commitIfCurrent<T>(
    token: CampaignGenerationToken,
    operation: (txContext: { campaignId: string; generation: number }) => T extends PromiseLike<unknown> ? never : T
  ): Promise<
    | { committed: true; value: T }
    | { committed: false; reason: 'STALE_GENERATION' | 'CAMPAIGN_NOT_ACTIVE' }
  >;

  publishCacheIfCurrent<T>(
    token: CampaignGenerationToken,
    cacheWrite: (entryMeta: { campaignId: string; generation: number }) => T
  ): { published: true; value: T } | { published: false; reason: 'STALE_GENERATION' | 'CAMPAIGN_NOT_ACTIVE' };

  beginReset(campaignId: string): Promise<CampaignGenerationToken>;
  completeReset(token: CampaignGenerationToken): Promise<void>;

  beginDelete(campaignId: string): Promise<CampaignGenerationToken>;
  completeDelete(token: CampaignGenerationToken): Promise<void>;

  // Executado exclusivamente no startup pelo serviço interno de recuperação antes de abrir a mesa.
  recoverInterruptedTransitions(): Promise<{
    abortedResets: string[];
    resumedDeletes: string[];
  }>;
}
```

**Regras Normativas de Token Nominal, `writer.lock`, Fencing, Recuperação Pós-Crash e Exclusão Física:**
1. **Token nominal opaco e validado em runtime:** `CampaignGenerationToken` usa brand `unique symbol`, `Object.freeze` e registro em `WeakSet` interno de `CampaignLifecycleGuard` validado por `assertTrustedGenerationToken(token)`. É proibido aceitar tokens reconstruídos de JSON, HTTP, Socket.IO ou saídas do LLM. Mesmo com token nominal válido, a geração e o estado continuam sendo validados dentro da transação SQLite.
2. **Protocolo Unificado de Writer Lock (`<dbPath>.writer.lock`) entre Servidor e Migrador:**
   - Na Fase B, existe um **único mecanismo de propriedade exclusiva do banco** (`<dbPath>.writer.lock`), compartilhado por servidor normal e migrador, evitando qualquer janela de concorrência entre encerramento do servidor e início da migração:
     - O servidor normal **só** abre capacidade de escrita depois de adquirir `<dbPath>.writer.lock` e o retém durante toda a vida do processo escritor;
     - O migrador adquire `<dbPath>.migrate.lock` (para serializar outros migradores), aguarda/verifica que o escritor anterior encerrou e liberou `<dbPath>.writer.lock`, **adquire o próprio `<dbPath>.writer.lock`** e o mantém durante todo o backup, migração, validações e troca do staging;
     - Nenhum servidor consegue iniciar como escritor enquanto o migrador for proprietário de `<dbPath>.writer.lock`;
     - O lockfile registra `{ pid, processStartTime, hostname, startedAtUtc, ownerRole: 'server' | 'migrator' }` e segue a política segura contra remoção automática de locks não verificáveis.
3. **Linearização Atômica e Fencing de Caches em RAM (Leituras Lentas):** em single-process, o `COMMIT` da nova geração em `beginReset`/`beginDelete` e a atualização da geração ativa no coordenador local são linearizados de forma ordenada **antes** de devolver o controle de execução ou aceitar novas operações na campanha (eliminando qualquer janela em que uma leitura antiga consiga publicar cache utilizável). Toda entrada de cache carrega `(campaignId, generation)`, e **toda leitura de cache verifica a geração ativa** (a geração é a garantia; a invalidação é apenas otimização). Uma leitura iniciada antes de `beginReset`/`beginDelete` passa por `publishCacheIfCurrent(token, ...)` imediatamente antes da inserção e **jamais** repovoa um cache utilizável após a mudança de geração.
4. **Fencing no SQLite (`commitIfCurrent` estritamente síncrono + guarda em runtime):** `campaign_generation` e `lifecycle_state` são persistidos na tabela `campaigns`. Além da restrição TypeScript contra `PromiseLike`, `commitIfCurrent` **verifica em runtime antes do `COMMIT`** que o valor retornado pelo callback não é thenable (`typeof (result as { then?: unknown })?.then === 'function'` → aborta com erro e executa `ROLLBACK`). Nenhum `await`, LLM, rede ou Socket.IO é permitido dentro da transação; ações externas ocorrem somente após `COMMIT`. `commitIfCurrent` valida `campaign_generation === token.generation AND lifecycle_state = 'active'` dentro de `BEGIN IMMEDIATE ... COMMIT`.
5. **Recuperação de Transições Interrompidas no Startup (`recoverInterruptedTransitions`) e Irreversibilidade de `deleting`:**
   Como `WeakSet` e tokens em RAM desaparecem em um crash enquanto `lifecycle_state` fica persistido no SQLite, o startup aplica obrigatoriamente a política idempotente abaixo (sem jamais aceitar tokens de cliente):
   | Estado encontrado no startup | Ação de Recuperação |
   |---|---|
   | `active` | Inicialização normal |
   | `resetting` | Abortar transição incompleta e restaurar para `active` (as mutações efetivas do reset ocorrem atomicamente em `completeReset`) |
   | `deleting` | **Transição irreversível:** uma vez persistida como `deleting`, a campanha será excluída fisicamente após reinicialização mesmo sem a sessão que a iniciou; o serviço interno de recuperação revalida o estado persistido, emite novo `CampaignGenerationToken` confiável e retoma `completeDelete` de forma idempotente |
   | Campanha já removida | Considerar exclusão concluída |
   | Estado inconsistente / dados incompatíveis | Bloquear startup e exigir recuperação controlada |
6. **Matriz de incrementos e transições:**
   - `beginReset(campaignId)` e `beginDelete(campaignId)` persistem a intenção da transição incrementando `campaign_generation = campaign_generation + 1`, alterando `lifecycle_state` para `'resetting'` / `'deleting'` e retornando o `CampaignGenerationToken` da **nova** geração.
   - `beginReset` ou `beginDelete` quando já está `'resetting'` ou `'deleting'` → rejeita com `LIFECYCLE_CONFLICT`.
   - `completeReset(token)` executa atomicamente as mutações do reset, valida `(campaign_id, generation === token.generation, lifecycle_state = 'resetting')` na mesma transação e restaura `lifecycle_state = 'active'`; repetição → `STALE_GENERATION`.
7. **Sequência ordenada de exclusão física em `completeDelete(token)` (Ordem Topológica Verificada no DDL Real):**
   Dentro de uma **única transação `BEGIN IMMEDIATE ... COMMIT`** (ver [AUDITORIA_DDL_FASE_B.md](../AUDITORIA_DDL_FASE_B.md) §4, zero ciclos entre tabelas):
   1. Validar token nominal + `campaign_generation === token.generation AND lifecycle_state = 'deleting'`;
   2. Desvincular referências opcionais protegidas por `RESTRICT` (`events.target_player_id = NULL`, `memory_summaries.up_to_event_id = NULL`, `campaign_memories.supersedes_id = NULL` com `WHERE campaign_id = ?`);
   3. Remover linhas FTS derivadas (`events_fts`, `campaign_memories_fts`) por `WHERE campaign_id = ?`;
   4. Excluir tabelas dependentes na ordem topológica verificada (folhas → raiz):
      - Nível 3: `memory_summaries`
      - Nível 2: `events`, `characters`
      - Nível 1: `campaign_memories`, `memory_telemetry`, `dice_requests`, `players`, `entities`, `combats`, `tactical_maps`, `world_maps`, `campaign_secrets`, `ai_usage_logs`
      - Nível 0 (Raiz): `DELETE FROM campaigns WHERE id = ?`;
   5. `COMMIT;` (repetição posterior → `CAMPAIGN_NOT_FOUND` / `STALE_GENERATION`).
   - `completeReset` e `completeDelete` são exclusivas do serviço de ciclo de vida no servidor.

### 3.3. `CampaignReadModelProjector` como Fronteira de Segurança (DTOs Estritos)

```typescript
export interface PublicPlayerDTO {
  id: string;
  name: string;
  online: boolean;
  ready: boolean;
}

export interface PublicCharacterDTO {
  id: string;
  playerId: string;
  name: string;
  className: string;
  level: number;
  hpCurrent: number;
  hpMax: number;
  conditions: readonly string[];
  portraitUrl?: string;
}

export interface OwnCharacterAttributesDTO {
  forca: number;
  destreza: number;
  constituicao: number;
  inteligencia: number;
  sabedoria: number;
  carisma: number;
}

export interface InventoryItemDTO {
  id: string;
  name: string;
  quantity: number;
}

export interface OwnCharacterDTO extends PublicCharacterDTO {
  attributes: OwnCharacterAttributesDTO;
  peCurrent: number;
  peMax: number;
  xp: number;
  gold: number;
  inventory: readonly InventoryItemDTO[];
  abilities: readonly string[];
}

// Independente de OwnCharacterDTO: nenhum campo sensível é herdado implicitamente por 'campaign:read_admin_view'.
export interface AdminCharacterDTO extends PublicCharacterDTO {
  internalNotes?: string; // Exige 'campaign:read_internal_notes'
  attributes?: OwnCharacterAttributesDTO; // Grupo abaixo exige 'campaign:read_character_sheets'
  peCurrent?: number;
  peMax?: number;
  xp?: number;
  gold?: number;
  inventory?: readonly InventoryItemDTO[];
  abilities?: readonly string[];
}

export interface PublicEventDTO {
  id: string;
  type: string;
  actorName?: string;
  content: string;
  createdAt: string;
}

export interface PlayerEventDTO extends PublicEventDTO {
  visibility: 'public' | 'party' | 'private';
  targetPlayerId?: string;
}

export interface AdminEventMetadataDTO {
  rollTotal?: number;
  dc?: number;
  attribute?: string;
  operationSource?: string;
  generation?: number;
}

export interface AdminEventDTO extends PublicEventDTO {
  visibility: 'public' | 'party' | 'private' | 'gm_only';
  targetPlayerId?: string;
  metadata?: AdminEventMetadataDTO;
}

export interface PublicDiceRequestDTO {
  id: string;
  targetCharacterName: string;
  attribute: string;
  reason: string;
  resolved: boolean;
}

export interface PlayerDiceRequestDTO extends PublicDiceRequestDTO {
  targetPlayerId: string;
  dc?: number;
}

export type EnemyHealthStatus = 'healthy' | 'wounded' | 'critical' | 'down';

export interface PublicCombatDTO {
  active: boolean;
  round: number;
  currentTurnName?: string;
  playerParticipants: readonly { id: string; name: string; hpCurrent: number; hpMax: number }[];
  enemyParticipants: readonly { id: string; name: string; status: EnemyHealthStatus }[]; // Sem HP numérico de inimigos
}

export interface AdminCombatDTO extends PublicCombatDTO {
  enemyNumericStats: readonly { id: string; name: string; hpCurrent: number; hpMax: number }[];
}

export interface PublicTacticalMapDTO {
  name: string;
  gridWidth: number;
  gridHeight: number;
  // Apenas tokens visíveis/descobertos; inimigos ocultos nunca entram no DTO público
  visibleTokens: readonly { id: string; label: string; x: number; y: number; kind: 'player' | 'enemy' | 'object' }[];
}

export interface CampaignSummaryDTO {
  id: string;
  roomCode: string;
  title: string;
  theme: string;
  phase: string;
  currentScene: string;
  atmosphere: string;
  tensionLevel: number;
  sceneImageUrl?: string;
  createdAt: string;
}

export interface AdminNarrativePlanDTO {
  currentArc: string;
  activeThreats: readonly string[];
  pendingConsequences: readonly string[];
}

export interface AdminConsistencyReportDTO {
  passed: boolean;
  score: number;
  flags: readonly string[];
}

export interface PublicCampaignView {
  viewKind: 'public';
  campaign: CampaignSummaryDTO;
  players: PublicPlayerDTO[];
  characters: PublicCharacterDTO[];
  worldMap: { currentLocation: string; discoveredLocations: readonly string[] };
  tacticalMap?: PublicTacticalMapDTO;
  combat?: PublicCombatDTO;
  pendingDiceRequests: PublicDiceRequestDTO[]; // Apenas rolagens públicas; nunca rolagens privadas de terceiros
  events: PublicEventDTO[]; // ESTRITAMENTE visibility = 'public' (NUNCA 'party')
}

export interface PlayerCampaignView extends Omit<PublicCampaignView, 'viewKind' | 'pendingDiceRequests' | 'events'> {
  viewKind: 'player';
  viewerPlayerId: string;
  controlledCharacterIds: readonly string[];
  ownCharacters: OwnCharacterDTO[];
  pendingDiceRequests: PlayerDiceRequestDTO[]; // Públicas + privadas destinadas ao viewerPlayerId
  events: PlayerEventDTO[]; // public + party autorizado + private destinado ao viewerPlayerId
}

export interface AdminCampaignView extends Omit<PublicCampaignView, 'viewKind' | 'characters' | 'combat' | 'pendingDiceRequests' | 'events'> {
  viewKind: 'admin';
  characters: AdminCharacterDTO[]; // internalNotes exige 'campaign:read_internal_notes'; ficha completa exige 'campaign:read_character_sheets'
  combat?: PublicCombatDTO | AdminCombatDTO; // AdminCombatDTO somente com 'campaign:read_combat_internals'
  pendingDiceRequests: Array<PublicDiceRequestDTO | PlayerDiceRequestDTO>; // PlayerDiceRequestDTO (targetPlayerId, dc) exige 'campaign:read_dice_request_details'
  secrets?: { worldBible: string; narrativePlan: AdminNarrativePlanDTO }; // Omitido se faltar 'campaign:read_secrets'
  events: AdminEventDTO[]; // metadata preenchido somente com 'campaign:read_event_metadata'
  consistencyReport?: AdminConsistencyReportDTO; // Omitido se faltar 'campaign:read_consistency_report'
}

export interface CampaignReadModelProjector {
  projectView(
    accessContext: AuthenticatedAccessContext
  ): Promise<PublicCampaignView | PlayerCampaignView | AdminCampaignView | undefined>;
}
```

**Regras de Fronteira de Segurança do Projetor, Matriz de Capacidades e Origem Semântica:**
- Recebe **exclusivamente** `AuthenticatedAccessContext` construído pelo servidor (nunca aceita `viewerPlayerId`, `partyId`, `campaignId` ou audiência avulsos).
- Consulta o SQLite já escopada por `accessContext.campaignId` e aplica permissões **antes** de montar qualquer DTO.
- Constrói cada DTO **campo a campo** (proibido retornar objeto cru de entidade interna e deletar campos depois).
- **Testes negativos obrigatórios:** adicionar uma propriedade sensível fictícia em memória/linha interna não pode vazar em `PublicCampaignView` nem `PlayerCampaignView`.

**Matriz Normativa de Capacidades por Projeção e Grupo de Campos (Zero Elevação Implícita por `host`):**

| Projeção / Campo Sensível | Autorização Mínima Exigida |
|---|---|
| `PublicCampaignView` | Principal validado na campanha (`anonymous` \| `player` \| `host` \| `system`) |
| `PlayerCampaignView` | Sessão `player` validada na campanha |
| `AdminCampaignView` (base) | `host` \| `system` com `campaign:read_admin_view` |
| `AdminCharacterDTO` (fichas completas: `attributes`, `peCurrent`, `peMax`, `xp`, `gold`, `inventory`, `abilities`) | `campaign:read_character_sheets` |
| `AdminCharacterDTO.internalNotes` | `campaign:read_internal_notes` |
| `AdminCombatDTO.enemyNumericStats` | `campaign:read_combat_internals` |
| `AdminEventDTO.metadata` | `campaign:read_event_metadata` |
| `AdminCampaignView.pendingDiceRequests` (`PlayerDiceRequestDTO`: `targetPlayerId`, `dc`) | `campaign:read_dice_request_details` |
| `AdminCampaignView.consistencyReport` (`AdminConsistencyReportDTO`) | `campaign:read_consistency_report` |
| `AdminCampaignView.secrets` (`worldBible`, `narrativePlan`) | `campaign:read_secrets` |
| `ai_usage_logs` (da campanha) | `campaign:read_usage_logs` |
| `ai_usage_logs` (globais) | `GlobalAdminAccessContext` + `system:read_global_usage_logs` |

**Classificação Semântica dos Campos Públicos:**
- `CampaignSummaryDTO` (`currentScene`, `atmosphere`, `tensionLevel`), `PublicEventDTO.content`, `PublicDiceRequestDTO.reason` e `PublicTacticalMapDTO.visibleTokens` devem consumir **projeções públicas derivadas** ou campos classificados na origem como públicos (nunca expondo ameaças ocultas ou notas do Mestre mesmo quando o tipo do DTO for estrito).

---

## 4. Plano de Migração SQLite, Lock Entre Processos e Recuperação Controlada

### 4.1. `ON DELETE RESTRICT` e Desvinculação Transacional
Em FKs compostas `(campaign_id, ...)`, `ON DELETE SET NULL` no SQLite anularia `campaign_id NOT NULL`. Portanto:
- `events(campaign_id, target_player_id)` → `ON DELETE RESTRICT`
- `memory_summaries(campaign_id, up_to_event_id)` → `ON DELETE RESTRICT`
- `campaign_memories(campaign_id, supersedes_id)` → `ON DELETE RESTRICT`
- Exclusões usam desvinculação explícita dentro da mesma transação (`BEGIN IMMEDIATE` → `UPDATE ... SET col = NULL WHERE campaign_id = ? AND col = ?` → `DELETE ... WHERE campaign_id = ? AND id = ?` → `COMMIT`).

### 4.2. Lockfile Interprocesso Exclusivo e Estado de Recuperação
- **Lockfile interprocesso exclusivo (`<dbPath>.migrate.lock`):** aberto com `fs.openSync(lockPath, 'wx')` (exclusão mútua atômica na criação do arquivo — **não** possui liberação automática pelo kernel se o processo morrer abruptamente), gravando `{ pid, processStartTime, hostname, startedAtUtc, targetVersion }`.
- **Política de recuperação de locks abandonados:** antes de qualquer ação, verifica `pid` + `processStartTime` + `hostname`. É **proibido** remover automaticamente um lock cujo proprietário não possa ser verificado com segurança (ex.: outro host ou processo não identificável); documentar também que o mecanismo pressupõe sistema de arquivos local (não garante exclusão mútua confiável em FS de rede). Liberado em `finally`.
- **Marker de estado e troca de staging (`<dbPath>.migration-state.json`):** registra caminhos, versões, checksums SHA-256 do **banco original, backup e staging**, estado (`IN_PROGRESS` | `SWAPPING_STAGING` | `RECOVERY_REQUIRED`) e `markerSha256`.
  - **Cálculo canônico de `markerSha256`:** serialização JSON canônica (chaves ordenadas deterministicamente, sem whitespace variável) sobre **todos os campos do marker exceto o próprio `markerSha256`**, evitando autorreferência.
  - **Gravação durável:** escrever em `<dbPath>.migration-state.json.tmp` → `fs.fsyncSync` (flush) → renomeação atômica quando suportada.
  - **Recuperação baseada em evidência real em disco:** no startup, se o marker estiver presente, corrompido, com `markerSha256` inválido, ausente com arquivos de staging/swap residuais, ou incompatível, o servidor **recusa o startup normal** e executa recuperação determinística baseada nos arquivos realmente encontrados em disco e seus hashes SHA-256 (não confiando cegamente apenas no último estado declarado).

### 4.3. Controle de Versão (`schema_migrations`)
- Criada **somente após** o backup validado.
- Armazena `checksum` SHA-256 do conteúdo efetivo do script/definição da migração. Se `version = 1` já estiver aplicada com `checksum` divergente, interrompe o startup imediatamente.

### 4.4. Barreira de Manutenção, Staging (Protocolo Windows-Safe) e 11 Etapas
Antes de iniciar a migração, ativar **barreira de manutenção**: (a) bloquear novas operações de escrita da aplicação; (b) aguardar ou encerrar operações em andamento; (c) garantir zero transações de aplicação abertas; (d) reabrir os serviços somente após a aprovação integral.

**Protocolo Windows-Safe de Troca de Staging:**
1. Gerar o staging no **mesmo volume** do banco principal a partir do backup WAL-consistente;
2. Executar a migração e todas as validações (`PRAGMA integrity_check`, contagens, hashes, `PRAGMA foreign_key_check`) no staging e consolidar seu WAL (`PRAGMA wal_checkpoint(TRUNCATE)`) antes de fechar;
3. Fechar **todas** as conexões com o banco principal e com o staging;
4. Tratar explicitamente `-wal` e `-shm` residuais do banco principal após o fechamento seguro;
5. Registrar estado `SWAPPING_STAGING` (com caminhos, versões e checksums) no marker de recuperação e executar a substituição compatível com Windows (mover original para `<dbPath>.pre-swap.bak` e mover staging para `<dbPath>`), removendo o marker somente após sucesso confirmado; em queda durante a troca, o startup executa recuperação determinística a partir do marker e do backup validado.

1. **Adquirir lock interprocesso** e garantir zero transações abertas na conexão.
2. **Criar e validar backup WAL-safe:** usar **SQLite Backup API** (ou `PRAGMA wal_checkpoint(TRUNCATE)` + `VACUUM INTO '<dbPath>.pre-phase-b.bak'`); validar o backup com `PRAGMA integrity_check = ok`, conferência de contagens e hashes críticos antes de alterar o banco.
3. **Precheck integral de esquema, grafo completo de FKs e órfãos:** reconstruir o grafo completo de dependências do DDL real (todas as FKs atuais para `campaigns(id)` e entre tabelas, índices únicos/normais, triggers, views), contagens por tabela/campanha, hashes críticos, `campaign_memories` `private` sem destinatário, `ai_usage_logs.campaign_id` inválido e órfãos estruturais (**abortando com `MigrationPrecheckError`** se houver qualquer órfão estrutural ou memória `private` legada sem destinatário).
4. **Fora de transação:** `PRAGMA foreign_keys = OFF;`.
5. **Abrir transação:** `BEGIN IMMEDIATE;`.
6. **Criar `schema_migrations` e reconstruir tabelas + FTS5:** preservar índices, triggers, constraints, defaults e collations; reconstruir `events_fts` e `campaign_memories_fts` a partir das tabelas canônicas.
7. **Validar antes do `COMMIT`:** verificar esquema/FKs reconstruídas e executar `PRAGMA foreign_key_check` ainda dentro da transação — o comando retorna linhas de violação, portanto **aprovação significa resultado vazio (`rows.length === 0`)**; qualquer linha retornada dispara `ROLLBACK` imediato.
8. **Validar contagens e paridade antes do `COMMIT`**.
9. **`COMMIT;`** (e registrar versão `1` em `schema_migrations`).
10. **Reativar e confirmar FKs:** `PRAGMA foreign_keys = ON;` e confirmar `PRAGMA foreign_keys = 1`.
11. **Reabrir conexão e repetir `PRAGMA foreign_key_check` (resultado vazio)** + validar exclusões reais (`CASCADE` e `RESTRICT`).
- **Falha pós-commit:** como não há rollback retroativo após `COMMIT`, qualquer falha na etapa 10 ou 11 marca `RECOVERY_REQUIRED`, interrompe o servidor e aciona restauração controlada do backup validado (nunca continua inicializando parcialmente).

---

## 5. Matriz de Testes de Aceitação Obrigatórios (`B-01` a `B-08`)

| ID | Teste Obrigatório | Critério de Aprovação |
|---|---|---|
| **B-01** | **`AuthenticatedAccessContext`, Capacidades e DTOs** | Rejeita `playerToken` de outra campanha, `playerId` forjado, construção literal fora de `AccessContextFactory`/`GlobalAdminAccessContextFactory`, `CampaignGenerationToken` fabricado, mutação de objetos congelados, elevação a GM, troca de `partyId`, acesso a personagem não controlado e acesso de `host` de campanha a logs globais; valida matriz normativa de capacidades (incluindo sessão `host` com **apenas** `campaign:read_admin_view` recebendo `AdminCampaignView` válida sem `secrets`, `enemyNumericStats`, `internalNotes`, `metadata`, `consistencyReport`, `PlayerDiceRequestDTO` (`targetPlayerId`/`dc`) nem atributos/PE/XP/ouro/inventário/habilidades de `AdminCharacterDTO`); valida principal `anonymous` (`['public']` apenas); valida `canReadPrivateMemory`; valida classificação pública semântica sem vazar segredos; **teste negativo** prova que propriedade extra não vaza em `PublicCampaignView`/`PlayerCampaignView`. |
| **B-02** | **Auditoria AST Fail-Closed + 3 Categorias de Evidência** | Relatório rastreável (`arquivo`, `linha`, `símbolo`, `classificação`: `PASS_STATICALLY_VERIFIED` \| `FAIL` \| `REQUIRES_MANUAL_REVIEW`) detectando métodos sem `campaignId`, parâmetros `campaignId` ignorados, resoluções indiretas por ID global, queries dinâmicas não resolvidas e caches fora da allowlist; exige revisão manual para `REQUIRES_MANUAL_REVIEW` (nunca aprovação automática). |
| **B-03** | **Migração WAL-safe, Corrida Servidor/Migrador (`writer.lock`), Marker Durável e Troca Windows-Safe** | Testa: (1) servidor e migrador adquirem `<dbPath>.writer.lock` via criação exclusiva atômica (`wx`); 2ª instância do servidor falha antes de abrir capacidade de escrita; **corrida explícita servidor vs migrador** (migrador nunca confia apenas no desaparecimento do lock anterior — adquire efetivamente o mesmo `writer.lock`; servidor não abre conexão de escrita antes do lock; após adquirir o lock, servidor verifica o marker antes de liberar a aplicação; marker/artefatos residuais bloqueiam startup normal e executam recuperação sob propriedade exclusiva; dois migradores concorrentes nunca prosseguem simultaneamente); (2) barreira de manutenção + backup WAL-safe (`integrity_check`/hashes) + troca de staging compatível com Windows (`-wal`/`-shm`, mesmo volume, gravação `.tmp` + `fsync` + `markerSha256`); (3) abort por memória `private` legada sem destinatário e por órfão estrutural; (4) `ROLLBACK` em falha pré-`COMMIT`; (5) interrupção forçada em cada etapa da troca no Windows + marker corrompido/ausente acionando recuperação por hashes reais; (6) checksum divergente abortando startup; (7) paridade 100%, `foreign_key_check` vazio e idempotência na 2ª abertura. |
| **B-04** | **4 Campanhas x 4 Jogadores Socket.IO + Homônimos + Deduplicação `in_flight`/`uncertain`** | 4 campanhas simultâneas (`C1..C4`), 4 jogadores Socket.IO por mesa, NPCs/itens homônimos, IDs locais colidentes (`npc-borin-1`, `char-1`, `evt-1`), operações simultâneas com mesmo `actionId` por atores diferentes, reserva `in_flight` retornando `IN_PROGRESS`, `DUPLICATE_COMPLETED` sem reexecução, liberação após rollback confirmado, entrada `'uncertain'` permanecendo bloqueada após ultrapassar o TTL e sob saturação máxima do cache (backpressure), e `ACTION_ID_CONFLICT` para `payloadHash` divergente. |
| **B-05** | **Adulteração Cruzada (HTTP + Socket.IO + Rotas Internas)** | Jogador de `C1` envia IDs de `C2` em rotas HTTP, eventos Socket.IO e rotas/operações internas acessíveis pelo cliente: **100% rejeitado**, sem vazar existência nem alterar `C2`. |
| **B-06** | **Caches Aquecidos + FTS (`evt-1`/`mem-1`) + Fencing + Recuperação Pós-Crash** | Valida filtros FTS pré-`LIMIT`, independência de `evt-1` e `mem-1` em duas campanhas após rebuild seletivo, rebuild integral e reinício; executa corrida entre **leitura lenta**, `beginReset`, `completeReset` e `publishCacheIfCurrent` (provando que leitura antiga nunca repopula cache utilizável após mudança de geração); **simula queda do processo imediatamente após `beginReset` e `beginDelete`**, reinicia o servidor (inclusive com interrupções repetidas) e comprova recuperação idempotente (`resetting` → `active`, `deleting` → remoção física completa) sem bloqueio permanente nem mutações parciais; valida `exportCampaignBackup(Ci)` com **0 vazamentos**. |
| **B-07** | **Regressão Completa do Projeto** | `npm run build`, `npm test` e `npm run gauntlet:deterministic` preservam integralmente as métricas e assertions atuais do `GAUNTLET-01` sem relaxamentos. |
| **B-08** | **Exclusão Transacional (`ON DELETE RESTRICT` + Ordem Topológica Real)** | Exclui jogador com personagem e eventos referenciados (`target_player_id` desvinculado para `NULL` mantendo `campaign_id`, preservando outra campanha); testa **falha proposital na etapa de desvinculação** comprovando `ROLLBACK` integral; testa **`completeDelete` completo de campanha com todas as FKs `RESTRICT` preenchidas** seguindo a ordem topológica derivada do grafo real de FKs, comprovando remoção íntegra sem órfãos. |

---

## 6. Checklist dos 10 Entregáveis da Fase B (Pós-Congelamento)

1. **Especificação formal congelada:** `specs/014-multicampaign-isolation.md` *(Revisão 9 — Congelada para Execução)* + `AUDITORIA_DDL_FASE_B.md`
2. **Migração SQLite:** lock interprocesso, backup WAL-safe, `schema_migrations`, `001_phase_b_composite_keys` em `server/src/db/database.ts`
3. **Interfaces TypeScript:** `AuthenticatedPrincipal`, `AuthenticatedAccessContext`, `CampaignLifecycleGuard`, `CampaignReadModelProjector` e DTOs campo a campo
4. **Implementação:** `database.ts`, `worldManager.ts`, `roomManager.ts`, `routes/api.ts`, `orchestrator.ts`, `telemetry.ts` e novo módulo `auth/accessContext.ts` + `projection/campaignProjector.ts`
5. **Testes unitários:** `tests/phase-b-access-context.test.ts` (`B-01`, `B-02`)
6. **Testes de integração:** `tests/phase-b-multicampaign-isolation.test.ts` (`B-03`..`B-06`, `B-08`)
7. **Testes de regressão:** `npm run build`, `npm test`, `npm run gauntlet:deterministic` (`B-07`)
8. **Auditoria de compatibilidade:** migração em cópia real de banco legado com paridade 100% e restauração WAL validada
9. **Evidências de aceitação:** relatório objetivo com saídas reais de `B-01`..`B-08`, relatório AST e `PRAGMA foreign_key_check`
10. **Documentação:** atualizar `dev-wiki/architecture/memory-engine.md`, `dev-wiki/index.md` e `AUDITORIA.md` após aprovação da Fase B
