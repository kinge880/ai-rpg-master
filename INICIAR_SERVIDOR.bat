@echo off
title AI RPG MASTER - Servidor Local
cd /d "%~dp0"
if exist ".env" (
  echo [.env] Configuracao automatica detectada!
) else (
  echo [DICA] Copie .env.example para .env para pre-configurar sua chave Gemini/Claude e ComfyUI.
)
echo Iniciando AI RPG MASTER...
node server/dist/index.js
pause
