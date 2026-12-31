# ADR 003 — Decisões Arquiteturais Encerradas da Plataforma Multicampanha

**Status:** Aprovado e Congelado (2026-12-30)  
**Referência:** [AUDITORIA_ARQUITETURA_MULTICAMPANHA.md](../../AUDITORIA_ARQUITETURA_MULTICAMPANHA.md)

Para impedir retrabalho ou reabertura de questões já resolvidas entre sessões e agentes, as 13 decisões abaixo são **normativas e encerradas**:

| Questão | Decisão Final |
|---|---|
| SQLite ou Grafo como autoridade? | **SQLite** (SSOT transacional e canônico) |
| Grafo obrigatório? | **Sim**, como arquitetura e projeção |
| LadybugDB obrigatório? | **Não** (condicionado a benchmark e estabilidade nativa) |
| LLM Wiki para campanhas? | **Não** como memória operacional |
| LLM Wiki para desenvolvimento? | **Sim** (`dev-wiki/`) |
| W0–W5 como enum único? | **Não** (dimensões ortogonais) |
| Memória privada por jogador? | **Sim** (isolada por audiência e destinatário autenticado) |
| Segredos enviados integralmente ao narrador público? | **Não** (`GM Internal Context -> DisclosurePlan -> Narration Context`) |
| Histórico sobrescrito por resumos? | **Nunca** (bitemporalidade + preservação de fontes) |
| LLM pode executar regras? | **Não**, somente solicitar ações |
| Campanhas compartilham memória? | **Nunca** |
| Backup criado equivale a backup validado? | **Não** (`WORKING_HEAD` ≠ `VERIFIED_S0` restaurado) |
| Outbox pode alterar estado oficial? | **Não** (apenas projeção idempotente) |
