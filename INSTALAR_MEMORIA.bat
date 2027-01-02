@echo off
title AI RPG MASTER - Instalar a memoria por sentido
cd /d "%~dp0memory-model"
echo Baixando cerca de 300 MB de modelo e 500 MB de programas. Precisa de uns 700 MB de memoria com o jogo aberto.
call npm ci --no-audit --no-fund
if errorlevel 1 goto fim
node instalar.mjs
:fim
pause
