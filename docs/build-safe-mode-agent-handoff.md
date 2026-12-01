# Build Safe Mode — Technical Architecture & Agent Handoff Map

Этот документ содержит полную техническую карту изменений, выполненных для реализации **Build Safe Mode** в форке `AIStudio2API`. Предназначен для быстрой передачи контекста другому ИИ-агенту или разработчику без повторного сканирования всего репозитория.

---

## 1. Контекст и архитектурный обзор

### Цель реализации
Обеспечить максимально безопасную работу с моделями канала `assistant` (`CodeAssistantOffline`, модели с суффиксом `-build` и `-build-agent`) при минимальном риске блокировки Google-аккаунтов, строго отделить Build-контур от Playground, добавить отдельную вкладку `Build Safe Mode` в Vue 3 веб-консоль и поддержать удобное подключение IDE и мультиагентных CLI (OpenCode, OpenDevin / OpenHands CLI, Claude Code, Codex CLI).

### Двухслойная реализация и статус верификации
В среде первичной разработки отсутствовал компилятор `go` (был доступен только Node.js v22). Поэтому функционал реализован синхронно в двух слоях:

1. **Production Go backend (`internal/aistudio`, `internal/api`, `internal/app`)**
   - Написан с привязкой к реальным типам и интерфейсам кодовой базы (`AdminAccount`, `AccountState`, `ChannelAssistant`, `writeJSON`, `writeAdminError`, `ContextWithAPIKey`).
   - **Не компилировался и не прогонялся через `go test` / `go build`** в исходном контейнере (требуется локальный прогон с Go 1.27+).
2. **Vue 3 + TypeScript Frontend (`web/src/...`) + Node.js Preview Server (`server.ts`, `build-guard.ts`)**
   - `npm run build` (`vue-tsc --noEmit && vp build`) — **PASSED**.
   - `npm run lint` (`vp lint . --max-warnings=0 && eslint . --max-warnings=0`) — **PASSED** (0 errors, 0 warnings по 269 файлам).
   - Unit-тесты (`npx --yes tsx --test build-guard.test.ts web/src/build/clientSnippets.test.ts`) — **PASSED (7/7)**.
   - End-to-end HTTP security checks и браузерная проверка (Playwright Chromium, dark + light themes, все 5 подвкладок и reload persistence) — **PASSED**.

---

## 2. Ключевые доменные правила и инварианты

### 2.1. Изоляция аккаунтов
- `build_enabled: false` по умолчанию на всех аккаунтах (ручной точечный opt-in).
- Опциональный флаг `build_only: true` исключает аккаунт из пула Playground, чтобы одноразовые Build-аккаунты не смешивали трафик.
- Карантин (`quarantined: true`) немедленно исключает аккаунт из Build-выдачи до ручного `clear-quarantine`.

### 2.2. Классы API-ключей и маршрутизация
| Класс ключа | Префикс / источник | Видимость моделей (`/v1/models`) | Доступ к Playground | Доступ к `-build` (Safe Chat) | Доступ к `-build-agent` (Coding Agent) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `Standard` | `PROXY_API_KEY` | Только Playground (при `strict_isolation=true`) | Да | Заблокирован (`403`) при `strict_isolation=true` | Заблокирован (`403`) при `strict_isolation=true` |
| `Hybrid` | `bld_...` (`scope: "hybrid"`) | Playground + `-build` (+ `-build-agent` если `allow_coding_agent=true`) | Да | Да | Только если `allow_coding_agent=true` |
| `Build only` | `bld_...` (`scope: "build_only"`) | Только `-build` (+ `-build-agent` если `allow_coding_agent=true`) | Заблокирован (`403`) | Да | Только если `allow_coding_agent=true` |

### 2.3. Разбор маршрутов (суффиксы и URL-префиксы)
- **Unified `/v1` + model suffix:**
  - `<model>` → `profile = "playground"`
  - `<model>-build` (в т.ч. `<model>-build(high|medium|low|minimal)`) → `profile = "safe_chat"`
  - `<model>-build-agent` (в т.ч. `<model>-build-agent(high|...)`) → `profile = "coding_agent"`
- **Dedicated URL prefix (для CLI, не принимающих суффиксы):**
  - `/build/v1/*`, `/build/v1beta/*` → срезает `/build`, принудительно выставляет `profile = "safe_chat"`
  - `/build/agent/v1/*`, `/build/agent/v1beta/*` → срезает `/build/agent`, принудительно выставляет `profile = "coding_agent"`

### 2.4. Конфигурация по умолчанию (`Maximum Protection`)
```json
{
  "enabled": false,
  "strict_isolation": true,
  "preset": "maximum",
  "min_delay_sec": 12,
  "jitter_sec": 16,
  "hourly_limit_per_account": 15,
  "daily_limit_per_account": 60,
  "applet_rotate_trajectories": 12,
  "applet_rotate_hours": 24,
  "min_applet_create_interval_minutes": 180,
  "agent_max_steps_per_5m": 6,
  "max_context_kb_safe_chat": 96,
  "max_context_kb_agent": 160,
  "safe_chat_tool_policy": "reject",
  "auto_quarantine_on_403": true,
  "auto_quarantine_malformed_threshold": 3
}
```

---

## 3. Полная карта изменённых и созданных файлов

### 3.1. Go Backend (`internal/`)

| Файл | Тип | Ключевые символы и ответственность |
| :--- | :--- | :--- |
| `internal/aistudio/build_guard.go` | NEW | Ядро Build Safe Mode: `BuildProfile`, `BuildKeyScope`, `BuildGuardPreset`, `SafeChatToolPolicy`, `BuildGuardConfig`, `DefaultBuildGuardConfig`, `BuildAccountPolicy`, `BuildAccountSummary`, `BuildAPIKey`, `BuildSecurityEvent`, `BuildGuardError`, `BuildGuard`, `DefaultBuildGuard()`, `NewBuildGuard(storageDir)`, `ResolveBuildModelRoute`, `ContextWithBuildProfile`/`BuildProfileFromContext`, `ContextWithBuildKey`/`BuildKeyFromContext`, `MatchAPIKey` (constant-time `subtle.ConstantTimeCompare`), `CreateKey` (`crypto/rand`, `bld_...`), `UpdateKey`, `DeleteKey`, `SetAccountPolicy`, `IsAccountBuildAllowed`, `IsAccountBuildOnly`, `CheckAndRecordBeforeBuild`, `RotateApplet`, `RecordUpstreamOutcome`, `ClearQuarantine`, `NaturalAppletTitle`, `Snapshot`. Персистенция в JSON `build-safe-mode.json` через атомарную запись `0600`. |
| `internal/aistudio/build_guard_test.go` | NEW | Юнит-тесты для `ResolveBuildModelRoute`, ключей, изоляции аккаунтов, pacing/квот, кулдауна ротации, circuit breaker и валидации конфига. |
| `internal/api/build_safe.go` | NEW | `buildPrefixMiddleware`, `filterModelsForBuildScope`, `registerBuildSafeAdmin` и 9 HTTP-обработчиков: `handleBuildState`, `handleBuildConfigUpdate`, `handleBuildAccountUpdate`, `handleBuildRotateApplet`, `handleBuildClearQuarantine`, `handleBuildKeyCreate`, `handleBuildKeyUpdate`, `handleBuildKeyDelete`, `handleBuildEventsClear`. |
| `internal/aistudio/assistant.go` | MOD | Поддержка суффикса `-build-agent` (`assistantAgentModelEntry`, `IsAssistantModelID`). В `Client.sendAssistant` (~строки 576–612) добавлен перехват `DefaultBuildGuard()`: проверка `AllowCodingAgent`, политика `SafeChatToolPolicy` (`reject` / `strip`), вызов `CheckAndRecordBeforeBuild` и ожидание `wait` с отменой по `ctx.Done()`. |
| `internal/aistudio/models.go` | MOD | При разборе capability `48` вместе с `<id>-build` в каталог добавляется `<id>-build-agent`. |
| `internal/aistudio/assistant_applet.go` | MOD | В `createApplet` (~строка 504) при `DefaultBuildGuard().Config().Enabled` подставляется нейтральный заголовок апплета вместо `Untitled`. |
| `internal/aistudio/accounts.go` | MOD | В `AccountPool`: при выборе аккаунта для `ChannelAssistant` проверяется `IsAccountBuildAllowed`; для Playground проверяется `!IsAccountBuildOnly`. |
| `internal/app/model_visibility.go` | MOD | Включает видимость Build-моделей, если `visibility.buildChatModels || aistudio.DefaultBuildGuard().Config().Enabled`. |
| `internal/api/router.go` | MOD | Регистрация `s.registerBuildSafeAdmin(control)` и обёртка публичного роутера в `buildPrefixMiddleware`. |
| `internal/api/middleware.go` | MOD | В `authMiddleware` (~строка 621) проверяет ключи через `aistudio.DefaultBuildGuard().MatchAPIKey(apiKeyCandidates(r))` и сохраняет `*BuildAPIKey` через `ContextWithBuildKey`. |
| `internal/api/openai.go` | MOD | В `publicModels` (~строка 187) применяет `filterModelsForBuildScope(r, s.searchModels(models))`. |

### 3.2. Vue 3 Frontend (`web/src/`)

| Файл | Тип | Ответственность |
| :--- | :--- | :--- |
| `web/src/build/clientSnippets.ts` | NEW | Генератор конфигураций `generateBuildClientSnippet` для `opencode`, `opendevin`, `claude-code`, `codex`, `cherry-studio`, `curl` в режимах `unified_suffix` и `dedicated_prefix`. |
| `web/src/build/clientSnippets.test.ts` | NEW | Тесты генерации конфигов OpenCode и OpenDevin CLI (`node:test`, с `void test(...)` под `typescript/no-floating-promises`). |
| `web/src/components/BuildPanel.vue` | NEW | Контейнер вкладки `Build Safe Mode`: шапка с master toggle (`Enable/Disable Build Safe Mode`), 5 подвкладок (`overview`, `accounts`, `keys`, `guardrails`, `events`). |
| `web/src/components/build/BuildOverviewSection.vue` | NEW | Чеклист первичной настройки, KPI-плитки, таблица маршрутов, `Safe applicability map`. На моноширинных шаблонах моделей отключены лигатуры (`[font-variant-ligatures:none]`). |
| `web/src/components/build/BuildAccountsSection.vue` | NEW | Управление opt-in (`build_enabled`), `build_only`, отображение счётчиков (`hr / day / 5m`), активного апплета, кнопки `Rotate applet` и `Clear quarantine`. |
| `web/src/components/build/BuildKeysClientsSection.vue` | NEW | CRUD ключей `bld_...`, генератор конфигов с переключением режима адресации и клиентов, интерактивный **Live route & safety guard check** (по умолчанию выбран `-build` Safe Chat). |
| `web/src/components/build/BuildGuardrailsSection.vue` | NEW | Выбор пресета (`maximum` / `balanced` / `custom`), `strict_isolation`, все числовые лимиты, `safe_chat_tool_policy`, авто-карантин, клиентская валидация. |
| `web/src/components/build/BuildEventsSection.vue` | NEW | Лента `BuildSecurityEvent` с фильтрацией по `BuildEventKind` и очисткой. |
| `web/src/types.ts` | MOD | `'build'` в `TabID`, `build` в `AdminEvent`, типы `BuildGuardConfig`, `BuildAccountState`, `BuildApiKey`, `BuildSecurityEvent`, `BuildStateSnapshot`, `BuildRouteTestResult`. |
| `web/src/api.ts` | MOD | Все методы `/api/build/*` (см. раздел 4). |
| `web/src/console.ts` | MOD | Реактивное состояние `buildState`, `loadBuildState`, обработчик SSE `{ type: 'build' }`. |
| `web/src/App.vue` | MOD | Lazy-импорт `BuildPanel`, добавление `'build'` в `validTabs`, `navigation`, `KeepAlive include`, рендер `<BuildPanel>`. |
| `web/src/icons.ts` | MOD | Добавлены `build`, `eyeOff`, `terminal`, `rotate`, `sliders` из `@lucide/vue`. |
| `web/src/locales/*.ts` | MOD | Добавлен ключ `'nav.build'` во все 7 локалей (`zh-CN`, `zh-TW`, `en`, `ja`, `ko`, `fr`, `de`). |
| `web/vite.config.ts` | MOD | Добавлен `'/build'` в `server.proxy`. |

### 3.3. Node.js Preview Server & Shared Engine

| Файл | Тип | Ответственность |
| :--- | :--- | :--- |
| `build-guard.ts` | NEW | Полная TS-реализация логики Build Safe Mode (`parseModelAndRoute`, `resolveApiKeyAuth`, `filterVisibleModelsForClient`, `evaluateBuildGuard`, `shouldRotateAppletForAccount`, `validateBuildConfigPatch`, `generateBuildKeySecret`, `pickNaturalAppletTitle`). |
| `build-guard.test.ts` | NEW | 5 unit-тестов (`node:test`). |
| `server.ts` | MOD | Интеграция `build-guard.ts`, все `/api/build/*` + `/api/build/test-route` (с `checkSameOrigin` на мутациях), SSE-событие `build`, поддержка `/build/v1/*`, `/build/v1beta/*`, `/build/agent/v1/*`, `/build/agent/v1beta/*`, `ws: false` + `hmr: false` в Vite middleware. |

---

## 4. Контракт HTTP API

### 4.1. Control Plane (`/api/build/*`)
- `GET /api/build/state` → `BuildStateSnapshot`
- `PUT /api/build/config` → body: `Partial<BuildGuardConfig>` → `BuildStateSnapshot`
- `PUT /api/build/accounts/{id}` → body: `{ build_enabled: boolean, build_only: boolean }` → `BuildStateSnapshot`
- `POST /api/build/accounts/{id}/rotate-applet` → `BuildStateSnapshot` (или `429 applet_rotate_cooldown`)
- `POST /api/build/accounts/{id}/clear-quarantine` → `BuildStateSnapshot`
- `POST /api/build/keys` → body: `{ name, scope, allow_coding_agent, allow_web_search, allowed_accounts }` → `{ key, state }` (`201`)
- `PUT /api/build/keys/{id}` → body: `{ name, scope, allow_coding_agent, allow_web_search, enabled, allowed_accounts }` → `{ key, state }`
- `DELETE /api/build/keys/{id}` → `BuildStateSnapshot`
- `DELETE /api/build/events` → `BuildStateSnapshot`
- `POST /api/build/test-route` *(сейчас только в `server.ts`, см. раздел 5)* → body: `{ key_id?, pathname, model, has_client_tools }` → `BuildRouteTestResult`

### 4.2. Data Plane (Public API)
- Существующие маршруты: `/v1/*`, `/v1beta/*` (модели различаются суффиксом `-build` и `-build-agent`).
- Новые префиксные маршруты: `/build/v1/*`, `/build/v1beta/*` (`Safe Chat`), `/build/agent/v1/*`, `/build/agent/v1beta/*` (`Coding Agent`).

---

## 5. Известные пробелы и приоритетный чеклист доработок в Go-бэкенде

При первом локальном запуске с установленным Go 1.27+ следующему агенту рекомендуется закрыть следующие 6 пунктов для 100% паритета Go-бэкенда с `server.ts`:

1. **Инициализация персистенции на диск (`build-safe-mode.json`):**
   - В `internal/aistudio/build_guard.go` функция `DefaultBuildGuard()` сейчас создаёт `NewBuildGuard("")` (только в памяти).
   - **Что сделать:** добавить `ConfigureDefaultBuildGuard(storageDir string)` и вызвать её при инициализации приложения в `internal/app` с путём к директории `runtime/`, чтобы состояние `build-safe-mode.json` сохранялось между перезапусками бинарника.
2. **Маппинг `*aistudio.BuildGuardError` в HTTP-статусы (`internal/api/errors.go`):**
   - Проверить `statusFromError` — убедиться, что `errors.As(err, &guardErr)` возвращает `guardErr.Status` (`400`, `403`, `429`) и `guardErr.Code` вместо `502`.
3. **Принудительная проверка `strict_isolation`, `build_only` и `allowed_accounts` на генерации в Go:**
   - В `internal/api/openai.go` каталог `/v1/models` уже фильтруется, а `sendAssistant` проверяет `AllowCodingAgent` и `SafeChatToolPolicy`.
   - **Что допроверить/дописать:**
     - Прямой POST-запрос к `-build` / `-build-agent` с обычным `PROXY_API_KEY` (`BuildKeyFromContext(ctx) == nil`) при `strict_isolation == true` должен получать `403 build_key_required`.
     - Прямой POST-запрос к Playground-модели с ключом `BuildKeyScopeBuildOnly` должен получать `403 build_key_playground_forbidden`.
     - Если у `BuildAPIKey` непустой `AllowedAccounts`, передавать их в пересечение доступных аккаунтов запроса (аналогично `API_KEY_ACCOUNTS`).
     - Проверка `max_context_kb_safe_chat` / `max_context_kb_agent` перед отправкой `CodeAssistantOffline`.
4. **Эндпоинт `POST /api/build/test-route` и SSE-рассылка `build` в Go:**
   - Добавить `POST /api/build/test-route` в `internal/api/build_safe.go` (контракт идентичен `server.ts` и `BuildRouteTestResult` в `web/src/types.ts`), чтобы кнопка **Run route test** работала в Go-сборке.
   - После мутаций в `internal/api/build_safe.go` отправлять SSE-событие `{ type: "build", data: snapshot }` в брокер админ-событий.
5. **Интеграция `RotateApplet` и `RecordUpstreamOutcome` с реальным апстримом:**
   - В `handleBuildRotateApplet` / `assistant_session.go`: при ротации апплета сбрасывать сохранённый `assistant.id` в `runtime-state.json` аккаунта и в кэше `c.assistants.forget(accountID)`, чтобы следующий запрос вызвал `CreateApplet` с новым естественным названием.
   - В `internal/aistudio/assistant.go` (`sendAssistant`): после ответа/ошибки вызывать `guard.RecordUpstreamOutcome(accountID, label, statusCode, malformed)` для автоматического перевода аккаунта в карантин при `403` / verification или серии `malformed_function_call`.
6. **Унификация пресета `Balanced`:**
   - Сверить числовые значения `BALANCED_PRESET` в `web/src/components/build/BuildGuardrailsSection.vue`, `build-guard.ts` и `ApplyPreset(BuildPresetBalanced)` в `internal/aistudio/build_guard.go` (пресет `Maximum Protection` полностью совпадает везде).

---

## 6. Команды проверки

```bash
# Node/TS unit-тесты (7/7)
npx --yes tsx --test build-guard.test.ts web/src/build/clientSnippets.test.ts

# Сборка и линт веб-консоли (0 errors, 0 warnings)
npm run build && npm run lint

# Go компиляция и тесты (запустить локально с Go 1.27+)
go test ./internal/aistudio/... ./internal/api/... ./internal/app/...
go vet ./...
```
