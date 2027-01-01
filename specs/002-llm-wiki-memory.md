# Spec 002 — LLM Wiki (Memória Viva da Campanha)

## Objetivo
Substituir o envio de histórico bruto no prompt por uma Wiki Markdown viva em `mundo/`, mantida pelo `WikiEngine` (`server/src/wiki/wikiEngine.ts`), com **Ingest**, **Query Cirúrgica** e **Lint**.

## Estrutura em Disco (`mundo/`)
- `mundo/regras/`: Compêndio completo do **D20 Simplificado Ver. 1.0 (OGL 20)** compilado em 10 arquivos:
  - `INDEX.md`
  - `01_Criacao_de_Ficha_e_Evolucao.md`
  - `02_Racas.md`
  - `03_Pericias_e_Testes.md`
  - `04_Aptidoes.md`
  - `05_Talentos_Combate_Especialista_Pilotagem_Ocultismo.md`
  - `06_Magias_e_Talentos_Magicos.md`
  - `07_Equipamentos_Armas_Armaduras_Servicos.md`
  - `08_Combate_e_Acoes.md`
  - `09_Vida_Condicoes_Perigos_e_Morte.md`
- `mundo/campanhas/<campaignId>/`:
  - `index.md` — catálogo interligado com `[[WikiLinks]]`
  - `Personagens/*.md` — fichas sincronizadas do SQLite
  - `NPCs/*.md` — papel, status (`alive`/`dead`/`missing`), atitude, sabe, deseja, agenda secreta
  - `Locais/*.md` — nós do mapa, rotas `[[Locais/...]]` e NPCs presentes
  - `Sessoes/Resumo_Atual.md` — cena, objetivos, resumos e eventos recentes
  - `Segredos/Plano_do_Mestre.md` — bíblia secreta e ameaças ocultas
  - `log.md` — histórico cronológico append-only

## Operações
- **Ingest (`syncCampaign`):** executado ao iniciar o servidor para campanhas existentes, ao fim de cada turno do Mestre (`orchestrator.ts`) e via `POST /api/admin/campaigns/:id/wiki/sync`.
- **Query Cirúrgica (`buildSurgicalContext`):** injeta `index.md` + apenas os locais/NPCs ligados à cena e ações recentes + regras aplicáveis ao estado atual (`Combate.md` ou `Condicoes_e_Morte.md`).
- **Lint (`lintCampaign`):** detecta NPC morto citado em ameaças ativas (`DEAD_NPC_IN_ACTIVE_THREAT`), links quebrados (`BROKEN_WIKILINK`) e dessincronização com o SQLite.

## Turno do Mestre
- **Contexto:** inclui quem é cada personagem (história, personalidade, aparência, atributos e perícias), o relógio de perigo e as consequências pendentes. Limite padrão de 9.000 tokens.
- **Ações secretas:** cada uma vira um turno privado do autor (`runGMTurn` -> `runTurnFor`); fichas, testes e narração desse turno só chegam a ele. O turno público roda sem a ação secreta.
- **Rodada em grupo:** toda ação pública da rodada é listada ao Mestre, e a narração que ignora alguém é refeita uma vez.
- **Relógio de perigo:** avança 1 a cada 2 rodadas do grupo; cheio, o perigo acontece na rodada seguinte, uma única vez.
- **Modo de jogo:** `campaign.playMode` (`rpg` ou `story`, em `campaign_settings`). Em `story`, não há dados nem combate por turnos, e a ficha continua sendo registrada.
