# TDD evidence: context overflow fix, session memory, local-provider setup

Date: 2026-12-05. Kallos 0.4.0. Not a git repository, so there are no checkpoint commits; this file is the record.

## Source plan

Inline `/ecc:plan` in the chat session, approved with "you may proceed as planned". No `*.plan.md` file.
Approved changes to the request:

- P1: one "Context size (tokens)" field for every provider except the built-in one; no table of API models. Default 128k for API providers, 8192 for local and custom.
- P2: CPU-only machines get 8k, not 16k. At 127 tokens/s prompt speed, 16k takes about 2 minutes.
- P3: no chunked summaries. If the summary request is too big, the oldest messages are dropped instead.
- P4: the session is saved on New chat, on compaction, and on project close or switch. It is not saved on app quit.
- P5: Kallos installs only the model, through the Ollama or LM Studio API. It does not install those apps. llama.cpp and custom providers only lose the API key field.
- P6: when Kallos installs a model in Ollama or LM Studio, it uses a 16384-token context by default.

## User journeys

1. As a user of the built-in local model, I want long agent sessions (many file reads, compiles and PDF views) to keep working, so that I never see "request exceeds the available context size".
2. As a user, I want a new chat to know where I left off, so that I do not have to explain the project again.
3. As a user of Ollama or LM Studio, I want to type a model name and press Install, so that Kallos downloads and sets it up without an API key field that does not apply.
4. As a user, I want Kallos to choose the built-in model's context size from my free GPU memory, and I want to be able to override it.

## Task report

| Task | Summary | Validation run | Result |
|---|---|---|---|
| Context budget | `contextWindow`, `messageBudget` and `estimateTokens` in `src/shared/context.ts`; the built-in context size reaches the renderer through `agent:contextWindow` | `npm test` (context.test.ts) | PASS |
| Trimming | `trimMessages`: per tool, keeps the newest 2 targets and the newest image; replaces older IDE state and older long tool inputs with short placeholders; caps each tool result at 25% of the budget; tool_use/tool_result pairs stay valid | `npm test` + live | PASS |
| Compaction | `needsCompaction` (above 75%), `compactionHead`, `compactMessages`, `summaryRequest`; a chat divider; drops the oldest messages if the server reports a context error | `npm test` + live | PASS (the dropping path is unit-tested only) |
| Session memory | `appendSession` / `lastSession` write `.kallos/sessions.md` (keeps the last 5); `<last_session>` goes in the first `<ide_state>`; nothing is written as a guest | `npm test` + live | PASS |
| Context size from memory | `pickLocalCtx` in `src/main/localAi.ts`; Auto/8k/16k/32k/64k override; status line in Settings | `npm test` + live | PASS |
| Local-provider setup | `src/main/localProviders.ts` (Ollama pull, show and create of a `num_ctx` variant; LM Studio download, poll and load); `LocalInstall` in Settings | `npm test` (fake HTTP server) + live UI | PASS (no real Ollama or LM Studio) |

### RED (compile-time)

The tests were written first. Running `npm test` before implementing failed while building the test bundle, because the module under test did not exist yet:

```
Error: Build failed with 1 error:
[UNRESOLVED_IMPORT] Could not resolve '../src/shared/context' in tests/context.test.ts
```

`tests/localproviders.test.ts` imports `../src/main/localProviders`, which did not exist either. Its failure was not captured separately: the bundle stopped at the first unresolved import.

### GREEN (final run, 2026-12-05)

```
npm run typecheck   -> exit 0
npm test            -> "all tests passed", exit 0 (341 checks; context.test.ts 60, localproviders.test.ts 20)
npm run build       -> "built in 4.09s", exit 0
```

## Test specification

| # | What is guaranteed | Test | Type | Result |
|---|---|---|---|---|
| 1 | Token estimate: about 1 token per 3.5 characters, plus a fixed cost per image (1100 local, 2600 API) | context.test.ts | unit | PASS |
| 2 | Context window: built-in = server context; override used when above 0; default 8192 for local and custom, 128k for API | context.test.ts | unit | PASS |
| 3 | Message budget keeps room for the reply and the fixed part, and is never below 512 | context.test.ts | unit | PASS |
| 4 | Trimming keeps the newest read per file, at most 2 targets per tool, the latest log and the latest image | context.test.ts | unit | PASS |
| 5 | Trimming keeps short results; it is deterministic and does not change its input | context.test.ts | unit | PASS |
| 6 | Every tool_use still has its tool_result after trimming | context.test.ts | unit | PASS |
| 7 | Older `<ide_state>` is replaced but `<last_session>` is kept; old long tool inputs are shortened; each result is capped at 25% of the budget | context.test.ts | unit | PASS |
| 8 | Compaction starts only above 75% of the budget; the compacted list is valid and starts with the user's `<session_summary>` | context.test.ts | unit | PASS |
| 9 | The summary request fits its budget and marks dropped older parts | context.test.ts | unit | PASS |
| 10 | Context errors are recognised in llama.cpp, OpenAI and Anthropic wording | context.test.ts | unit | PASS |
| 11 | sessions.md keeps the last 5 entries, newest last; replacing the last entry works; `lastSession` respects its cap | context.test.ts | unit | PASS |
| 12 | Context size from free GPU memory: no GPU = 8192, 7000 MiB = 32768, 4800 MiB = 16384, 3000 MiB = 8192; the override wins | context.test.ts | unit | PASS |
| 13 | Ollama: pull, read capabilities, create the `num_ctx` variant and verify it; fall back to 4096 with a warning; warn when the model has no tool calling; report pull errors | localproviders.test.ts | integration (fake server) | PASS |
| 14 | LM Studio: download, poll and load with `context_length`; already-downloaded models; failed downloads report an error | localproviders.test.ts | integration (fake server) | PASS |

## Live checks (throwaway profile `ctx`, built-in model, RTX 4060 Laptop)

Verified:

- Context forced to 16k: 4 large file reads in one step. The full history reached about 18.7k tokens, past the old 16,384 limit, and there was no context error. 4 tool results were capped.
- Compaction ran, the divider appeared, and clicking it showed the summary. The summary was written to `.kallos/sessions.md`.
- Outgoing requests contained the older-IDE-state placeholder, the older-image placeholder and the file-read placeholders.
- New chat after 3 or more prompts updated the same sessions.md entry instead of adding a second one.
- Auto chose a 32768-token context. The first request of the new chat contained `<last_session>`, and the chat chip showed "last session".
- Settings with the built-in provider: the status line reads "Laptop GPU · context: 32k tokens", and the Context size selector is shown.
- Settings with Ollama: no API key field; a model-name box with an Install button; a Context size (tokens) field. Pressing Install while Ollama was not running showed "Could not reach Ollama (local, offline) at http://localhost:11434/v1. Start Ollama and try again."

Not verified live:

- Dropping the oldest messages after a real server context error. This is unit-tested only.
- A real Ollama or LM Studio install. Neither app is installed, so this was tested against a fake HTTP server only.
- Saving the session on project close or switch.
- A New-chat save that needs a fresh summary call. The live run reused the existing summary.

## Known gaps

- One very large user prompt cannot be fixed by dropping older messages.
- No coverage tool is set up in this repository (`scripts/run-tests.mjs` only bundles and runs the tests), so there is no coverage percentage.
- The release build in `release/win-unpacked` does not include these changes until it is rebuilt.
