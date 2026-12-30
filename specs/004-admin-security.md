# Spec 004 — Segurança do Painel do Anfitrião (`/admin`)

## Requisitos
1. O servidor escuta em `0.0.0.0:3000` para permitir acesso dos celulares na rede Wi-Fi local.
2. Rotas `/api/admin/*` (exceto `/api/admin/auth/verify`) e conexões `Socket.IO` com `auth.admin = true` exigem origem loopback local (`127.0.0.1` / `::1`) **ou** `x-admin-token` / `Bearer` / `adminToken` igual a `ADMIN_PIN` (`ADMIN_TOKEN`, padrão `mestre2026`).
3. Requisições via `x-forwarded-for` ou IPs da rede Wi-Fi (`192.168.x.x`) sem PIN válido são bloqueadas com `401` (HTTP) ou desconexão imediata (Socket.IO), impedindo leitura de `xray` / `worldBible` ou exclusão de campanhas pelos jogadores.
