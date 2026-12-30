# Execute como Administrador no PowerShell para liberar a porta 3000 na rede Wi-Fi privada
New-NetFirewallRule -DisplayName "AI RPG Master (Porta 3000)" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private
Write-Host "Regra de Firewall criada para a porta TCP 3000 (Rede Privada)."
