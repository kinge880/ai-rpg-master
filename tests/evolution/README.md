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

### No Windows, com a NVIDIA

É o caso normal deste jogo. Use o PowerShell, na pasta do projeto, com o jogo atualizado. As chaves são as mesmas do jogo, do `.env` ou do painel; não precisa copiar nada, e o banco do jogo não é alterado.

```powershell
npm.cmd install
npm.cmd run build
$env:EVOLUTION_PROVIDER = "nvidia"
$env:EVOLUTION_MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b"   # o modelo do Mestre
$env:JUDGE_PROVIDER = "nvidia"
$env:JUDGE_MODEL = "nvidia/nemotron-3-ultra-550b-a55b"           # o juiz deve ser outro
npm.cmd run evolution -- --label atual --only reg-queda            # comece por uma situação
npm.cmd run evolution -- --label atual                             # depois, todas
```

Abra `tests\evolution\reports\atual.json` para ler cada cena. Para comparar com a versão anterior:

```powershell
git worktree add ..\versao-antiga 1f3fbe9
cd ..\versao-antiga; npm.cmd install; npm.cmd run build; cd -
npm.cmd run evolution -- --label antes --root ..\versao-antiga
npm.cmd run evolution:comparar -- --antes antes --depois atual --as-cegas
start tests\evolution\reports\painel.html
```

O tempo medido vai da ação até a cena publicada: os bastidores (plano, mapa, memória e sugestões) rodam depois e não contam. Na janela do servidor, cada cena escreve uma linha `[Mestre]` com o tempo, o começo e os tokens de cada etapa. `primeira frase na tela em` é quando a mesa começa a ler; o botão "Texto ao vivo", no painel, volta a esperar a conferência.

Cada situação faz de 6 a 18 pedidos à IA. O `judgeErrors` do relatório diz quando o juiz não deu nota e por quê. Se a NVIDIA limitar, o jogo troca de chave sozinho.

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

## Comparar modelos de imagem

`node tests/evolution/imagens.mjs --mesa "Título da mesa" --cenas 8,11,15 --modelos modelo-atual.safetensors,flux-2-klein-4b-fp8.safetensors` redesenha cenas já jogadas com cada modelo, numa cópia do banco, e mostra lado a lado o pedido, a imagem e o tempo.

O FLUX.2 klein 4B (Apache 2.0) aceita o retrato do herói como referência. Arquivos, dentro da pasta `models` do ComfyUI:

- `diffusion_models/flux-2-klein-4b-fp8.safetensors` (4,1 GB), de `black-forest-labs/FLUX.2-klein-4b-fp8`
- `text_encoders/qwen_3_4b_fp4_flux2.safetensors` (3,8 GB), de `Comfy-Org/flux2-klein-4B`
- `vae/flux2-vae.safetensors` (0,3 GB), de `Comfy-Org/flux2-klein-4B` (o de `flux2-dev` tem outra licença)

Para usar no jogo, escreva o nome do primeiro arquivo em **Checkpoint**, no painel.
