# Auditoria Read-Only do DDL Real e Inventário Integral de FKs — Fase B

**Data da Inspeção:** 2026-12-30  
**Modo de Acesso:** Somente leitura (`{ readOnly: true }` via `node:sqlite`, zero mutações no banco ou em `server/src/`)  
**Banco Principal Inspecionado:** `c:\Users\bruno\Desktop\rpg\data\rpg.db`  
**Código de Esquema Auditado:** `server/src/db/database.ts` (L110–308)

---

## 1. Estado Físico e Pragmas do Banco Real (`data/rpg.db`)

| Item | Valor Observado | Implicação para a Migração `001` |
|---|---|---|
| Arquivo principal (`rpg.db`) | `4.096 bytes` | Praticamente todos os dados gravados residem no WAL |
| Arquivo WAL (`rpg.db-wal`) | **`1.610.952 bytes` (~1,61 MB)** | **Confirma criticidade do backup WAL-safe** (cópia simples do `.db` perderia quase todo o banco) |
| Arquivo SHM (`rpg.db-shm`) | `32.768 bytes` | Deve ser tratado junto ao fechamento e `wal_checkpoint(TRUNCATE)` |
| `PRAGMA journal_mode` | `'wal'` | Manter WAL no staging após consolidação |
| `PRAGMA foreign_keys` | `1` | Reativar e confirmar `1` após migração |
| `PRAGMA integrity_check` | `ok` | Banco íntegro |
| `PRAGMA foreign_key_check` | `[]` (vazio) | Zero violações prévias |

---

## 2. Cobertura Total do `sqlite_master` (`29` Objetos Inventariados)

- **14 tabelas:** `ai_key_pool`, `ai_usage_logs`, `app_config`, `campaign_secrets`, `campaigns`, `characters`, `combats`, `dice_requests`, `entities`, `events`, `memory_summaries`, `players`, `tactical_maps`, `world_maps`.
- **15 índices automáticos (`sqlite_autoindex_*`):** `14` índices de `PRIMARY KEY` (`origin: 'pk'`) + `1` índice `UNIQUE` (`sqlite_autoindex_campaigns_2` em `campaigns.room_code`, `origin: 'u'`, `unique: 1`, `coll: 'BINARY'`).
- **0 índices manuais** (`CREATE INDEX`), **0 triggers**, **0 views**.
- **Tabelas do código atual (`database.ts`) ainda ausentes em `data/rpg.db`:** `campaign_memories`, `memory_telemetry`, `events_fts`, `campaign_memories_fts` → criadas na migração `001` já no formato composto, com backfill de `events_fts` para os `40` eventos existentes.

> **Confirmação explícita:** todos os `29` objetos presentes em `sqlite_master` (`14` tabelas + `15` índices automáticos + `0` triggers + `0` views) e todas as suas dependências foram inventariados e considerados.

---

## 3. SQL Integral de Criação (`sqlite_master.sql`)

```sql
CREATE TABLE ai_key_pool (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  api_key TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  cooldown_until TEXT,
  total_requests INTEGER NOT NULL DEFAULT 0,
  total_errors INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  last_used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE ai_usage_logs (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  role TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE app_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE campaign_secrets (
  campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
  world_bible TEXT NOT NULL DEFAULT '',
  narrative_plan_json TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE campaigns (
  id TEXT PRIMARY KEY,
  room_code TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  theme TEXT NOT NULL DEFAULT 'Fantasia Sombria',
  phase TEXT NOT NULL DEFAULT 'session_zero',
  current_scene TEXT NOT NULL DEFAULT 'Prólogo — A Taverna do Crepúsculo',
  atmosphere TEXT NOT NULL DEFAULT 'Misteriosa e acolhedora',
  objectives_json TEXT NOT NULL DEFAULT '[]',
  tension_level INTEGER NOT NULL DEFAULT 1,
  scene_image_url TEXT,
  scene_image_prompt TEXT,
  suggested_actions_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
, public_briefing TEXT DEFAULT '', content_limits TEXT DEFAULT '');

CREATE TABLE characters (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  data_json TEXT NOT NULL
);

CREATE TABLE combats (
  campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
  data_json TEXT NOT NULL
);

CREATE TABLE dice_requests (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  data_json TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE entities (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  data_json TEXT NOT NULL
);

CREATE TABLE events (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  visibility TEXT NOT NULL,
  target_player_id TEXT,
  actor_name TEXT,
  content TEXT NOT NULL,
  metadata_json TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE memory_summaries (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  summary TEXT NOT NULL,
  up_to_event_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE players (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  session_token TEXT NOT NULL,
  online INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
, ready INTEGER NOT NULL DEFAULT 0);

CREATE TABLE tactical_maps (
  campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
  data_json TEXT NOT NULL
);

CREATE TABLE world_maps (
  campaign_id TEXT PRIMARY KEY REFERENCES campaigns(id) ON DELETE CASCADE,
  data_json TEXT NOT NULL
);
```

---

## 4. `PRAGMA table_xinfo`, Constraints e Índices Automáticos (`PRAGMA index_list` / `index_xinfo`)

- **Collations:** todas as colunas indexadas utilizam `BINARY` (`coll: 'BINARY'`).
- **Constraints `CHECK` no legado:** `0` (`CHECK`s de `lifecycle_state` e `recipient_principal_type` serão introduzidos na migração `001`).
- **Constraints `UNIQUE`:** `campaigns.room_code` (`sqlite_autoindex_campaigns_2`, `unique: 1`, `origin: 'u'`, `partial: 0`, `cols: [room_code BINARY]`).
- **Índices de PK (`origin: 'pk'`, `unique: 1`, `partial: 0`, `coll: 'BINARY'`):** presentes em todas as 14 tabelas (`sqlite_autoindex_<tabela>_1`), sobre `key` (`app_config`), `campaign_id` (`campaign_secrets`, `combats`, `tactical_maps`, `world_maps`) ou `id` (demais 9 tabelas). Nota: no SQLite, colunas `TEXT PRIMARY KEY` (sem `WITHOUT ROWID`) reportam `notnull: 0` em `table_xinfo`, mas têm unicidade garantida pelo `sqlite_autoindex_*_1`.

| Tabela | Colunas (`PRAGMA table_xinfo`: `name:type [NOT NULL] [DEFAULT ...] [PK]`, `hidden=0` em todas) | Índices (`PRAGMA index_list`) | FKs (`PRAGMA foreign_key_list`) |
|---|---|---|---|
| `ai_key_pool` | `id:TEXT PK`, `provider:TEXT NOT NULL`, `label:TEXT NOT NULL`, `api_key:TEXT NOT NULL`, `active:INTEGER NOT NULL DEFAULT 1`, `cooldown_until:TEXT`, `total_requests:INTEGER NOT NULL DEFAULT 0`, `total_errors:INTEGER NOT NULL DEFAULT 0`, `last_error:TEXT`, `last_used_at:TEXT`, `created_at:TEXT NOT NULL` | `sqlite_autoindex_ai_key_pool_1` (`pk`, `id`) | — |
| `ai_usage_logs` | `id:TEXT PK`, `campaign_id:TEXT NOT NULL`, `provider:TEXT NOT NULL`, `model:TEXT NOT NULL`, `role:TEXT NOT NULL`, `input_tokens:INTEGER NOT NULL DEFAULT 0`, `output_tokens:INTEGER NOT NULL DEFAULT 0`, `latency_ms:INTEGER NOT NULL DEFAULT 0`, `error:TEXT`, `created_at:TEXT NOT NULL` | `sqlite_autoindex_ai_usage_logs_1` (`pk`, `id`) | — |
| `app_config` | `key:TEXT PK`, `value:TEXT NOT NULL` | `sqlite_autoindex_app_config_1` (`pk`, `key`) | — |
| `campaign_secrets` | `campaign_id:TEXT PK`, `world_bible:TEXT NOT NULL DEFAULT ''`, `narrative_plan_json:TEXT NOT NULL DEFAULT '{}'` | `sqlite_autoindex_campaign_secrets_1` (`pk`, `campaign_id`) | `campaign_id -> campaigns.id (CASCADE)` |
| `campaigns` | `id:TEXT PK`, `room_code:TEXT NOT NULL`, `title:TEXT NOT NULL`, `theme:TEXT NOT NULL DEFAULT 'Fantasia Sombria'`, `phase:TEXT NOT NULL DEFAULT 'session_zero'`, `current_scene:TEXT NOT NULL DEFAULT 'Prólogo — A Taverna do Crepúsculo'`, `atmosphere:TEXT NOT NULL DEFAULT 'Misteriosa e acolhedora'`, `objectives_json:TEXT NOT NULL DEFAULT '[]'`, `tension_level:INTEGER NOT NULL DEFAULT 1`, `scene_image_url:TEXT`, `scene_image_prompt:TEXT`, `suggested_actions_json:TEXT NOT NULL DEFAULT '[]'`, `created_at:TEXT NOT NULL`, `public_briefing:TEXT DEFAULT ''`, `content_limits:TEXT DEFAULT ''` | `sqlite_autoindex_campaigns_1` (`pk`, `id`), `sqlite_autoindex_campaigns_2` (`u`, `room_code`) | — |
| `characters` | `id:TEXT PK`, `campaign_id:TEXT NOT NULL`, `player_id:TEXT NOT NULL`, `data_json:TEXT NOT NULL` | `sqlite_autoindex_characters_1` (`pk`, `id`) | `player_id -> players.id (CASCADE)`, `campaign_id -> campaigns.id (CASCADE)` |
| `combats` | `campaign_id:TEXT PK`, `data_json:TEXT NOT NULL` | `sqlite_autoindex_combats_1` (`pk`, `campaign_id`) | `campaign_id -> campaigns.id (CASCADE)` |
| `dice_requests` | `id:TEXT PK`, `campaign_id:TEXT NOT NULL`, `data_json:TEXT NOT NULL`, `resolved:INTEGER NOT NULL DEFAULT 0` | `sqlite_autoindex_dice_requests_1` (`pk`, `id`) | `campaign_id -> campaigns.id (CASCADE)` |
| `entities` | `id:TEXT PK`, `campaign_id:TEXT NOT NULL`, `data_json:TEXT NOT NULL` | `sqlite_autoindex_entities_1` (`pk`, `id`) | `campaign_id -> campaigns.id (CASCADE)` |
| `events` | `id:TEXT PK`, `campaign_id:TEXT NOT NULL`, `type:TEXT NOT NULL`, `visibility:TEXT NOT NULL`, `target_player_id:TEXT`, `actor_name:TEXT`, `content:TEXT NOT NULL`, `metadata_json:TEXT`, `created_at:TEXT NOT NULL` | `sqlite_autoindex_events_1` (`pk`, `id`) | `campaign_id -> campaigns.id (CASCADE)` |
| `memory_summaries` | `id:TEXT PK`, `campaign_id:TEXT NOT NULL`, `summary:TEXT NOT NULL`, `up_to_event_id:TEXT`, `created_at:TEXT NOT NULL` | `sqlite_autoindex_memory_summaries_1` (`pk`, `id`) | `campaign_id -> campaigns.id (CASCADE)` |
| `players` | `id:TEXT PK`, `campaign_id:TEXT NOT NULL`, `name:TEXT NOT NULL`, `session_token:TEXT NOT NULL`, `online:INTEGER NOT NULL DEFAULT 0`, `created_at:TEXT NOT NULL`, `ready:INTEGER NOT NULL DEFAULT 0` | `sqlite_autoindex_players_1` (`pk`, `id`) | `campaign_id -> campaigns.id (CASCADE)` |
| `tactical_maps` | `campaign_id:TEXT PK`, `data_json:TEXT NOT NULL` | `sqlite_autoindex_tactical_maps_1` (`pk`, `campaign_id`) | `campaign_id -> campaigns.id (CASCADE)` |
| `world_maps` | `campaign_id:TEXT PK`, `data_json:TEXT NOT NULL` | `sqlite_autoindex_world_maps_1` (`pk`, `campaign_id`) | `campaign_id -> campaigns.id (CASCADE)` |

---

## 5. Contagens Totais e por Campanha

| Campanha (`room_code` / prefixo `id`) | `campaign_secrets` | `players` | `characters` | `entities` | `world_maps` | `tactical_maps` | `combats` | `dice_requests` | `events` | `memory_summaries` | `ai_usage_logs` |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **#1** (`9E94` / `9c3613f0`) | 1 | 1 | 1 | 0 | 1 | 0 | 0 | 0 | 10 | 0 | 4 |
| **#2** (`XQHF` / `77d0d0de`) | 1 | 1 | 1 | 0 | 1 | 0 | 0 | 0 | 15 | 0 | 4 |
| **#3** (`MW72` / `975b53bf`) | 1 | 2 | 1 | 0 | 1 | 0 | 0 | 1 | 15 | 0 | 8 |
| **Total** (`3` campanhas) | **3** | **4** | **3** | **0** | **3** | **0** | **0** | **1** | **40** | **0** | **16** |

- **Tabelas globais:** `app_config = 13` linhas, `ai_key_pool = 6` linhas.

---

## 6. Resultados do Precheck de Órfãos e Ordem Topológica Verificada

- **Órfãos estruturais:** **0** (`players`, `characters`, `entities`, `dice_requests`, `events`, `memory_summaries`, `ai_usage_logs`).
- **Referências opcionais inválidas:** **0** (`events.target_player_id`, `memory_summaries.up_to_event_id`).
- **Ciclos entre tabelas:** **0**.
- **Ordem topológica verificada para `completeDelete(token)` (folhas → raiz):**
  1. Desvincular `RESTRICT`: `events.target_player_id = NULL`, `memory_summaries.up_to_event_id = NULL`, `campaign_memories.supersedes_id = NULL` (`WHERE campaign_id = ?`);
  2. Remover FTS5 derivados: `events_fts`, `campaign_memories_fts` (`WHERE campaign_id = ?`);
  3. Nível 3: `memory_summaries`;
  4. Nível 2: `events`, `characters`;
  5. Nível 1: `campaign_memories`, `memory_telemetry`, `dice_requests`, `players`, `entities`, `combats`, `tactical_maps`, `world_maps`, `campaign_secrets`, `ai_usage_logs`;
  6. Nível 0 (Raiz): `campaigns` (`WHERE id = ?`).
