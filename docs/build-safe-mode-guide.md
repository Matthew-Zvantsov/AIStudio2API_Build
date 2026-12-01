# Build Safe Mode — Обзор функций, руководство пользователя и локальная установка

Документ описывает новый безопасный режим работы с моделями AI Studio Build (**Build Safe Mode**): зачем он нужен, какие механизмы антибан-защиты в него встроены, как пользоваться новым интерфейсом, как подключать IDE и CLI-агентов (OpenCode, OpenDevin / OpenHands CLI, Claude Code, Codex CLI) и как развернуть проект локально через Docker или `.exe`.

---

## 1. Зачем нужен Build Safe Mode и как он устроен

В AIStudio2API есть два принципиально разных контура генерации:

1. **Standard (Playground)** — канал `GenerateContent`. Подходит для массовых циклов агентов, автотестов, длинных контекстов и фоновых воркеров.
2. **Build (`assistant` / `CodeAssistantOffline`)** — чат-панель AI Studio Build (модели с суффиксом `-build`).

### Почему обычный Build без защит рискован для аккаунта
- **Эмуляция tool calling через `ask_question`:** у `CodeAssistantOffline` нет нативного поля клиентских функций. Для работы инструментов прокси вписывает схемы функций в текстовую инструкцию (`field 9`), просит модель вывести блок ```` ```function_calls ```` и завершить ход встроенным инструментом `ask_question`. Длинные автономные циклы (30+ шагов подряд) создают аномальный паттерн в телеметрии Google.
- **Ограничение 24 KB на `field 9`:** при переполнении прокси прикрепляет служебные `.txt`-файлы через `/_/upload`, что нетипично для обычного пользователя Build.
- **Апплеты в Google Drive:** на каждый аккаунт создаётся реальный апплет (`CreateApplet`). Частые пересоздания апплетов или шаблонные заголовки (`Untitled`) выглядят как автоматизация.
- **Смешивание трафика:** без изоляции обычный ключ или основной аккаунт может случайно принять агентский цикл прямо в Build.

### Как работает Build Safe Mode

Каждый запрос проходит через 7-уровневый защитный конвейер до обращения к `CodeAssistantOffline`:

```text
Клиент (OpenCode / OpenDevin CLI / SDK)
   │
   ├─► 1. URL Prefix Middleware (/build/v1/* → Safe Chat, /build/agent/v1/* → Coding Agent)
   │
   ├─► 2. Auth & Scope Check (постоянное время проверки bld_ ключа: Standard / Hybrid / Build-only)
   │      • Фильтр каталога /v1/models: клиент видит только разрешённые ключу модели
   │      • Strict Isolation: обычный PROXY_API_KEY блокируется на -build (HTTP 403),
   │        а Build-only ключ блокируется на Playground (HTTP 403)
   │
   ├─► 3. Route & Profile Resolver (разбор -build, -build-agent и thinking (high/medium/low/minimal))
   │
   ├─► 4. Safe Chat vs Coding Agent Policy
   │      • Safe Chat (-build): при наличии клиентских tools → HTTP 400 (reject) или вырезание (strip)
   │      • Coding Agent (-build-agent): требует allow_coding_agent=true у ключа + лимит шагов за 5 мин
   │
   ├─► 5. Account Isolation Filter (только аккаунты с ручным opt-in и без карантина;
   │      аккаунты с build_only=true исключаются из Playground)
   │
   ├─► 6. Anti-Ban Guardrails (пауза + случайный jitter, скользящие лимиты час/сутки,
   │      лимиты контекста, ротация апплетов с естественными названиями и кулдауном)
   │
   └─► 7. Circuit Breaker (авто-карантин аккаунта при HTTP 403 / verification или серии malformed ответов)
```

---

## 2. Встроенные уровни защиты (пресет по умолчанию — Maximum Protection)

По умолчанию главный рубильник **выключен (`Standby`)**, а при включении активен пресет **Maximum Protection**:

| № | Защита | Значение по умолчанию | Назначение |
| :--- | :--- | :--- | :--- |
| 1 | **Ручной opt-in + Build-only** | `build_enabled = false` на всех аккаунтах | Основной аккаунт никогда не используется в Build без явного разрешения; вспомогательные аккаунты можно полностью изолировать от Playground (`build_only = true`). |
| 2 | **Строгая изоляция ключей** | `strict_isolation = true` | Старый `PROXY_API_KEY` не может вызвать `-build`; ключ `Build only` не может вызвать Playground. |
| 3 | **Профили Safe Chat и Coding Agent** | `safe_chat_tool_policy = strip` | На маршруте `-build` клиентские инструменты по умолчанию безопасно вырезаются (чтобы CLI вроде OpenCode могли работать в Safe Chat; можно переключить на `reject` — HTTP 400). Мост `ask_question` включается только на `-build-agent` для ключей с флагом `Allow Coding Agent`. |
| 4 | **Человекоподобный pacing + jitter** | `25 сек` + `0..20 сек` | Выдерживает случайную паузу 25–45 сек между запросами одного аккаунта. |
| 5 | **Скользящие квоты и лимит агента** | `12/час`, `45/сутки`, `6 шагов / 5 мин` | Ограничивает общий объём и останавливает зацикленных кодинг-агентов до срабатывания антифрода. |
| 6 | **Лимит объёма контекста** | `120 KB` (Safe Chat), `240 KB` (Agent) | Предотвращает отправку гигантских дампов в `CodeAssistantOffline`. |
| 7 | **Гигиена апплетов Drive** | Ротация через `25 веток` или `12 часов`, кулдаун `60 мин` | Использует естественные заголовки (`Workspace Notes`, `API Prototype`, `Schema Workbench` и т.д.) и запрещает частые `CreateApplet`. |
| 8 | **Авто-карантин (Circuit Breaker)** | При `HTTP 403` / verification или `2` подряд `MALFORMED_FUNCTION_CALL` | Немедленно замораживает аккаунт для Build-запросов, не добивая его ретраями. |

---

## 3. Профили маршрутизации и выбор режима

| Как вызывается модель | Профиль | Клиентские `tools` | Уровень риска | Рекомендуемая роль |
| :--- | :--- | :--- | :--- | :--- |
| `<модель>` (напр. `gemini-2.5-pro`) | **Playground** | Нативные | Стандартный | Массовые воркеры, bash/тест-циклы, большие файлы |
| `<модель>-build` или `/build/v1` | **Safe Chat** | Вырезаются (или 400 при `reject`) | Минимальный | Архитектура, планирование, код-ревью, анализ багов |
| `<модель>-build-agent` или `/build/agent/v1` | **Coding Agent** | Под лимитом `6 шагов / 5 мин` | Контролируемый | Точечные правки кода в OpenCode / OpenDevin CLI |

Суффиксы глубины размышления сохраняются: например `gemini-2.5-pro-build(high)` или `gemini-2.5-pro-build-agent(medium)`.

---

## 4. Пошаговое руководство по новому интерфейсу

Откройте веб-консоль и выберите в левом меню вкладку **Build Safe Mode**.
В шапке вкладки всегда отображаются статус (`Standby` / `Active`), индикатор `Strict isolation`, кнопка **Refresh** и главный переключатель **Enable Build Safe Mode / Disable Build Safe Mode**.

Вкладка разделена на **5 подвкладок**:

### 4.1. `Overview & Safety` — Обзор и матрица применимости
- Показывает чеклист готовности (если ещё не выбран ни один Build-аккаунт или не создан API-ключ).
- **4 KPI-индикатора:** число готовых opt-in аккаунтов, активные ключи (`Hybrid` / `Build-only`), расход суточного бюджета Build и активный пресет защиты.
- **Hybrid routing & profile selection** — шпаргалка по трём маршрутам.
- **Safe applicability map** — практическая карта того, какие роли в мультиагентной системе безопаснее направлять в `-build`, какие в `-build-agent`, а какие оставлять в Playground.

### 4.2. `Accounts & Applets` — Изоляция аккаунтов и ротация апплетов
1. Найдите отдельный (желательно вспомогательный) аккаунт и включите чекбокс **Allow Build** (`Allowed`).
2. **Рекомендуется:** включите **Build only** (`Isolated`) — тогда этот аккаунт полностью выводится из Playground и используется исключительно для Build.
3. Отслеживайте счётчики **Usage (hr / day / 5m)** и название активного апплета (**Active Applet**).
4. Кнопка **Rotate applet** принудительно меняет апплет на новый с нейтральным названием (с учётом минимального интервала создания — по умолчанию 180 минут).
5. Если сработал авто-карантин, после проверки аккаунта нажмите **Clear quarantine**.

### 4.3. `API Keys & Clients` — Ключи, генератор конфигов и тест маршрута
1. Нажмите **New Build / Hybrid key** и задайте параметры:
   - **Key name** — имя ключа (например, `OpenCode Multi-Agent` или `OpenDevin CLI`).
   - **Key scope:**
     - **Hybrid** *(рекомендуется)* — единый ключ `bld_...` для Playground + Build; переключение режима идёт через суффикс модели или URL-префикс.
     - **Build only** — ключ работает только с Build-моделями; Playground полностью заблокирован.
   - **Allow Coding Agent** — разрешает `-build-agent` и `/build/agent/v1` (для Safe Chat оставьте выключенным).
   - **Allow web search** — разрешает встроенный поиск `search_web`.
   - **Pin to specific opt-in accounts** — опциональная привязка ключа к выбранным аккаунтам.
2. Нажмите **Generate API key**. В таблице ключ можно показать/скрыть, скопировать, отредактировать, временно отключить или удалить.
3. В блоке **Client configuration generator**:
   - Выберите созданный ключ и базовую модель (`gemini-2.5-pro`, `gemini-2.5-flash` и т.д.).
   - Выберите **Addressing mode**:
     - **Unified `/v1` + suffix** — один `baseURL: .../v1`, режим выбирается суффиксом (`-build` / `-build-agent`). Оптимально для **OpenCode** и **OpenDevin / OpenHands CLI** с мультиролевой конфигурацией.
     - **Dedicated `/build/v1`** — выделенные адреса `/build/v1` (Safe Chat) и `/build/agent/v1` (Coding Agent) с чистым именем модели, если CLI-клиент не допускает нестандартные суффиксы.
   - Переключитесь на нужный клиент (**OpenCode**, **OpenDevin / OpenHands CLI**, **Claude Code**, **Codex CLI**, **Cherry Studio**, **cURL / SDK**) и нажмите **Copy config**.
4. В блоке **Live route & safety guard check** выберите тестовый маршрут (по умолчанию `gemini-2.5-pro-build (Build Safe Chat)`), при необходимости поставьте галочку **Simulate client tools** и нажмите **Run route test**, чтобы заранее увидеть решение защиты и список видимых клиенту моделей.

### 4.4. `Safety Guardrails` — Настройка антибан-лимитов
- Быстрое переключение пресетов: **Maximum Protection**, **Balanced**, **Custom**.
- Переключатель **Strict Playground / Build key isolation**.
- Тонкая настройка пауз (`Min delay`, `Random jitter`), квот (`Hourly cap`, `Daily cap`), ротации апплетов (`Max trajectories`, `Max age`, `Create cooldown`), лимитов агента (`Agent steps / 5m`, `Safe Chat cap KB`, `Agent cap KB`), политики инструментов в Safe Chat (`Reject with HTTP 400` / `Strip client tools`) и авто-карантина.
- После изменений нажмите **Save guardrails** (есть клиентская и серверная валидация границ).

### 4.5. `Security Log` — Журнал безопасности
- Отображает события в реальном времени с фильтрами по категориям: `All`, `Auth & Scope`, `Profile`, `Pacing`, `Quota`, `Applets`, `Quarantine`, `Config`.
- Кнопка **Clear log** очищает журнал.

### Рекомендуемая схема для мультиагентных систем (OpenDevin / OpenCode)
- Один **Hybrid-ключ** `bld_...` на всю систему.
- **Planner / Architect / Code Reviewer** → `gemini-2.5-pro-build` (Safe Chat, минимальный риск).
- **Точечный рефакторинг кода** → `gemini-2.5-pro-build-agent` (Coding Agent, до 6 шагов за 5 минут).
- **Bash-воркер / автотесты / длинные циклы** → `gemini-2.5-pro` (Playground, не расходует лимит Build).

---

## 5. Локальная установка и сборка (Docker и Windows `.exe`)

> **Важно:** в `docker-compose.yml` по умолчанию указана строка `image: ghcr.io/mag1cfall/aistudio2api:latest` — это образ оригинального репозитория **без** Build Safe Mode. Для тестирования нового функционала необходимо собирать образ или бинарник **из локальных исходников**.

### Вариант А: Запуск через Docker (Linux / macOS / Windows)

1. Создайте папку `data` и файл `data/.env` с включённым входом в веб-консоль (в Docker-контейнере запросы с `127.0.0.1` приходят через мост Docker и считаются внешними, поэтому без `ADMIN_AUTH_ENABLED=true` консоль вернёт ошибку доступа):
   ```bash
   mkdir -p data
   cat > data/.env <<'EOF'
   ADMIN_AUTH_ENABLED=true
   ADMIN_USERNAME=admin
   ADMIN_PASSWORD=задайте_пароль_консоли
   PROXY_API_KEY=задайте_api_ключ
   EOF
   ```
   В Windows PowerShell:
   ```powershell
   mkdir data -Force
   [System.IO.File]::WriteAllText("$PWD\data\.env", "ADMIN_AUTH_ENABLED=true`nADMIN_USERNAME=admin`nADMIN_PASSWORD=your_password`nPROXY_API_KEY=your_api_key`n")
   ```
2. Откройте терминал в корне репозитория и соберите локальный образ:
   ```bash
   docker build -t aistudio2api:build-safe .
   ```
3. Запустите контейнер с сохранением данных в `./data`:
   ```bash
   docker run -d \
     --name aistudio2api \
     --restart unless-stopped \
     --init \
     -p 2048:2048 \
     -p 2050:2050 \
     -v "$(pwd)/data:/data" \
     aistudio2api:build-safe
   ```
   *(В Windows PowerShell замените `"$(pwd)/data:/data"` на `"${PWD}\data:/data"`.)*
4. Либо в `docker-compose.yml` замените `image: ghcr.io/mag1cfall/aistudio2api:latest` на `image: aistudio2api:build-safe` и выполните:
   ```bash
   docker compose up -d --build
   ```
5. Откройте в браузере **`http://127.0.0.1:2048`**, войдите с логином `admin` и паролем из `ADMIN_PASSWORD`, добавьте тестовый аккаунт во вкладке **Accounts**, нажмите **Start service** и перейдите в **Build Safe Mode**.

---

### Вариант Б: Сборка Windows `.exe`

Проект компилируется с `CGO_ENABLED=1` и статически линкует предсобранные библиотеки **SpiderMonkey** (`internal/waa`) и **libwebp** (`internal/imagecodec`).

#### Способ Б1 — Кросс-компиляция в WSL2 Ubuntu / Linux (повторяет `.github/workflows/build.yml`)
1. Установите **Node.js 22+**, **Go 1.27+**, `curl`, `tar`, `xz-utils`, `jq`.
2. Соберите встроенный веб-интерфейс:
   ```bash
   cd web
   npm ci
   npm run build
   cd ..
   ```
3. Запустите Go-тесты нового модуля:
   ```bash
   go test ./internal/aistudio -run TestBuildGuard -v
   ```
4. Скачайте компилятор `llvm-mingw` и статические библиотеки под `windows-amd64`:
   ```bash
   mkdir -p /tmp/winbuild/spidermonkey /tmp/winbuild/libwebp

   curl -fsSL https://github.com/mstorsjo/llvm-mingw/releases/download/20261020/llvm-mingw-20261020-ucrt-ubuntu-22.04-x86_64.tar.xz \
     | tar -xJ -C /tmp/winbuild
   export PATH="/tmp/winbuild/llvm-mingw-20261020-ucrt-ubuntu-22.04-x86_64/bin:$PATH"

   curl -fsSL https://github.com/Mag1cFall/firefox/releases/download/v158.0.1-aistudio2api.2/spidermonkey-v158.0.1-aistudio2api.2-windows-amd64.tar.gz \
     | tar -xz -C /tmp/winbuild/spidermonkey

   curl -fsSL https://github.com/Mag1cFall/libwebp/releases/download/v1.6.0-aistudio2api.1/libwebp-v1.6.0-aistudio2api.1-windows-amd64.tar.gz \
     | tar -xz -C /tmp/winbuild/libwebp
   ```
5. Соберите `aistudio2api.exe`:
   - **Desktop-версия (окно + системный трей):**
     ```bash
     mkdir -p bin
     CGO_ENABLED=1 \
     CC=x86_64-w64-mingw32-clang \
     CXX=x86_64-w64-mingw32-clang++ \
     CGO_CPPFLAGS="-I/tmp/winbuild/spidermonkey/include -I/tmp/winbuild/libwebp/include" \
     CGO_LDFLAGS="-L/tmp/winbuild/spidermonkey/lib -L/tmp/winbuild/libwebp/lib" \
     GOOS=windows GOARCH=amd64 \
     go build -trimpath -tags desktop,production \
       -ldflags="-s -w -H windowsgui -extldflags '-Wl,--gc-sections -Wl,--icf=safe'" \
       -o bin/aistudio2api.exe ./cmd/aistudio2api
     ```
   - **Консольная CLI-версия (удобна для отладки в терминале):**
     ```bash
     CGO_ENABLED=1 \
     CC=x86_64-w64-mingw32-clang \
     CXX=x86_64-w64-mingw32-clang++ \
     CGO_CPPFLAGS="-I/tmp/winbuild/spidermonkey/include -I/tmp/winbuild/libwebp/include" \
     CGO_LDFLAGS="-L/tmp/winbuild/spidermonkey/lib -L/tmp/winbuild/libwebp/lib" \
     GOOS=windows GOARCH=amd64 \
     go build -trimpath -ldflags="-s -w" -o bin/aistudio2api-cli.exe ./cmd/aistudio2api
     ```
6. Перенесите `bin/aistudio2api.exe` в отдельную папку на Windows и запустите (данные `auth/`, `runtime/` и `.env` создадутся рядом с `.exe`).

#### Способ Б2 — Сборка `.exe` через GitHub Actions
Отправьте изменения в свой форк на GitHub и запустите вручную **Actions → Build And Release → Run workflow** (или создайте тег `v*`) — джоба `build-windows` соберёт готовый `aistudio2api.exe`.

#### Способ Б3 — Быстрый просмотр интерфейса без Go (Node.js preview server)
```bash
npm install
npm --workspace web ci
npm run build
npm start
# Откройте http://127.0.0.1:3000
```
