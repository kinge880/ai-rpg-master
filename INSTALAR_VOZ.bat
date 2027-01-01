@echo off
title AI RPG MASTER - Instalar a voz do narrador
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "voice-server\instalar.ps1"
pause
