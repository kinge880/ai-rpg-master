# Spec 001 — Autoridade Absoluta do Servidor & Motor D20 Lite

## Objetivo
Garantir que o servidor (`SQLite` + `WorldManager` + `transactions.ts`) seja a única fonte autoritativa para HP, PE, ouro, inventário, combate, rolagens e condições.

## Invariantes
1. **Transações atômicas:** `consume_item`, `use_ability` e `update_character` validam existência, quantidade, PE (`costPE`) e ouro antes de gravar (`ok: false` / `failed: true` sem mutação parcial).
2. **Rolagens oficiais:** Toda rolagem solicitada (`request_roll`) possui `requestId` único vinculado a `targetPlayerId`, só pode ser resolvida pelo dono e exatamente uma vez (`resolved: true`).
3. **Combate formal:** `resolve_attack` usa a defesa registrada do alvo, dano/crítico da arma equipada (ou `1d4` desarmado) e reduz PV tanto do token quanto da ficha do jogador.
4. **Bloqueio de publicação:** `evaluateGMResponse` valida 9 dimensões; após retry corretivo sem `tools`, falhas críticas substituem a narração (`blockedAndReplaced: true`).
