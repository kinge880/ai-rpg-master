# Spec 005 — Campaign Memory Engine (SQLite + FTS5 + Context Compiler)

## Objetivo
Substituir o despejo indiscriminado de estado e a seleção literal por uma arquitetura de memória episódica, semântica e relacional capaz de acompanhar centenas de sessões com proveniência, privacidade epistêmica (`known_by`), histórico temporal (`supersedes_id`) e orçamento real de tokens.

## Modelo de Dados (`server/src/db/database.ts`)
- `campaign_memories`: `id`, `campaign_id`, `memory_type`, `subject`, `predicate`, `object`, `aliases`, `content`, `status` (`confirmed|reported|rumor|belief|hypothesis|contested`), `source_event_ids_json`, `visibility` (`public|party|private|gm_only`), `known_by_json`, `importance`, `confidence`, `valid_from`, `valid_to`, `supersedes_id`, `created_at`.
- `events_fts` & `campaign_memories_fts`: índices virtuais SQLite FTS5 com ranking `bm25()`.
- `memory_telemetry`: histórico durável de recuperação (tokens, duração, itens recuperados/descartados, motivos).

## Compilação em 3 Níveis (`contextCompiler.ts`)
1. **Estado Atual:** cena atual, fichas, combate ativo e apenas NPCs relevantes (na cena, citados recentemente ou recuperados por FTS5/1-hop).
2. **Memória Recuperada:** fatos estruturados e eventos históricos relevantes com proveniência (`ev:<id>`), status e histórico `supersedes`.
3. **Eventos Recentes:** ordem cronológica crescente determinística (`ORDER BY created_at DESC, rowid DESC` invertido) com tags explícitas de privacidade (`[PRIVADO · APENAS: <jogador>]`, `[APENAS MESTRE]`, `[PÚBLICO]`).
4. **Orçamento:** `maxContextTokens` (padrão `2800`) controla a injeção sem estourar a janela.
