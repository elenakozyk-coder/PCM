# SKU PRIM — реалізація SaaS

## Що доступно

Frontend: React 19, TypeScript, Vite, Tailwind CSS, Lucide, React Hot Toast, IndexedDB (`idb`). Backend: FastAPI, SQLAlchemy, Pydantic, JWT, Alembic. PostgreSQL — основна база для розгортання SaaS; SQLite залишається локальним режимом. Платіжного шлюзу немає, відповідно до завдання.

| Частина | Реалізація |
| --- | --- |
| Доступ | Email/пароль із BCrypt, активація без OTP для beta; Google OAuth з PKCE/state/nonce; JWT у HttpOnly cookie та пам’яті вкладки, відкликання сесій |
| Пробний вхід | Окремий простір, 2 години, 25 SKU, до 5 фото за пакет, обмеження частоти, заборона зовнішнього експорту і зміни тарифу |
| Онбординг | Обов'язкове підтвердження бібліотеки знань перед доступом до каталогу |
| Простори | Контекст ФОП/Company, назва, перемикання, перевірка членства на кожному маршруті |
| Команда PCM | Boss/Manager/Worker, місця 1/1/3, 1/3/5, 1/10/7, запрошення за email, серверні права та заявки на додаткові місця; [новий план, фаза 1](pcm-phase-1.md) |
| Життєвий цикл товару | Динамічні JSONB у PostgreSQL, SEO TEXT[], аудит змін і 30-денний кошик із перевіркою квоти при відновленні |
| Тарифи | LITE €19/5000, STANDARD €29/12000, PRO €49/30000; збереження MCP, серверний контроль SKU й зниження тарифу |
| Каталог | Редагування назви/опису/ціни в комірці, версії для конфліктів змін, пошук, пагінація, вибір рядків |
| UX | Світла/темна тема, прев'ю через `setTimeout(2000)`, drawer експорту, Ctrl/Cmd+Enter, Escape, toast, адаптивне меню |
| AI | Два режими, вибір полів, Claude Vision зі структурованим JSON, перевірка теми/Pydantic, очищення markdown, Tenacity retry для 429/тимчасових 5xx |
| Пакети | До 60 фото, стиснення JPEG до 1600 px в браузері, черга в БД, кілька worker-корутин, SSE, відновлення протермінованих lease |
| Експорт | XLSX, CSV, Google Sheets append/RAW, пряме JSON-оновлення існуючих товарів Prom; додатковий YML через import_file API |
| Імпорт постачальників | XLSX/CSV/XML/YML, зіставлення колонок, попередня перевірка, три режими за SKU, серверна черга пакетами по 100, історія й звіти помилок; [фаза 7](phase-7-supplier-imports.md) |
| Журнал | Знімки карток, результати каналів, розміри й вага, примітки; зелені успіхи й жовті помилки/відсутні дані |
| Чернетки | IndexedDB за user/workspace/card/field; локальний сервер з SQLite; Alembic для версій схеми |

Старий каталог у таблиці `products` збережений. Нові робочі простори використовують `saas_cards`; старі записи не призначаються довільному новому користувачу. Джерела імпорту й результати його рядків зберігаються окремо в `saas_supplier_imports` / `saas_supplier_import_rows`, з доступом лише через простір. Старий API вимкнений за замовчуванням (`ENABLE_LEGACY_API=false`) та заборонений поза local-режимом. Старі public upload URLs також закриті. Нова фотографія доступна лише через перевірку членства у просторі.

## Локальний запуск Windows

Порт 8000 уже може бути зайнятий поточним сервером. Перевірте `http://127.0.0.1:8000/api/health` перед повторним запуском.

```powershell
Set-Location 'C:\Users\Ілля\OneDrive\Έγγραφα\GitHub\sku-prim'
& .\scripts\start-local.ps1
```

Скрипт перевіряє порт, використовує Python 3.13, встановлює залежності, збирає frontend, створює резервну копію локальної бази, виконує міграції та запускає Uvicorn. Він підтримує `-SkipInstall` і `-SkipFrontend`. Старий `.venv` із відсутнім Python 3.14 не використовується.

Ручний еквівалент:

```powershell
py -3.13 -m venv .venv-server
& .\.venv-server\Scripts\python.exe -m pip install -r requirements.txt
# Потрібні Node.js 22+ і Corepack:
corepack pnpm --dir frontend install --frozen-lockfile
corepack pnpm --dir frontend build
& .\.venv-server\Scripts\python.exe scripts/backup_local.py
& .\.venv-server\Scripts\python.exe -m alembic upgrade head
& .\.venv-server\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

UI: `/`. OpenAPI: `/docs`. Health: `/api/health`. Нові маршрути — `/api/v1/`. Для frontend dev-сервера: `corepack pnpm --dir frontend dev`; Vite проксує `/api` до порту 8000.

## Підключення зовнішніх сервісів

Реєстрація та вхід за email/паролем уже працюють без зовнішнього сервісу: у beta новий акаунт одразу активний і не проходить OTP. [Деталі авторизації](password-auth.md). Налаштуйте значення інших інтеграцій у `.env`, не комітьте секрети. Налаштованість відображається в UI; коди підтвердження не показуються в браузері.

* **Email:** `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `SMTP_STARTTLS`. Для сервісу з портом 587 використовується STARTTLS. Коди живуть 10 хвилин, зберігаються як keyed hash, мають 5 спроб і ліміти запитів.
* **Google OAuth:** `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `PUBLIC_URL`. Дозволений callback у Google Console: `{PUBLIC_URL}/api/v1/auth/google/callback`. Відкривайте UI саме через цей origin; localhost і 127.0.0.1 мають різні cookies. Для Vite використовуйте його browser origin як PUBLIC_URL.
* **Claude:** `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL`. Claude 3.5 Sonnet припинив роботу 28.10.2025; default `claude-sonnet-5-5` відповідає поточній рекомендованій заміні Anthropic. Доступність моделі у вашому акаунті не перевірена. Вибрана модель не підмінюється потай; retired 3.5 дає явну помилку. Налаштування двох режимів, guardrails і metadata checker описані у [фазі 5](phase-5-ai-generation.md).
* **Google Sheets:** `GOOGLE_APPLICATION_CREDENTIALS` — шлях до service-account JSON на сервері. Додайте email service account як редактора потрібної таблиці. У налаштуваннях простору збережіть ID/URL і назву аркуша, потім натисніть «Підготувати аркуш». Інша існуюча шапка не перезаписується. Токен кешується в процесі; discovery HTTP client створюється окремо для кожного виклику.
* **Prom:** додайте API-токен конкретного кабінету в налаштуваннях простору або секції Prom.ua API Sync. Він зберігається зашифрованим і не повертається клієнту. [Прямий JSON API](prom-direct-api.md) оновлює назву, опис і ціну існуючих товарів через `POST /products/edit`; показує результат кожного SKU й перевіряє ID/валюту. Створення нових товарів і редагування фото не входять у цей публічний метод. Додатковий `POST /products/import_file` приймає YML; `pending` означає лише приймання, а остаточний статус перевіряється окремою кнопкою. Приватні фото не стають публічними автоматично.

## PostgreSQL і Docker

Встановіть Docker Desktop. У `.env` задайте URL-safe `POSTGRES_PASSWORD`. Для локального Compose залиште `ENVIRONMENT=local`, `COOKIE_SECURE=false`, `PUBLIC_URL=http://127.0.0.1:8000`.

```powershell
docker compose up --build -d
```

Compose запускає PostgreSQL 17, одноразовий Alembic migration job і FastAPI з двома процесами. PostgreSQL не публікується на хост. Фото зберігаються в окремому volume, база — у власному volume. Якщо на хості вже працює Python-сервер на 8000, спочатку зупиніть саме його.

Для зовнішнього SaaS: `ENVIRONMENT=production`, сильний випадковий `JWT_SECRET` (мінімум 32 символи), `COOKIE_SECURE=true`, `PUBLIC_URL=https://ваш-домен`, PostgreSQL `DATABASE_URL`, точний `CORS_ORIGINS`. Startup відмовляється запускати production зі SQLite або без HTTPS-настройок. TLS завершуйте на вашому ingress/reverse proxy; `deploy/nginx.conf` — основа proxy-конфігурації, TLS-сертифікатів у репозиторії немає. Конфігурація Compose/Docker не була виконана на цій машині: Docker тут відсутній. Нативну схему, міграції й основні API перевірено на окремому PostgreSQL 17.11 під час фази PCM 1; виробниче перенесення даних і Compose deployment залишаються окремою перевіркою.

У local-режимі JWT key генерується в `.runtime/jwt.secret`. Для production задавайте секрет через менеджер секретів. Поточні інтеграційні токени зашифровані ключем, похідним від JWT_SECRET: його ротація вимагає повторного збереження API-токенів. Зберігайте ключ і резервні копії відповідно до політик доступу вашого середовища.

## Межі бета-версії та експлуатація

* Платежі навмисно відкладено. Власник простору зараз може змінити тариф без списання коштів; UI явно позначає beta-режим. Перед продажем підписок потрібна активація тарифів через перевірені платіжні події.
* «10 маркетплейсів», Rozetka parser, автоматичне оновлення раз на годину та supplier links відображають задану тарифну матрицю. У цьому завданні реалізовані канали Excel/CSV/Sheets/Prom; автоматичний парсер Rozetka, решта marketplace adapters та планувальник supplier feeds не реалізовані й не видаються за підключені.
* MCP-прапорець відкриває розширений AI-режим app copilot. Базові навігаційні команди доступні без MCP і без API-ключа; вони не використовують Claude. Це не відкритий MCP server для зовнішніх клієнтів. Подробиці — у [фазі 6](phase-6-copilot.md).
* AI-дії перевіряються на сервері й у фронтенді: дозволено лише п’ять внутрішніх маршрутів та відкриття форми простору. AI не створює простір і не публікує товар без вашої дії. System prompt — обмеження моделі, а не доказ безпомилкової класифікації кожного можливого запиту.
* Черга зберігає стан у БД. Lease — 5 хвилин, AI timeout — 180 секунд. Після аварійного перезапуску незавершена AI-операція може повторитися після lease: можливий повторний платний запит. Commit результату перевіряє власника lease й не створює дві картки для одного item.
* Ідемпотентність синхронізації забезпечує workspace + request_key + fingerprint. Невизначену доставку не повторюємо автоматично. Якщо процес упав після приймання зовнішнім сервісом, перевіряйте сервіс перед ручним повтором. Завислий ExportRun лишається `running` як захист від дублювання; автоматичного reconcile для нього немає.
* Google Sheets append повторюється лише після явного 429. Мережевий timeout може означати доставку рядків — це `unknown`, не хибний успіх.
* У журналі експорту зелений означає успішну подію з повними фізичними даними. Жовтий — помилка або відсутній штрихкод/розміри/вага; текст уточнює, чи доставку виконано, але дані неповні. Канал «Імпорт постачальника» позначає зеленим успішний запис у каталог, жовтим — помилку рядка, сірим — пропуск; це не підтвердження доставки на маркетплейс.
* Вкладення `Лог. данні 17,11,23 .XLSX` не було надано. Відтворено вказані колонки, статуси й кольори; точне оформлення невідомого файла не заявляється.
* Дані простроченого гостя очищуються фоново після завершення доступу; приватні фото також видаляються. Для розгортання на кількох хостах підключіть спільне сховище `.runtime/images` або додайте object-storage adapter.
* Для генерації тіло запиту обмежено 128 МБ, окреме фото — 8 МБ після стиснення, зображення — 20 MP на сервері. Для імпорту постачальника діє 12 МіБ на multipart-запит і 10 МіБ на файл. Налаштуйте відповідні ліміти ingress. Ліміти частоти враховують `request.client.host`; за proxy довіряйте forwarded headers лише від відомих proxy.
* Веб-чернетки локальні для браузера і простору користувача, а не повноцінний офлайн sync engine. Локальний режим сервера використовує SQLite; окремої Electron-обгортки немає.

## Перевірка

```powershell
& .\.venv-server\Scripts\python.exe -m pytest tests -q
& .\.venv-server\Scripts\python.exe -m pip check
corepack pnpm --dir frontend test
corepack pnpm --dir frontend build
# Окрема база й сервер на 8001; браузер Edge:
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\test-browser.ps1
```

Тести перевіряють tenant isolation, онбординг, OTP і повторне використання коду, відкликання JWT, гостьові обмеження, конкурентне досягнення SKU-ліміту, optimistic locking, XLSX/CSV, кольори журналу, чергу 51 фото з трьома корутинами, SSE, приватні фото, стратегії експорту, перевірку статусу Prom та AI tool allowlist. Імпорт постачальників додатково перевіряється на 537 рядках із кількома транзакціями, відновленні, дублях, конфліктах версій, скасуванні та звітах. Браузерні тести використовують окремі гостьові й зареєстровані простори. Зовнішні API в тестах підмінені: реальна доставка email, Google OAuth, Claude, Sheets і Prom потребує налаштованих облікових даних.

Офіційні джерела: [Anthropic model deprecations](https://platform.claude.com/docs/en/about-claude/model-deprecations), [Vision](https://platform.claude.com/docs/en/build-with-claude/vision), [Tool use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview), [Google OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect), [Prom API](https://public-api.docs.prom.ua/).
