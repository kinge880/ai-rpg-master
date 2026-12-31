# Dev Wiki — AI RPG Master

Base de conhecimento persistente exclusiva para **engenharia e agentes programadores** (separada da memória operacional das campanhas em SQLite e da Wiki humana em `mundo/`).

- [[architecture/memory-engine]] — Fluxo do Campaign Memory Engine (`FTS5` + 1-hop + `ContextCompiler`).
- [[decisions/001-sqlite-fts5-over-vector-db]] — Por que SQLite FTS5 + relações estruturadas em vez de banco vetorial externo.
- Especificações formais em [specs/README.md](../specs/README.md).
