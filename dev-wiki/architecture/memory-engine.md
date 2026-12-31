# Arquitetura — Campaign Memory Engine

1. **Fonte da Verdade (`database.ts`):** Eventos ordenados deterministicamente (`created_at DESC, rowid DESC`), indexados em tempo real no `events_fts` e fatos estruturados em `campaign_memories` + `campaign_memories_fts`.
2. **Ingestão e Contradições (`worldManager.ts`):** Mudanças de estado de NPC (ex: `alive` -> `dead`) criam uma nova memória com `supersedes_id` apontando para a memória anterior (`valid_to` preenchido), preservando a história sem ressuscitar NPCs.
3. **Recuperação (`memoryEngine.ts`):** Busca `FTS5` com remoção de stopwords + expansão de 1 salto (1-hop) para NPCs/entidades mencionadas nos eventos recuperados.
4. **Context Compiler (`contextCompiler.ts`):** Monta o prompt em 3 níveis dentro de `maxContextTokens`, preserva tags de visibilidade/posse epistêmica e grava telemetria durável em `memory_telemetry`.
5. **Isolamento Multicampanha — Fase B (`specs/014-multicampaign-isolation.md`):**
   - PKs e FKs compostas `(campaign_id, id)` com `ON DELETE RESTRICT` nas referências opcionais (`schema_migrations` v1, `001_phase_b_composite_keys`);
   - Identidade nominal opaca (`AuthenticatedAccessContext`, `GlobalAdminAccessContext`) e regra central `canReadPrivateMemory`;
   - `CampaignLifecycleGuard` com `campaign_generation` e `lifecycle_state` persistidos no SQLite, `<dbPath>.writer.lock` unificado e `publishCacheIfCurrent` para leituras lentas;
   - `CampaignReadModelProjector` com DTOs estritos campo a campo e matriz normativa de capacidades;
   - `events_fts` e `campaign_memories_fts` como índices derivados com triggers transacionais, `JOIN` composto `(campaign_id, id)` pré-`LIMIT` e `rebuildFtsIndexes(campaignId?)`.
