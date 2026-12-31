# ADR 002 — Adoção Planejada de Knowledge Graph (GraphRAG) com LadybugDB

**Status:** Aceito para Prova de Conceito & Benchmark (2026-12-30)  
**Contexto:** Revisão pós-estabilização do Campaign Memory Engine (SQLite FTS5)

## Contexto e Problema

Embora o SQLite FTS5 + `ContextCompiler` resolva buscas lexicais, filtro de visibilidade pré-`LIMIT`, proveniência e histórico temporal (`supersedes_id`), ele depende de correspondência textual direta ou expansão de apenas 1 salto sobre entidades recuperadas. Em campanhas com centenas de sessões, conexões indiretas de 3 a 4 saltos (ex.: `Chave -> Borin -> Torre -> Facção -> Passagens Subterrâneas`) e estados epistêmicos distintos (`confirmed` vs `reported` vs `rumor` vs `belief` por personagem) exigem um modelo explícito de grafo.

## Decisão

1. **Manter o SQLite (`node:sqlite`)** como fonte da verdade transacional do estado do jogo (`PV`, `PE`, inventário, combate, ouro, XP, eventos oficiais) com **Transactional Outbox**.
2. **Adotar o LadybugDB (`@ladybugdb/core`)** como motor embarcado de **Campaign Knowledge Graph** (sucessor ativo do arquivado Kuzu), projetando nós de entidades + nós `Claim` com temporalidade (`validFrom`/`validTo`), proveniência (`SUPPORTED_BY`) e controle epistêmico (`KNOWS`).
3. **Executar benchmark sintético isolado no Windows + Node 24** antes de integrar `@ladybugdb/core` ao `package.json` principal do servidor.

## Consequências

- **Positivas:** Travessia multi-salto determinística, separação formal entre fato confirmado e relato/rumor, reconstrução completa a partir do SQLite e suporte nativo embarcado a Cypher + FTS + vetores.
- **Riscos/Atenções:** Dependência nativa no Windows (Visual C++ / OpenSSL 3) e restrição de instância única de escrita por arquivo `Database` no processo Node.js.
- **Resultado da PoC no Windows (`v24.19.0`, 2026-12-30):** `@ladybugdb/core@0.24.1` instalou o binário `@ladybugdb/core-win32-x64/lbugjs.node`, mas falhou no carregamento nativo (`ERR_DLOPEN_FAILED: The specified module could not be found`), confirmando a necessidade de validar OpenSSL 3 / VC++ Redistributable no host antes de migrar o servidor principal.
