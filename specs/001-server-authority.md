# Spec 001 — Autoridade Absoluta do Servidor & Motor D20 Lite

## Objetivo
Garantir que o servidor (`SQLite` + `WorldManager` + `transactions.ts`) seja a única fonte autoritativa para HP, PE, ouro, inventário, combate, rolagens e condições.

## Invariantes
1. **Transações atômicas:** `consume_item`, `use_ability` e `update_character` validam existência, quantidade, PE (`costPE`) e ouro antes de gravar (`ok: false` / `failed: true` sem mutação parcial).
2. **Rolagens oficiais:** Toda rolagem solicitada (`request_roll`) possui `requestId` único vinculado a `targetPlayerId`, só pode ser resolvida pelo dono e exatamente uma vez (`resolved: true`).
3. **Combate formal:** `resolve_attack` usa a defesa registrada do alvo, dano/crítico da arma equipada (ou `1d4` desarmado) e reduz PV tanto do token quanto da ficha do jogador.
4. **Bloqueio de publicação:** `evaluateGMResponse` valida 9 dimensões; após retry corretivo sem `tools`, falhas críticas substituem a narração (`blockedAndReplaced: true`).
5. **Conferência da ficha:** toda narração em campanha ativa passa por `stateLedger.ts`. A IA aponta os fatos narrados com o trecho literal; o servidor calcula, valida e grava o que faltava. Fato recusado força a reescrita e, na segunda falha, o texto neutro.
6. **Negociação atômica:** `trade` (compra, venda, entrega) muda dinheiro e item juntos ou não muda nada.
7. **Erro explícito:** campo desconhecido, valor não numérico, alvo inexistente ou chamada sem efeito retornam `failed: true`.
8. **Sangramento e morte:** o servidor aplica `-1 PV` por rodada de combate ou exploração; `Morto` sempre corresponde a PV no limite negativo.
