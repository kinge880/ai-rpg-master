# Auditoria de Baseline da Memória — AI RPG Master (Antes da Refatoração)

Medição real executada via [memory-baseline.test.ts](file:///c:/Users/bruno/Desktop/rpg/tests/memory-baseline.test.ts) e telemetria não invasiva em [telemetry.ts](file:///c:/Users/bruno/Desktop/rpg/server/src/memory/telemetry.ts) / [memory.ts](file:///c:/Users/bruno/Desktop/rpg/server/src/ai/memory.ts) sobre a arquitetura atual (`buildStructuredGMContext` + `WikiEngine.buildSurgicalContext`).

## Resumo Quantitativo dos 8 Cenários (Seção 7)

| # | Cenário | Eventos DB / Omitidos | Tokens Est. | Duração (ms) | Achado Real Comprovado no Baseline |
| :---: | :--- | :---: | :---: | :---: | :--- |
| 1 | **Memória distante** (sem citar "Borin") | `20` / `6` omitidos | `2.125` | `26,93 ms` | Pista da chave antiga sumiu da janela de 14 eventos; `Ferreiro Borin` ficou em `wikiNpcsOmitted` por correspondência literal. |
| 2 | **Memória falsa** (evento antigo saiu) | `18` / `4` omitidos | `2.069` | `118,51 ms` | Declaração original de Silas saiu da janela fixa de 14 eventos; não existe consulta FTS5 nem registro de fatos confirmados. |
| 3 | **Relações** (dívida de 80 PO) | `18` / `4` omitidos | `2.194` | `12,60 ms` | Dívida antiga foi omitida da conversa, enquanto todos os `6` NPCs (inclusive 5 aldeões irrelevantes) foram despejados no prompt. |
| 4 | **Contradição** (NPC vivo -> morto) | `0` / `0` omitidos | `1.941` | `79,28 ms` | Estado atual `dead` aparece no snapshot, mas não há cadeia `supersedes` nem histórico de fatos substituídos. |
| 5 | **Segredo individual** (`visibility: private`) | `3` / `0` omitidos | `1.922` | `19,51 ms` | `2` eventos `private` foram convertidos em mensagens planas sem preservar `visibility` nem `targetPlayerId` (`privacyWarnings: 1`). |
| 6 | **Memória de personagens** (epistêmica) | `2` / `0` omitidos | `1.908` | `29,06 ms` | Sussurro privado de Tália entrou sem marcação de posse epistêmica (`knownBy`), gerando `privacyWarnings: 1`. |
| 7 | **Isolamento entre campanhas** | — | `1.941` / `1.942` | — | **APROVADO no baseline:** zero vazamento cruzado entre Campanha Alfa e Campanha Beta. |
| 8 | **Memória longa** (> 30 eventos) | `33` / `19` omitidos | `2.059` | `16,65 ms` | Código vital `VII-IX-II` do evento #1 foi descartado pela janela fixa de 14 eventos (`olderEventsOmitted = 19`). |

## Diagnóstico Confirmado para a Refatoração

1. **Recuperação por janela fixa (`14` eventos) + correspondência literal na Wiki** perde fatos históricos antigos sempre que os jogadores não repetem exatamente o nome da entidade.
2. **Despejo indiscriminado no `system` prompt** injeta todos os NPCs, fichas e segredos em todo turno (~`1.900–2.200` tokens só de base, mesmo sem histórico longo).
3. **Perda de proveniência e privacidade** ao transformar eventos `private` em mensagens comuns sem tag de visibilidade/destinatário.
4. **Empate de timestamp (`1ms`) em `listEvents`**: descoberto durante a execução do baseline que eventos gravados no mesmo milissegundo podem retornar em ordem arbitrária em `ORDER BY created_at DESC` (recomenda-se incluir `rowid DESC` no desempate).

---

## Comparação Antes vs. Depois (Campaign Memory Engine)

Medição pós-refatoração executada via [memory-contract.test.ts](file:///c:/Users/bruno/Desktop/rpg/tests/memory-contract.test.ts) (`92/92` testes aprovados em `13` arquivos):

| # | Cenário | Antes (Baseline) | Depois (FTS5 + 1-Hop + ContextCompiler) |
| :---: | :--- | :--- | :--- |
| 1 | **Memória distante** (sem citar "Borin") | Pista perdida; `Ferreiro Borin` omitido (`2.125` tokens, `26,93 ms`) | **Recuperado:** chave + `Ferreiro Borin` (1-hop) (`1.987` tokens, `10,55 ms`) |
| 2 | **Memória falsa** | Declaração de Silas perdida (`2.069` tokens, `118,51 ms`) | **Recuperado:** `"Silas afirmou que nunca possuiu nenhum relógio de prata"` (`1.944` tokens, `6,52 ms`) |
| 3 | **Relações** (dívida `80 PO`) | Dívida perdida; `6/6` NPCs despejados (`2.194` tokens, `12,60 ms`) | **Recuperado:** `80 PO` + `Credor Corvus`; `5` aldeões irrelevantes omitidos (`1.884` tokens, `4,00 ms`) |
| 4 | **Contradição temporal** | Sem cadeia `supersedes` (`1.941` tokens) | **Preservado:** memória `alive` com `validTo` + `dead` com `supersedesId` (`1.607` tokens, `4,05 ms`) |
| 5 | **Segredo individual** | `privacyWarnings: 1` (tags perdidas) | **Preservado:** `[PRIVADO · APENAS: Vesk]`, `privacyWarnings: []` (`1.622` tokens) |
| 6 | **Conhecimento individual** | Sem posse epistêmica | **Preservado:** `[PRIVADO · APENAS: Tália]` isolado de `Ilen` |
| 7 | **Isolamento** | Bancos separados | **Validado** na mesma instância de DB e Wiki (`0` vazamento) |
| 8 | **Memória longa** | `33` eventos -> perdeu código `VII-IX-II` (`2.059` tokens) | **152 eventos** -> recuperou `VII-IX-II` dentro do orçamento (`1.887` tokens, `9,24 ms`) |
| 9 | **Ordem cronológica** | Empate de 1ms invertia/embaralhava | **Determinístico:** `ORDER BY created_at DESC, rowid DESC` -> ordem crescente exata |
| 10 | **Telemetria durável** | Apenas `Map` em memória | **Persistido** em `memory_telemetry` no SQLite após fechar/reabrir |
