# Spec Kit (SDD) — AI RPG Master

Este diretório organiza as especificações vivas da plataforma (arquitetura híbrida **Spec-Driven Development** para o código + **LLM Wiki** em `mundo/` para a memória narrativa das campanhas).

| Spec | Domínio | Status | Testes Associados |
| :--- | :--- | :--- | :--- |
| [001-server-authority.md](./001-server-authority.md) | Autoridade do servidor, transações, combate e regras D20 Lite | Implementado | `tests/server-authority.test.ts`, `tests/regression-f01-f11.test.ts`, `tests/rules.test.ts`, `tests/combat.test.ts` |
| [002-llm-wiki-memory.md](./002-llm-wiki-memory.md) | Memória viva em Markdown (`mundo/`), ingest, query cirúrgica e lint | Implementado | `tests/wiki.test.ts`, `tests/persistence.test.ts` |
| [003-player-table-ux.md](./003-player-table-ux.md) | Rolagem inline prioritária na mesa e gerenciador único de áudio | Implementado | `tests/regression-f01-f11.test.ts`, `tests/voice.test.ts` |
| [004-admin-security.md](./004-admin-security.md) | Autenticação do painel `/admin` e proteção de segredos na rede local | Implementado | `tests/regression-f01-f11.test.ts`, `tests/multiplayer.test.ts` |
