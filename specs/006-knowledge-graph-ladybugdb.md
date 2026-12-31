# Spec 006 — Campaign Knowledge Graph & GraphRAG com LadybugDB

**Status:** Aprovado para Prova de Conceito & Benchmark (`@ladybugdb/core`)  
**Data:** 2026-12-30  
**Relacionado:** [Spec 005 — Campaign Memory Engine](./005-campaign-memory-engine.md) · [ADR 002](../dev-wiki/decisions/002-knowledge-graph-ladybugdb.md)

---

## 1. Motivação

O **Campaign Memory Engine** atual (`SQLite FTS5 + memórias estruturadas + expansão relacional 1-hop`) resolve recuperação lexical, isolamento de campanha, proveniência básica (`source_event_ids`), validade temporal (`valid_to` / `supersedes_id`) e privacidade por audiência no SQL antes do `LIMIT`.

Contudo, em campanhas longas (centenas de sessões), cadeias multi-salto como:

`Chave dos Três Corvos` —[`ENTREGUE_POR`]→ `Ferreiro Borin` —[`MENCIONA_MARCA_EM`]→ `Torre Abandonada` —[`PERTENCEU_A`]→ `Antiga Facção` —[`UTILIZAVA`]→ `Passagens Subterrâneas`

exigem travessia de grafo explícita com **Claims** (afirmações) temporais e epistêmicas, combinando **FTS + Busca Vetorial + Travessia de Grafo (GraphRAG híbrido)**.

---

## 2. Arquitetura Alvo (Separação de Responsabilidades)

| Camada | Tecnologia | Responsabilidade |
|---|---|---|
| **Game State Engine** | **SQLite (`node:sqlite`)** | Fonte da verdade transacional: PV, PE, inventário, combate, ouro, XP, autenticação e log imutável de `events`. |
| **Transactional Outbox** | **SQLite** | Registra eventos oficiais confirmados atomicamente na mesma transação do estado oficial. |
| **Campaign Knowledge Graph** | **LadybugDB (`@ladybugdb/core`)** | Projeção relacional reconstruível por campanha: entidades, afirmações (`Claim`), evidências, validade temporal e conhecimento epistêmico (`KNOWS`). |
| **Hybrid Memory Retriever** | **LadybugDB + FTS + Vetor + Grafo** | Recupera candidatos por FTS + similaridade semântica e expande caminhos de 1 a 4 saltos com filtros temporais e de audiência. |
| **Context Compiler** | **TypeScript (`server/src/memory/`)** | Ranqueamento, proveniência, orçamento total de tokens (incluindo `GM_TOOLS`) e auditoria real de privacidade. |
| **LLM Wiki (Dev)** | **Markdown (`dev-wiki/`)** | Base de conhecimento de engenharia do projeto (separada da memória de campanha). |

> **Princípio de Segurança:** O grafo **não** é a fonte da verdade do jogo. É uma projeção derivada e idempotente dos eventos confirmados do SQLite, podendo ser reconstruída integralmente a partir do SQLite a qualquer momento.

---

## 3. Esquema Conceitual do Grafo (Property Graph / Cypher)

### Nós Principais
- `Character(id, campaignId, name, archetype)`
- `NPC(id, campaignId, name, role, status)`
- `Item(id, campaignId, name, category)`
- `Location(id, campaignId, name, type)`
- `Faction(id, campaignId, name)`
- `Quest(id, campaignId, title, status)`
- `Event(id, campaignId, type, visibility, targetPlayerId, createdAt)`
- `Claim(id, campaignId, summary, status, visibility, confidence, validFrom, validTo, sessionNumber)`
  - `status`: `'confirmed' | 'reported' | 'rumor' | 'belief' | 'hypothesis'`

### Relações Principais
- `(:Character|:NPC)-[:SUBJECT_OF]->(:Claim)`
- `(:Claim)-[:OBJECT_OF]->(:Entity)`
- `(:Claim)-[:SUPPORTED_BY]->(:Event)`
- `(:Claim)-[:ASSERTED_BY]->(:NPC|:Character)`
- `(:Claim)-[:SUPERSEDES]->(:Claim)`
- `(:Character)-[:KNOWS { acquiredAt, sourceEventId, confidence }]->(:Claim)`
- `(:Entity)-[:LOCATED_IN]->(:Location)`
- `(:Character)-[:OWNS]->(:Item)`
- `(:Item)-[:DELIVERED_BY]->(:NPC)`
- `(:Location)-[:BELONGED_TO]->(:Faction)`
- `(:Faction)-[:USES]->(:Location)`
- `(:Faction)-[:HOSTILE_TO]->(:Faction)`
- `(:Quest)-[:DEPENDS_ON]->(:Event)`

---

## 4. Restrições Operacionais (Windows & Concorrência)

1. **Instância Única de Escrita:** O LadybugDB permite um único objeto `Database` em modo de escrita por arquivo no processo Node.js, suportando múltiplas conexões concorrentes sobre esse mesmo `Database`.
2. **Escalabilidade Futura:** Caso o AI RPG Master passe a rodar múltiplos processos escritores distribuídos, o acesso ao grafo deve ser encapsulado atrás de um serviço dedicado.
3. **Dependências Nativas no Windows:** Validar compatibilidade nativa de `@ladybugdb/core` (Visual C++ Runtime / OpenSSL 3) antes de acoplar ao servidor principal.

---

## 5. Plano de Migração Incremental (10 Etapas)

1. Instalar e validar `@ladybugdb/core` no Windows + Node 24 com benchmark sintético.
2. Formalizar esquema Cypher de entidades, `Claim` e arestas temporais/epistêmicas.
3. Criar projetor idempotente `SQLite Outbox → LadybugDB`.
4. Importar eventos e memórias existentes.
5. Implementar busca híbrida (FTS + vetor seletivo em memórias narrativas + travessia de grafo).
6. Conectar o recuperador híbrido ao `ContextCompiler`.
7. Garantir isolamento estrito por `campaignId` e por personagem (`KNOWS` / `visibility`).
8. Comparar FTS5 vs GraphRAG em suíte de contrato e campanhas sintéticas longas.
9. Migrar o caminho principal de recuperação para o grafo.
10. Manter FTS5 apenas como fallback de comparação até estabilização completa.

---

## 6. Critérios de Aprovação & Métricas

| Métrica | Meta |
|---|---|
| `Recall@K` (cadeias 2–4 saltos) | >= 95% sem depender dos últimos 14 eventos |
| `Precision@K` | Maximizada com limite de profundidade (1–4 saltos) |
| Vazamento entre jogadores / campanhas | **0** |
| Informações temporalmente obsoletas (`valid_to != null`) | Nunca apresentadas como estado atual |
| Reconstrução completa a partir do SQLite | 100% determinística e idempotente |
| Latência de recuperação (`p50`, `p95`, `p99`) | Medida em benchmark sintético antes da adoção |

---

## 7. Resultado da Prova de Conceito no Windows + Node 24 (2026-12-30)

- **Pacote testado em sandbox isolado:** `@ladybugdb/core@0.24.1` (Node `v24.19.0`, `win32 x64`).
- **Observação 1 (`allow-scripts`):** O `npm install` exige aprovação/execução explícita de `node install.js` para copiar `@ladybugdb/core-win32-x64/lbugjs.node` para `@ladybugdb/core/lbugjs.node`.
- **Observação 2 (`ERR_DLOPEN_FAILED`):** Ao executar `process.dlopen(.../lbugjs.node)`, o Node 24 no ambiente Windows atual retornou `Error: The specified module could not be found` (`ERR_DLOPEN_FAILED`), confirmando a dependência de DLLs nativas no `PATH` do Windows (OpenSSL 3 / Visual C++ Redistributable ou ABI Node 24).
- **Decisão operacional:** Manter o **Campaign Memory Engine (`SQLite FTS5` + filtro pré-`LIMIT` + expansão relacional)** ativo em produção no Windows enquanto o ambiente nativo (OpenSSL 3 / VC++ / versão compatível de Node) é validado antes de acoplar `@ladybugdb/core` ao `package.json` do servidor.
