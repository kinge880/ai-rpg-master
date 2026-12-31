# ADR 001 — SQLite FTS5 + Relações Estruturadas antes de Embeddings

- **Status:** Aceito
- **Contexto:** O sistema roda localmente no Windows (Node 24 com `node:sqlite` nativo), sem serviços externos obrigatórios.
- **Decisão:** Utilizar `FTS5` (`bm25()`) nativo do `node:sqlite` combinado com expansão relacional de 1 salto (`subject`/NPCs) e orçamento de tokens no `ContextCompiler`.
- **Consequência:** Latência sub-milissegundo, zero dependências externas/Rust, 100% testável em memória e em disco. Embeddings só serão adicionados se testes futuros provarem necessidade semântica não coberta por aliases + FTS5 + relações.
