# Disciplina de Engenharia — AI RPG Master (Karpathy Skills + SDD + LLM Wiki)

1. **Think Before Coding:** Leia os arquivos-alvo e as specs em `specs/` antes de editar. Não presuma nomes de campos ou assinaturas sem verificar no código.
2. **Simplicity First:** Prefira código determinístico simples (SQLite + `transactions.ts` + `WikiEngine`) a abstrações especulativas ou prompts longos.
3. **Surgical Changes:** Modifique apenas os arquivos necessários ao objetivo atual. Nunca duplique regras mecânicas fora de `server/src/engine/`.
4. **Goal-Driven Execution:** Toda alteração deve ser verificada com `npm.cmd run build` (0 erros) e `npm.cmd test` (100% aprovado) antes de concluir.
5. **Memória & Specs Atualizadas:** Ao alterar contratos arquiteturais, atualize a spec correspondente em `specs/` e mantenha `WikiEngine` sincronizado com `mundo/`.
