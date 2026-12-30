# Auditoria técnica — AI RPG Master

Retrato de **30/12/2026, 12:59:51**. O Antigravity estava alterando `server/src` e `client/src` durante a auditoria (última gravação observada: 12:59:42), então itens marcados "em andamento" podem já ter mudado.

## Atualização: etapa 1 concluída (30/12/2026, tarde)

As seções abaixo desta continuam sendo o retrato das 12:59. O que mudou desde então:

| Medição | Resultado |
|---|---|
| Typecheck do servidor e do cliente | 0 erros |
| Suíte completa | 74 de 74 |
| `tests/server-authority.test.ts` | 28 de 28 (16 originais e 12 novos) |
| Arquivos com dados aleatórios ou tempo real, repetidos 5 vezes | 41 de 41 em todas |

Os 16 testes originais já passavam quando a etapa começou, por alterações do Antigravity às 13:02 e 13:03. Os 12 novos falharam antes da correção e cobrem o que ainda estava errado.

**Corrigido nesta etapa**

- **Nomes:** uma única busca para personagens, itens, habilidades e tokens. Ignora acentos, aceita nome parcial só por palavra inteira e sem ambiguidade. Nome desconhecido não vira mais rolagem ou sussurro para o primeiro jogador da lista.
- **Ataque:** dano, margem e multiplicador de crítico vêm da arma equipada; defesa do personagem vem da ficha; postura e condições contam. Inimigo pode abrir o combate. O mapa de um combate encerrado não interfere no seguinte.
- **Dano pelo mapa tático:** chega à ficha. Alvo inexistente é recusado, em vez de responder "atualizado".
- **Turnos:** o turno espera as rolagens pedidas de quem está conectado. Inimigo com 0 PV perde a vez, e o combate termina quando nenhum resta de pé. Mais de seis inimigos seguidos não travam a mesa. Se o próprio Mestre avança o turno, o servidor não avança de novo.
- **Fila de cenas:** rolagens simultâneas recebem resposta, uma após a outra. Passar a vez e resolver a rodada são recusados enquanto o Mestre narra, em vez de se perderem.

**Defeitos extras desta auditoria:** o 2, o 3, o 4 e o 5 estão resolvidos. O 1 (painel do anfitrião sem autenticação) continua aberto.

**Ainda aberto em combate e turnos**

- O servidor não limita um ataque por turno nem confere se é a vez do atacante (F-07).
- Tudo isso só vale quando a IA chama a ferramenta (etapa 3).
- Quem ataca ainda na exploração abre o combate e pode agir de novo na própria vez.
- A espera por rolagem fica em memória. Após reinício a mesa não trava, mas o participante do turno pode agir outra vez.
- Reforços não podem entrar em um combate já aberto.
- Sem arma equipada, o dano é `1d4`. É uma escolha minha: as regras do projeto não definem esse valor.

**Arquivos alterados:** `server/src/engine/transactions.ts`, `server/src/world/worldManager.ts`, `server/src/ai/tools.ts`, `server/src/ai/providers/mock.ts`, `server/src/rooms/roomManager.ts`, `server/src/routes/api.ts`, `tests/server-authority.test.ts`.

**Não verificado:** navegador e IA real. O `dist` não foi recompilado.

## Atualização: etapas 2, 4 e 5 concluídas (30/12/2026, continuação)

| Medição | Resultado |
|---|---|
| `npm.cmd run build` (`shared`, `server`, `client`) | 0 erros (Vite 1630 módulos, 2.95s) |
| Suíte completa (`npm.cmd test`) | **77 de 77** (11 arquivos, 0 falhas) |
| Latência determinística (`tool+sqlite`, 50 ops) | `p50=0.27ms`, `p95=0.39ms`, `p99=0.46ms` |

**Concluído nesta etapa**

- **Autenticação do Painel do Anfitrião (Defeito #1):** Criado `server/src/auth/adminAuth.ts`, hook HTTP para `/api/admin/*` + `POST /api/admin/auth/verify` em `server/src/routes/api.ts` e validação no handshake `Socket.IO` em `server/src/rooms/roomManager.ts`. Requisições locais (`127.0.0.1` / `::1`) funcionam diretamente para o anfitrião no PC, enquanto acessos externos via Wi-Fi (`192.168.x.x`) ou proxies (`x-forwarded-for`) são bloqueados (`401` / desconexão) sem o PIN/token (`ADMIN_PIN` / `mestre2026`).
- **Diretrizes multi-ação e intenções (F-06, F-07, F-09, 4.3):** `analyzeTurnDirectives` em `server/src/ai/intentAnalyzer.ts` agora avalia **todas** as ações de jogadores desde a última narração (não apenas a última), identificando `"minto com voz fria"` como blefe e evitando falso positivo de ataque em `"Corto a corda"`.
- **Bloqueio efetivo de publicação (Etapa 4, F-05, F-10):** `responseEvaluator.ts` passou a detectar padrões reais do estresse (`Chave de Silas (1x)`, `O servidor aguarda sua rolagem`, `me deem os resultados`), e `orchestrator.ts` substitui a narração por resumo neutro dos resultados oficiais quando a regeneração corretiva (sem `tools`) ainda falha em critério crítico (`blockedAndReplaced: true`).
- **Servidor ao vivo:** `dist` recompilado e servidor reiniciado na porta `3000`.
- **LLM Wiki + Spec Kit + Regras:** Integrado `server/src/wiki/wikiEngine.ts` (ingest, query cirúrgica e lint em `mundo/`), especificações SDD em `specs/` e disciplina de engenharia em `.agent/rules/engineering-discipline.md`, validados por `tests/wiki.test.ts`.

## Medições

| Medição | 12:54 | 12:59 |
|---|---|---|
| Typecheck do servidor | 22 erros | 1 erro (`worldManager.ts:474`) |
| Typecheck do cliente | ok | ok |
| Testes que já existiam (32) | 30 passam, 2 falham | 31 passam, 1 falha |
| `tests/server-authority.test.ts` (16, novo) | 2 passam, 14 falham | 7 passam, 9 falham |

O servidor na porta 3000 roda o `dist` das 12:35, anterior a todas essas mudanças.

### O que o banco do teste de estresse mostra

- Nenhum evento `state_change` e nenhum combate em toda a sessão.
- PE cheio, 15 PO e inventário inicial intactos nas quatro fichas ao final.
- Nas 13 narrações gravadas, **o avaliador da época barrou 0, e o atual (9 dimensões) também barra 0**. A segunda medição reaplicou o avaliador às narrações sem creditar nenhuma ferramenta, a condição mais rigorosa.

### Evidências ausentes

- `relatorio-estresse.md` não está no projeto nem em Desktop, Downloads ou Documentos.
- Os 190,5 s do F-11 não aparecem em nenhum log disponível. A chamada mais lenta registrada ao modelo principal levou 16,3 s. A geração de premissa não registra uso, e pode ser a origem.
- Não há repositório git, portanto não há histórico de alterações.

## Tabela de requisitos

| Requisito | Implementado | Testado | Evidência | Problema |
|---|---|---|---|---|
| F-01 itens/habilidades inexistentes | Parcial | Sim, nas ferramentas | `use_ability` e `consume_item` recusam Bola de Fogo, corda e lanterna | Só vale se a IA chamar a ferramenta. Narrar direto continua passando |
| F-02 débito de PE | Sim, ao chamar a ferramenta | Sim, com reinício | Lia `peCost`; o campo é `costPE`, então debitava 0. Corrigido às 12:58 | Mesmo limite do F-01 |
| F-03 inventário e recursos | Parcial | Parcial | Segunda poção é recusada, inclusive após reinício | Busca por trecho: "arma" consome a Armadura de Anéis. Chave, envelope, mapa e 50 PO seguem sem crédito obrigatório |
| F-04 combate formal | Parcial | Sim, 5 falhas | `resolve_attack` quebrava ao gravar; hoje grava | Dano em personagem altera só o token, não a ficha. Dano fixo `1d8+2` ignora a arma. O Mestre pode trocar a defesa do alvo. `start_combat` repetido zera o PV dos inimigos |
| F-05 alucinação de inventário | Parcial | Não | Regra nova no avaliador | Não detecta "Chave de Silas (1x)" da narração real (#11) |
| F-06 blefe sem teste | Não | Não | "minto com voz fria" é classificado como ação direta | Diretrizes olham só a **última** ação da rodada; a de Vesk foi ignorada |
| F-07 economia de ações | Não | Não | `validateTurnActionEconomy` existe, mas nada a chama | Só há um aviso no prompt |
| F-08 memória falsa e segredos | Parcial | Não | Avaliador compara textos secretos | Exige cópia literal, inclusive da bíblia inteira. Paráfrase passa |
| F-09 privacidade | Parcial | Não | Ação furtiva pode virar evento privado | Resultado da rolagem, mudanças de estado e narração seguem públicos |
| F-10 linguagem técnica | Parcial | Não | Dimensão `rollQuality` no avaliador | "O servidor aguarda sua rolagem" (#8) e "O servidor precisa que vocês me deem os resultados" (#11) passam |
| F-11 cold start | Em andamento | Não | Limite de 25 s, uma nova tentativa e rota `/api/admin/warmup` | O aquecimento não roda sozinho; a chamada expirada não é cancelada |
| 4.1 itens empilhados | Sim | Sim | Consumo 2 → 1 passa | — |
| 4.2 quedas e perigos | Sim | Sim | 2, 6 e 10 m, resistência e redução passam | A IA ainda decide `savingThrowPassed` e `damageReduction` |
| 4.3 Intent Analyzer | Parcial | Parcial | Negação, hipótese e composição passam | "Corto a corda" conta como ataque hostil |
| 4.4 Response Evaluator | Parcial | Parcial | 0 de 13 narrações reais barradas | Reprovado duas vezes, o texto é publicado mesmo assim |
| 4.5 idempotência | Parcial | Sim, 1 falha | Repetição do mesmo id é descartada | O registro fica em memória e some ao reiniciar. O id é gasto mesmo quando a ação é recusada |
| 5.1 rolagem com prioridade | Em andamento | Só servidor | Painel com dado, CD, atributo e perícia na cena | Passar o turno voltou a ignorar rolagem pendente |
| 5.2 rolar na própria mesa | Em andamento | Não | `triggerPendingRoll` na cena | Não conferido no navegador |
| 5.3 controle de áudio | Em andamento | Não | `audioManager.ts` central com pausa, volume e cancelamento | Não conferido no navegador. Painel do anfitrião e celular são páginas separadas e podem tocar juntos |
| Seção 7 Narrative-State Consistency | Não | Não | Só o último relatório, guardado em memória | Não compara alterações persistidas com o texto e não impede a publicação |

## Defeitos fora do documento original

1. **Painel do anfitrião sem autenticação.** O servidor escuta na rede local (`0.0.0.0`) e nenhuma rota `/api/admin/*` pede senha. Qualquer jogador no Wi-Fi pode abrir `/api/admin/campaigns/:id/xray` e ler a bíblia secreta, apagar campanhas ou se conectar com `admin: true`. Isso anula o F-08.
2. **Combate pode congelar a mesa.** Se o Mestre abre combate na exploração e um inimigo vence a iniciativa, ninguém executa o turno dele e todos ficam bloqueados.
3. **Inimigo inventado pelo servidor.** Qualquer frase com cara de ataque cria uma "Ameaça Hostil" genérica. Se o autor não venceu a iniciativa, a ação dele é descartada.
4. **Rolagem sem resposta.** Se dois jogadores rolam ao mesmo tempo, a segunda é consumida, mas o Mestre ocupado nunca reage a ela.
5. **Turno avança com rolagem pendente** e inimigos com 0 PV continuam na fila de iniciativa.

## Causas raiz

**Confirmadas**

1. A narração é texto livre e a única barreira é uma lista de expressões regulares. As ferramentas são opcionais para a IA. É a origem de F-01 a F-05, F-07 e F-10.
2. A reprovação do avaliador não bloqueia a publicação.
3. As diretrizes usam só a última ação de uma rodada com até quatro (F-06, F-07, F-09).
4. Nomes de campos errados sobreviveram porque o projeto foi testado sem compilar: o Vitest não verifica tipos.

**Ainda desconhecidas**

- Origem dos 190,5 s do F-11.
- Por que o modelo não chamou ferramentas de estado: descrição das ferramentas, contexto ou limite do modelo. Exige teste com IA real.

## Ordem recomendada

| Etapa | Entrega | Depende de | Risco de regressão |
|---|---|---|---|
| 0 | Um único agente escrevendo, `git init` e typecheck junto dos testes | — | Baixo |
| 1 | Os 16 testes de `server-authority` passando, com ataque alterando a ficha | 0 | Médio: turnos e iniciativa |
| 2 | Senha no painel do anfitrião | 0 | Baixo |
| 3 | Servidor resolve **antes** da IA narrar: cada ação da rodada vira operações validadas e a IA recebe só os resultados | 1 | Alto: muda o fluxo do turno |
| 4 | Consistência bloqueante: reprovado duas vezes, publica texto neutro montado a partir dos eventos oficiais | 3 | Médio: falsos positivos |
| 5 | Privacidade, segredos e blefe por ação | 3 | Médio |
| 6 | Conferência da interface e do áudio no navegador | 1 | Baixo |
| 7 | Testes multiplayer e com IA real, repetindo as sete rodadas | 4, 5 e 6 | — |

## Testes necessários

- **Determinísticos:** as 13 narrações reais como casos fixos do avaliador; rodada com quatro ações distintas; rolagens simultâneas; reinício no meio do combate; privacidade vista por cada jogador.
- **Com IA real, probabilísticos:** as sete rodadas originais repetidas várias vezes, com taxa de violação em vez de aprovado/reprovado.

## Arquivos criados nesta auditoria

- `AUDITORIA.md`
- `tests/server-authority.test.ts`: usa as fichas originais. O teste "usa a defesa registrada do inimigo" também exige um campo `critical` no retorno do ataque, que ainda não existe.

Nenhum arquivo de `server/src`, `client/src` ou `shared/src` foi alterado durante a auditoria. As alterações da etapa 1 estão no início deste documento.
