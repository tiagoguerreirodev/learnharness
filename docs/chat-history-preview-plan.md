# Prévia do final do chat — plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: use superpowers:subagent-driven-development ou superpowers:executing-plans para executar tarefa a tarefa. Passos usam checkbox (`- [ ]`).

**Objetivo:** abrir um chat longo mandando só as últimas ~60 mensagens na página. O histórico completo chega logo depois e substitui o trecho.

**Arquitetura:** `app/chat/[id]/page.tsx` corta o histórico num ponto seguro e passa `historyComplete={false}`. O `Chat` monta com o trecho e dispara na montagem o `reconcile()` que já existe no `session-core`. Esse `reconcile()` põe a sessão em `reconciliation: "syncing"`, o que já bloqueia envio, dock e plugins, e adota o registro completo via `GET /api/chats/:id`. A adoção "append" aceita o completo porque ele contém todas as mensagens do trecho. A continuação de turno devido e a busca no chat esperam o histórico completo.

**Stack:** Next.js 16 (App Router), React, TypeScript, `node:test` via `tsx --test`, testes de componente com linkedom (`tests/helpers/plugin-chrome.tsx`).

**Spec (decisões do dono, 2026-12-10):**
- Estratégia "final primeiro, resto depois".
- O intervalo é uma prévia só de leitura: o trecho é mostrado normalmente; enviar, responder no dock, buscar no chat e continuar turno pendente esperam o histórico completo; o compositor fica visível e desabilitado. Nenhum cálculo roda sobre histórico parcial para tomar decisões.
- Tamanho: ~60 mensagens, com o corte sempre antes de uma mensagem `assistant` ou `user`, nunca separando uma chamada de ferramenta do seu resultado.
- Ligações que cruzam o corte (ex.: a solução revelada de um conclude cujo problema ficou antes do corte, o chip do plano, a linha de fases) podem faltar na prévia e aparecem quando o histórico completo chega.
- Medição base: o maior chat manda 6,7 MB na página; as últimas 60 mensagens dão ~0,3 MB.

**Emenda (dono, 2026-12-10):** a prévia só vale quando o payload empacotado da view passa de ~2 MB (`PREVIEW_MIN_BYTES`, medido em caracteres do JSON serializado). Chats médios ficaram mais lentos por renderizar duas vezes: com a prévia, chats de 116/239 mensagens foram de ~170 ms / 0 long tasks para ~310–350 ms / 80–100 ms. Abaixo do limiar o chat abre completo, como antes.

## Restrições globais

- `PREVIEW_TAIL_MESSAGES = 60`.
- Sem prévia (histórico completo, como hoje) quando: o chat tem ≤ 60 mensagens, ou `isTurnRunning(chat.id)`, ou `compactionInFlight(chat.id)`, ou a URL traz `?prompt=`. Um turno em andamento ou uma compactação dependem da base completa para anexar o stream.
- O servidor continua sendo a autoridade. O cliente nunca envia histórico; não há rota nova; o histórico completo vem do `GET /api/chats/:id` existente (`Accept: SESSION_VIEW_MEDIA_TYPE`).
- Todo cálculo que gera uma ação (continuação devida, envio, respostas) roda só sobre o histórico completo.
- Comentários e identificadores em inglês, no estilo dos arquivos vizinhos.

## Review Focus

1. **Falha ao buscar o histórico completo:** o estado vira `reconciliation: "failed"` e aparece o aviso existente "Could not sync the saved session" com "Retry syncing". Teste na Tarefa 2.
2. **Turno devido no fim do chat:** a continuação dispara depois que o completo chega, não antes e nunca duas vezes. Teste na Tarefa 2.
3. **Pergunta pendente no trecho:** o dock mostra a pergunta, mas o envio fica bloqueado até o completo chegar. Teste na Tarefa 2.
4. **Rolagem:** quem está no fim continua no fim depois que ~1.400 linhas são inseridas acima. Verificação no navegador na Tarefa 3.
5. **Chat curto (≤ 60):** comportamento idêntico ao atual, sem `reconcile()` extra na montagem. Teste na Tarefa 2.

---

### Task 1: corte seguro no core e na página

**Arquivos:**
- Modificar: `src/core/session-view-messages.ts` (nova função e constante)
- Modificar: `app/chat/[id]/page.tsx`
- Teste: `tests/session-view-messages.test.ts` (estender)

**Interfaces:**
- Produz: `PREVIEW_TAIL_MESSAGES = 60` e `previewTail(messages: readonly LhMessage[], size = PREVIEW_TAIL_MESSAGES): { messages: readonly LhMessage[]; complete: boolean }`. O início do corte é o **maior** índice `i ≤ messages.length - size` com `messages[i].role` igual a `"assistant"` ou `"user"`. Sem esse índice, ou com `messages.length ≤ size`, devolve `{ messages, complete: true }` (mesma referência de array).
- Produz: prop nova do `Chat`, `historyComplete?: boolean` (ausente = `true`).

- [ ] **Passo 1: testes que falham** em `tests/session-view-messages.test.ts`:
  - `previewTail` com 59 mensagens devolve a mesma referência e `complete: true`.
  - Com 200 mensagens alternando assistant/toolResult, o resultado começa numa `assistant`, tem ≥ 60 mensagens e `complete: false`.
  - Um lote `assistant` + 3 `toolResult` atravessando a posição `length - 60` nunca é separado: o primeiro elemento do corte é a `assistant` desse lote ou uma anterior.
  - Um histórico de 100 mensagens só de `toolResult`/`custom` depois da posição 0 devolve `complete: true`.
- [ ] **Passo 2:** `NODE_ENV=test npx tsx --test tests/session-view-messages.test.ts` → FAIL (import ausente).
- [ ] **Passo 3: implementar** `previewTail`; em `page.tsx`, calcular `const tail = initiallyInFlight || initiallyCompacting || prompt ? { messages: chat.messages, complete: true } : previewTail(chat.messages)`, passar `initialMessages={packSessionMessages(tail.messages)}` e `historyComplete={tail.complete}`. Os demais props (`initialStats`, `initialCoverage` etc.) continuam vindo do registro completo.
- [ ] **Passo 4:** mesmo comando → PASS. `npm run typecheck`.
- [ ] **Passo 5: commit** `perf(chat): send a safe tail of long sessions on open`

### Task 2: prévia só de leitura no `Chat`

**Arquivos:**
- Modificar: `components/chat.tsx` (a desestruturação de `useChatSession` ~:327, o efeito de continuação na montagem ~:575, a `SessionFind`)
- Teste: `tests/chat-history-preview.test.tsx` (novo; montar o `Chat` como em `tests/chat-plugin-action-refresh.test.tsx`, com `mountPluginChrome` e `fetch` de fixture)

**Interfaces:**
- Consome: `historyComplete` da Task 1; `reconcile(): Promise<boolean>` e `continueIfOwed(record)` já expostos por `useChatSession`.

- [ ] **Passo 1: testes que falham** em `tests/chat-history-preview.test.tsx`, com um `fetch` de fixture que segura a resposta de `GET /api/chats/<id>` até o teste liberar:
  - `historyComplete={false}`: antes de liberar, o botão de envio do compositor está desabilitado e o trecho está no DOM; depois de liberar com o histórico completo, as mensagens anteriores ao corte aparecem no DOM e o envio fica habilitado.
  - O trecho termina com um turno devido (`needsContinuation` verdadeiro sobre o completo): nenhum `POST` de turno antes de liberar; exatamente um `{ type: "continue" }` depois.
  - O `GET` responde 500: aparece "Could not sync the saved session".
  - `historyComplete` ausente: nenhum `GET /api/chats/<id>` na montagem (comportamento atual).
- [ ] **Passo 2:** `NODE_ENV=test npx tsx --test tests/chat-history-preview.test.tsx` → FAIL.
- [ ] **Passo 3: implementar**
  - Efeito de montagem: com `historyComplete === false`, chamar `reconcile()` uma vez; quando ele resolver `true`, chamar `continueIfOwed(<base completa>)` no lugar da chamada de montagem atual, que fica pulada enquanto a prévia está ativa.
  - Enquanto a prévia não terminou (`reconcile` pendente ou falho), a `SessionFind` não abre: o atalho é ignorado, como já acontece quando o escopo não é elegível.
  - Nenhum indicador novo de "pensando": `PendingTurnIndicator` continua dependendo só de `status`/`turnInFlight`.
- [ ] **Passo 4:** mesmo comando → PASS; depois `npm test`, `npm run typecheck`, `npm run lint` (ignorar os erros já existentes em `.claude/worktrees/`).
- [ ] **Passo 5: commit** `perf(chat): open long sessions from the tail, then adopt the full history`

### Task 3: medição

Executada pelo controlador com a cópia dos dados do usuário (mesmo procedimento de 2026-12-10).

- [ ] `npm run build`; `LH_DATA_DIR=<cópia> npx next start -p 3456`; medir a troca para os dois maiores chats (tempo até aparecer, long tasks, tamanho da resposta RSC).
- [ ] Rolagem: abrir o maior chat, confirmar que a vista continua no fim depois da adoção, e que rolar até o topo mostra a primeira mensagem.
- [ ] Esperado: resposta RSC < 0,5 MB e tempo até aparecer menor que o medido depois do plano das buscas lineares. Registrar antes/depois no PR.
