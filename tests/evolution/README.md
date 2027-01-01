# Evolution Loop do Mestre

Mede se o Mestre está ficando melhor de uma versão para outra, com IA de verdade. Fica por cima do Gauntlet e do `npm test`, que continuam provando as regras.

O loop **não muda código nem prompt sozinho**. Ele aponta a falha; uma pessoa revisa a correção.

## Como rodar

1. Diga qual IA mestra e qual IA julga. Devem ser modelos diferentes.

   ```bash
   # Qualquer servidor compatível com OpenAI: NVIDIA, LM Studio, Ollama, llama.cpp...
   export EVOLUTION_BASE_URL=https://integrate.api.nvidia.com/v1 EVOLUTION_MODEL=nome-do-modelo EVOLUTION_API_KEY=...
   # Ou um provedor do jogo, com a chave que já está no .env
   export JUDGE_PROVIDER=gemini JUDGE_MODEL=nome-do-modelo
   ```

2. Jogue as situações nas duas versões. `--root` aponta para a pasta da versão antiga já compilada (por exemplo, um `git worktree`).

   ```bash
   npm run build
   npm run evolution -- --label antes --root ../versao-antiga
   npm run evolution -- --label atual --seeds 3
   npm run evolution:comparar -- --antes antes --depois atual --as-cegas
   ```

A comparação gera `reports/painel.html` e termina com erro quando a versão nova tem mais falhas graves.
Opções: `--only npc,age-porta` joga só um assunto ou situação; `--sem-juiz` deixa as notas para depois.
`npm run evolution:reavaliar -- --label antes` confere de novo textos já gravados, sem gastar IA.

## O que conta

- **Obrigatório** (`evaluators/deterministic.ts` e o `expect` de cada situação): segredo contado, decisão tomada pelo jogador, ficha errada, bastidor no texto. Nota alta não compensa nenhum deles.
- **Nota de 0 a 5** (`evaluators/judges.ts`): narrativa, NPCs, memória e agência, um juiz para cada assunto.
- **Às cegas**: o juiz vê as duas versões sem saber qual é qual, nas duas ordens. Se ele muda de ideia com a ordem, é empate.

Quem confere é sempre o avaliador da versão atual, também sobre os textos antigos.

## Quando aparece uma falha

1. Copie a frase real para `datasets/golden-scenarios.json` (ou o caso de intenção para `regression-cases.json`) e veja `npx vitest run tests/evolution.test.ts` falhar.
2. Corrija a causa: contexto, memória, intenção, regra ou prompt. Mais uma linha no prompt é a última opção.
3. Jogue de novo a situação com várias sementes e compare.

Inclua também a cena boa que foi barrada por engano, com `"erro": null`.

## Memória

`datasets/memory-recall.json` mede Recall@K e Precision@K em campanhas de 50, 100, 300 e 1.000 acontecimentos. As perguntas em `reserva` não devem orientar ajustes: servem para saber se a melhora vale fora dos exemplos conhecidos.

## Notas de pessoas

Coloque em `datasets/human-reviews.json`. A comparação mostra a distância média entre o juiz e as pessoas; se for grande, não confie na nota do juiz.
