# AI RPG MASTER — Plataforma de RPG de Mesa com Mestre de IA Autônomo

Plataforma local-first e multiplayer presencial para jogar RPG de mesa com até 4 jogadores usando celulares (Android e iPhone) conectados ao servidor no seu PC Windows, com o sistema **Crônicas d20 Lite**.

## Arquitetura Híbrida
1. **Mestre Narrativo (IA):** Conduz a história com **Iniciativa Narrativa** (planejamento secreto de ameaças, mentiras de NPCs e relógios de perigo), interpreta NPCs e usa ferramentas validadas.
2. **Motor de Regras (`Crônicas d20 Lite`):** 100% determinístico no servidor (dados via `crypto.randomInt`, 4 graus de sucesso, defesa, combate por turnos e evolução).
3. **Gerenciador do Mundo & Memória Estruturada:** Persiste NPCs (`knows`, `wants`, `hiddenAgenda`), mapas, fichas, diário e segredos de forma independente do provedor de IA — você pode trocar entre **Gemini**, **OpenAI**, **Claude** ou **Mock** a qualquer momento sem perder o contexto.
4. **Servidor Central:** Fastify + Socket.IO + SQLite nativo (`node:sqlite`, salvo em `data/rpg.db`).

## Instalação e Execução (Windows)

```powershell
# 1. Instalar dependências
npm.cmd install

# 2. Compilar shared, server e client
npm.cmd run build

# 3. Iniciar o servidor
npm.cmd start
```

### Memória por sentido (opcional, grátis)
Abra `INSTALAR_MEMORIA.bat` uma vez. Ele baixa cerca de 800 MB para a pasta `memory-model` (modelo [multilingual-e5-base](https://huggingface.co/intfloat/multilingual-e5-base), licença MIT). O Mestre passa a achar lembranças antigas mesmo quando a pergunta usa outras palavras. Roda no processador, sem chave nem pedidos à IA, e usa cerca de 700 MB de memória. Para desligar, apague a pasta `memory-model/modelo`.

### Voz do narrador no próprio PC (opcional, grátis)
> **Desativada por enquanto.** O jogo não gera voz. Para religar, mude `voiceNarration.enabled` para `true` em `shared/src/narrators.ts` e compile de novo.

Com uma placa NVIDIA, abra `INSTALAR_VOZ.bat` uma vez. Ele baixa cerca de 8 GB para a pasta `voice-server` e para o cache do Hugging Face, e toca um teste no fim. Na próxima vez que o servidor iniciar, o **Cronista das Sombras** ([Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS), licença Apache 2.0) passa a narrar as cenas. Sem ele, o jogo usa as vozes da internet.

Para trocar ou desligar: **Configurações > Voz**. A janela do servidor mostra, em cada cena, quanto a voz demorou.

### Jogar com amigos de fora de casa (opcional, grátis)
Abra `INSTALAR_ACESSO_EXTERNO.bat` uma vez para instalar o [cloudflared](https://github.com/cloudflare/cloudflared) (Apache 2.0). Depois, no painel do anfitrião, abra a mesa e use **Jogar de fora de casa > Criar link**.

- O link é temporário e muda a cada vez. Desligar no painel ou fechar o servidor cancela o convite.
- Só entra quem tem o link, e o painel do anfitrião não abre por ele, nem com o PIN.
- O tráfego passa pela rede da Cloudflare, em um serviço gratuito sem garantia de disponibilidade.

### PIN do anfitrião
No próprio computador do servidor o painel abre direto. Em qualquer outro aparelho ele pede um PIN, que o jogo sorteia na primeira vez e mostra na janela do servidor e em **Configurar**. Para escolher o seu, preencha `ADMIN_PIN` no arquivo `.env`. Dez PINs errados seguidos bloqueiam o aparelho por dez minutos.

### Liberar Firewall do Windows (para os celulares acessarem no Wi-Fi)
Execute o PowerShell como Administrador e rode:
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\open-firewall.ps1
```

## Como Jogar na Sessão (31/12/2026)
1. Inicie o servidor (`npm.cmd start`).
2. Abra no navegador do PC: `http://localhost:3000/admin`.
3. Em **Configurações**, cole sua chave de API (**Google Gemini**, **OpenAI** ou **Anthropic Claude**) ou use o modo **MOCK** para testar sem custo.
4. Crie uma mesa (ou abra uma existente). Um **QR Code** e o código de 4 letras aparecerão na tela.
5. Os 4 jogadores escaneiam o QR Code pelo celular (no mesmo Wi-Fi) e entram na sala.
6. Para escolher, criar e jogar histórias (sozinho ou com amigos), abra `http://localhost:3000/`. Cada história pode ser jogada como RPG, com dados, ou como história, só com escolhas.
7. Quem nunca jogou pode começar por `http://localhost:3000/como-jogar`. Heróis, favoritas e conquistas ficam em **Perfil**, guardados só naquele aparelho.

8. Em **Criar**, dá para importar uma aventura em PDF ou texto, ou uma história baixada de outro computador. O PDF é lido no seu PC; o texto vai para a IA configurada.
9. Ao encerrar a história, o Mestre escreve o epílogo. O livro da campanha em PDF fica em **Ajustes**, no celular, e no painel.

## Guardar e recuperar uma mesa
No painel, em **Mesas**, **Backup** baixa a mesa inteira e **Abrir backup** a traz de volta, mesmo depois de excluída. Abrir um backup nunca escreve por cima de uma mesa. O arquivo leva os segredos da história e o acesso dos celulares, então guarde só com você. As imagens ficam na pasta `data/media` deste computador e não vão no arquivo.

## Testes Automatizados
```powershell
npm.cmd test
```
`npm.cmd run test:telas` abre as telas no Chrome, depois de `npm.cmd run build`. O GitHub roda tudo isso em cada pull request.

### Como qualquer ação vira regra
O código não guarda listas de situações. A cada rodada, uma IA curta (o árbitro, `server/src/ai/arbiter.ts`) lê o que cada jogador fez e diz o que aquilo causa no corpo, no bolso e na mochila, ou quem resiste. Tudo que muda numa ficha passa por uma única porta, `applyConsequences` (`server/src/engine/consequences.ts`): ela confere, rola o que faltar e grava tudo junto, ou recusa tudo. Depois, outra leitura confronta a narração com as fichas. Situação nova não pede código novo; só um tipo novo de coisa na ficha pede.

### Qualidade do Mestre com IA de verdade
O Evolution Loop joga situações completas com uma IA real, confere regras e segredos, dá notas com outra IA e compara duas versões. Veja [tests/evolution/README.md](tests/evolution/README.md). Na aba **Bastidores** do painel, **Como cada cena foi feita** mostra por que cada cena saiu, foi corrigida ou foi barrada.
