# Buscas de problema lineares — plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: use superpowers:subagent-driven-development ou superpowers:executing-plans para executar tarefa a tarefa. Passos usam checkbox (`- [ ]`).

**Objetivo:** tornar lineares as buscas "esta chamada de ferramenta é um problema?", que hoje custam O(chamadas × mensagens) e consomem ~330 ms de cada troca para um chat grande.

**Arquitetura:** um índice `id → posição da primeira mensagem assistant com esse id`, montado uma vez por varredura, substitui o `find`/`findIndex` que `practiceProblemForCall` e `pluginProblemForCall` fazem a cada chamada. As duas funções ganham um terceiro parâmetro opcional com esse índice. Sem índice, o comportamento é o de hoje. Com índice, a resposta é idêntica (mesma regra de "primeira mensagem com esse id") e só a busca fica O(1). Cada varredura do histórico monta o índice uma vez e o repassa. Não há cache global: o índice vive só durante a varredura, então nunca fica desatualizado.

**Stack:** TypeScript, `node:test` via `tsx --test`.

**Spec:** medição de 2026-12-10 sobre uma cópia dos dados reais (escopo aprovado pelo dono: os 8 lugares; os demais achados ficam para planos separados).
- `activeProblemOf` ~7 ms por chamada no chat de 1.433 mensagens / 701 chamadas de ferramenta, chamado dezenas de vezes ao montar o `Chat`.
- Perfil do navegador: `activeProblemCallOf` → `practiceProblemForCall` → `pluginProblemForCall` = ~330 ms dos ~800 ms da troca.

## Restrições globais

- Zero mudança de comportamento: toda função pública retorna exatamente o mesmo valor que hoje, para qualquer histórico, inclusive com ids de mensagem assistant repetidos.
- Assinaturas públicas existentes continuam válidas. Só se acrescentam parâmetros opcionais e uma função nova.
- Testes de desempenho contam operações e nunca medem tempo de relógio (padrão de `tests/plugin-history-performance.test.ts`). Nada de ganchos de teste em código de produção.
- Comentários e identificadores em inglês, no estilo dos arquivos vizinhos.

## Review Focus

1. **Ids assistant repetidos:** com duas mensagens assistant de mesmo `id`, uma chamada na segunda é avaliada contra o conteúdo da *primeira*, como hoje. Coberto pelo teste de equivalência da Tarefa 1.
2. **`problem-dismissed` e conclude limpo antes de qualquer pose:** a varredura continua parando cedo e retornando `null`. Já coberto por `tests/practice-record.test.ts` e `tests/dismissal-park.test.ts`; rode-os sem alteração.
3. **Pose com resultado de erro:** continua não ativando. Coberto por `tests/plugin-problem-lifecycle.test.ts`.
4. **Pose num lote com várias chamadas:** a busca adiante ainda para na próxima mensagem assistant. Coberto pelos testes existentes de `pluginProblemForCall`.
5. **Histórico vazio ou só de usuário:** índice vazio, nenhum acesso fora dos limites. Incluído no teste de escala da Tarefa 1 (caso `[]`).

---

### Tarefa 1: índice e varreduras em `native-messages` / `plugin-problems`

**Arquivos:**
- Criar: `src/core/message-index.ts`
- Modificar: `src/core/plugin-problems.ts` (`pluginProblemForCall` :242, `pluginProblemById` :230)
- Modificar: `src/core/native-messages.ts` (`practiceProblemForCall` :476, `problemInputForConclude` :502, `activeProblemCallOf` :548, `pendingProblemDismissalOf` :586, `needsContinuation` :1093)
- Modificar: `src/core/index.ts` (re-exportar `message-index.ts`)
- Teste: `tests/problem-lookup-scaling.test.ts`

**Interfaces:**
- Produz: `assistantIndexById(messages: readonly LhMessage[]): ReadonlyMap<string, number>`, com a posição da **primeira** mensagem `role === "assistant"` de cada `id`. Import de `LhMessage` só como tipo, para não criar ciclo.
- Produz: `pluginProblemForCall(messages, occurrence, index?: ReadonlyMap<string, number>)`. Com `index`, usa `index.get(occurrence.messageId) ?? -1` no lugar do `findIndex`. O resto (checagem de id e nome da chamada, busca adiante até a próxima assistant) não muda.
- Produz: `practiceProblemForCall(messages, occurrence, index?)`. Com `index`, obtém o dono por `messages[index.get(id)]` no lugar do `find`, e repassa `index` a `pluginProblemForCall`.

- [ ] **Passo 1: escrever os testes que falham** em `tests/problem-lookup-scaling.test.ts`
  - Helper local `counted(messages)`: devolve `{ proxy, reads() }`, em que o `Proxy` do array conta só leituras de chave numérica (`get` com `/^\d+$/`).
  - Helper `teachHistory(pairs: number): LhMessage[]` com `pairs` repetições de assistant (`id: "a<i>"`, uma `toolCall` `id: "c<i>"`, `name: "web_search"`) + `toolResult` limpo (`toolCallId: "c<i>"`). Sem problemas, que é o pior caso da varredura.
  - `test("problem scans read each message a bounded number of times")`: com `pairs = 1000` (2.000 mensagens), para `activeProblemOf`, `activeProblemOccurrenceOf`, `pendingProblemDismissalOf`, `needsContinuation` e `pluginProblemById(h, "missing")`, afirmar `reads() <= 20 * 2000`. Repetir com `[]` e afirmar o retorno `null`/`false` atual.
  - `test("indexed lookups match unindexed lookups, including duplicate assistant ids")`: um histórico com pose de plugin válida (reusar `problem()`/forma de `tests/plugin-history-performance.test.ts`), mais duas mensagens assistant com o mesmo `id` e conteúdos diferentes. Para toda chamada de ferramenta, afirmar `deepEqual(pluginProblemForCall(h, occ), pluginProblemForCall(h, occ, assistantIndexById(h)))` e o mesmo para `practiceProblemForCall`.

- [ ] **Passo 2: rodar e ver falhar**
  Rodar: `NODE_ENV=test npx tsx --test tests/problem-lookup-scaling.test.ts`
  Esperado: FAIL no teste de escala, com `reads()` na casa dos milhões, e falha de import de `assistantIndexById`.

- [ ] **Passo 3: implementar**
  - `message-index.ts` e os parâmetros opcionais descritos em **Interfaces**.
  - Em `activeProblemCallOf`, `pendingProblemDismissalOf`, `problemInputForConclude` e `needsContinuation` (o `some` da linha ~1121): montar `const index = assistantIndexById(messages)` uma vez, ao lado de `cleanToolCallIds`, e passá-lo a cada `practiceProblemForCall`/`pluginProblemForCall`.
  - Em `pluginProblemById`: montar o índice uma vez antes do laço e passá-lo.

- [ ] **Passo 4: rodar e ver passar, junto com as suítes de semântica**
  Rodar: `NODE_ENV=test npx tsx --test tests/problem-lookup-scaling.test.ts tests/practice-record.test.ts tests/plugin-problem-lifecycle.test.ts tests/plugin-problem-flow.test.ts tests/dismissal-park.test.ts tests/practice-flow.test.ts tests/coding-practice-flow.test.ts tests/plugin-history-performance.test.ts`
  Esperado: tudo PASS.

- [ ] **Passo 5: commit**
  `perf(core): index assistant owners so problem scans stay linear`

### Tarefa 2: projeção do transcript, side-chat e `Chat`

**Arquivos:**
- Modificar: `src/core/view.ts` (`projectView` :142; a chamada :262; o par :290-291)
- Modificar: `src/core/side-chat.ts` (`sideChatLessonDocument` :457; a chamada :488)
- Modificar: `src/core/native-messages.ts` (nova `anyPracticeProblemOf`)
- Modificar: `components/chat.tsx` (`nextReady` :1157-1166)
- Teste: `tests/problem-lookup-scaling.test.ts` (estender)

**Interfaces:**
- Consome: `assistantIndexById` e o parâmetro `index` da Tarefa 1.
- Produz: `anyPracticeProblemOf(messages: readonly LhMessage[]): boolean`, verdadeira quando alguma chamada de ferramenta de alguma mensagem assistant satisfaz `practiceProblemForCall` (sem filtro de resultado limpo, igual ao `nextReady` de hoje).

- [ ] **Passo 1: estender o teste de escala** com `projectView(h)`, `sideChatLessonDocument(h)` e `anyPracticeProblemOf(h)` sobre `teachHistory(1000)`, mesmo teto `20 * 2000`. Acrescentar um caso de `anyPracticeProblemOf` com pose nativa `PRACTICE_PROBLEM_TOOL` → `true`, e o histórico sem pose → `false`.

- [ ] **Passo 2: rodar e ver falhar** (mesmo comando da Tarefa 1, passo 2). Esperado: FAIL em `projectView`/`sideChatLessonDocument` e falha de import de `anyPracticeProblemOf`.

- [ ] **Passo 3: implementar**
  - `projectView`: montar o índice uma vez no topo e passá-lo na chamada da linha 262.
  - Conclude (linhas 290-291): chamar `problemInputForConclude` **uma** vez e derivar `part.reveal = typeof input?.modelSolution === "string" ? input.modelSolution : undefined`. É exatamente o que `modelSolutionForConclude` faz, sem repetir a varredura.
  - `sideChatLessonDocument`: índice uma vez, repassado na linha 488.
  - `anyPracticeProblemOf` em `native-messages.ts`, com índice interno.
  - `chat.tsx`: trocar o `nativeMessages.some(...)` do `nextReady` por `anyPracticeProblemOf(nativeMessages)` e remover o import de `practiceProblemForCall` se ficar sem uso.

- [ ] **Passo 4: rodar e ver passar**
  Rodar: o comando do passo 4 da Tarefa 1, mais `tests/golden-fixtures.test.ts tests/send-to-user.test.ts tests/plugin-side-compaction.test.ts tests/repair-math-display.test.tsx`
  Esperado: tudo PASS.

- [ ] **Passo 5: commit**
  `perf(view): reuse the owner index in projection, side chats and practice gates`

### Tarefa 3: verificação completa e nova medição

**Arquivos:** nenhum de produção. Os scripts de medição ficam no scratchpad.

- [ ] **Passo 1: suíte, tipos e lint.** Rodar `npm test`, `npm run typecheck` e `npm run lint`. Esperado: sem falhas novas em relação a `fork-main` antes da mudança.
- [ ] **Passo 2: micro-benchmark no Node** sobre a cópia dos dados reais (`scratchpad/realdata/chats`), com o script de 2026-12-10. Esperado: `activeProblemOf` e `pendingProblemDismissalOf` abaixo de 1 ms (antes ~6–7 ms) e `projectView` caindo ~4 ms (antes ~17 ms) no chat de 1.433 mensagens.
- [ ] **Passo 3: medição no navegador.** `npm run build` e depois `LH_DATA_DIR=<cópia> npx next start -p 3456`. Medir a troca para os dois maiores chats como em 2026-12-10. Esperado: soma das long tasks caindo de ~300–500 ms para menos de ~150 ms, e o tempo até aparecer caindo na mesma proporção. Registrar antes/depois na descrição do PR.
- [ ] **Passo 4:** encerrar o servidor de medição. Não fazer commit do scratchpad.
