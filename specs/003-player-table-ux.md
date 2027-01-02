# Spec 003 — Experiência da Mesa do Jogador & Áudio Centralizado

## Requisitos
1. **Rolagem inline obrigatória:** Quando houver `pendingRoll` para o jogador, a mesa exibe o card prioritário com dado, atributo, perícia, CD e bônus calculado pelo servidor, rolando diretamente na cena sem trocar para a aba `dice`.
2. **Trava de fluxo:** Sugestões clicáveis somem e o campo de texto livre fica bloqueado enquanto houver rolagem obrigatória pendente ou quando não for o turno do jogador em combate.
3. **Áudio único (`AudioPlaybackManager`):** Singleton em `client/src/audio/audioManager.ts` com token de geração que cancela reproduções/requisições obsoletas, impedindo duas narrações simultâneas, com controles de `Pausar`, `Continuar`, `Parar` e volume.
4. **Ilustração fiel (`server/src/media/sceneIllustrator.ts`):** O pedido abre com o enquadramento e a ação, e só depois traz pessoas, lugar e estilo. Lugar e presentes vêm de `whereabouts.ts`. A aparência da ficha é descrita por inteiro uma vez, vale para o retrato e para todas as cenas, e é refeita se a ficha mudar. Nomes próprios nunca vão ao modelo de imagem. A semente muda a cada cena. Com o FLUX.2 klein no ComfyUI, os retratos desenhados para a ficha atual vão como referência. Imagem que fica pronta depois de uma nova narração é descartada. Ações secretas nunca geram imagem.
