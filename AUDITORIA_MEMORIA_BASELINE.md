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
