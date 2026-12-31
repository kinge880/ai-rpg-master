# Dev Wiki — AI RPG Master

Base de conhecimento persistente exclusiva para **engenharia e agentes programadores** (separada da memória operacional das campanhas em SQLite e da Wiki humana em `mundo/`).

- [[architecture/memory-engine]] — Fluxo do Campaign Memory Engine (`FTS5` + 1-hop + `ContextCompiler`) e Isolamento Multicampanha (Fase B).
- [[decisions/001-sqlite-fts5-over-vector-db]] — Por que SQLite FTS5 + relações estruturadas em vez de banco vetorial externo.
- [[decisions/002-knowledge-graph-ladybugdb]] — Investigação de Knowledge Graph (`@ladybugdb/core`).
- [[decisions/003-frozen-multicampaign-architecture-decisions]] — 13 decisões arquiteturais congeladas da plataforma multicampanha.
- Especificações formais em [specs/README.md](../specs/README.md) e [specs/014-multicampaign-isolation.md](../specs/014-multicampaign-isolation.md) (Fase B concluída).
