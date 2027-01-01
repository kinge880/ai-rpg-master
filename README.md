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

### Voz do narrador no próprio PC (opcional, grátis)
Com uma placa NVIDIA, abra `INSTALAR_VOZ.bat` uma vez. Ele baixa cerca de 8 GB para a pasta `voice-server` e para o cache do Hugging Face, e toca um teste no fim. Na próxima vez que o servidor iniciar, o **Cronista das Sombras** ([Qwen3-TTS](https://github.com/QwenLM/Qwen3-TTS), licença Apache 2.0) passa a narrar as cenas. Sem ele, o jogo usa as vozes da internet.

Para trocar ou desligar: **Configurações > Voz**. A janela do servidor mostra, em cada cena, quanto a voz demorou.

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

## Testes Automatizados
```powershell
npm.cmd test
```
