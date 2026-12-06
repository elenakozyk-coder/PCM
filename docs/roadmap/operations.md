# Експлуатація після звірки дорожньої карти

## Секрети

`ENCRYPTION_KEY` — окремий base64-ключ із 32 випадкових байтів для AES-256-GCM. Він не повинен збігатися з JWT-секретом. Production перевіряє його на запуску; Compose не стартує без явного значення. Local mode автоматично створює `.runtime/encryption.secret`. `JWT_SECRET` і старий `.runtime/jwt.secret` не змінюються при цьому оновленні.

API-ключі, TOTP-секрети, зашифровані payload-и безпекових повідомлень і capability-токени фідів використовують один версійований envelope-контракт. Нові записи починаються з `pcm:aes256gcm:v1:`; старий Fernet читається для сумісності, але більше не використовується для запису.

Перед оновленням існуючого середовища:

1. Зупинити API та workers, зберегти БД і чинні key-файли/secret-manager values. Для локальної SQLite доступний `scripts/backup_local.py`; PostgreSQL потребує свого перевіреного backup/restore-процесу.
2. Зберегти чинний JWT-секрет: він потрібен, щоб прочитати legacy Fernet. Налаштувати незалежний AES-ключ у захищеному environment.
3. Виконати перевірку без зміни даних:

   ```powershell
   .venv-server/Scripts/python.exe scripts/upgrade_secret_encryption.py
   ```

4. Для атомарного перешифрування legacy значень:

   ```powershell
   .venv-server/Scripts/python.exe scripts/upgrade_secret_encryption.py --apply
   .venv-server/Scripts/python.exe scripts/upgrade_secret_encryption.py
   ```

5. Переконатися, що `legacy=0`, після чого запустити API/workers. Лише після цього можна окремо планувати ротацію JWT. Втрата AES-ключа робить нові envelope-и нечитабельними; зміна самого `ENCRYPTION_KEY` не є міграцією даних.

CLI виводить тільки лічильники. При пошкодженому секреті транзакція відкачується повністю. Це алгоритмічна міграція envelope-ів, а не універсальний KMS key-ring. На локальній робочій БД 1 листопада з backup-ами виконано міграцію одного секрету; кінцева перевірка: 1 current, 0 legacy. Приклади CI-ключів не підходять для production.

Шифрування не обмежує адміністратора, який одночасно має БД і runtime key. Вимога «розробники не мають доступу» потребує IAM, розділення повноважень, KMS/secret manager та журналу production-доступу.

## API та workers

Локальний запуск збережено:

```powershell
.venv-server/Scripts/python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

За замовчуванням локальний `RUN_WORKERS=true` вмикає combined mode. Для окремого worker-процесу API запускають із `RUN_WORKERS=false`, потім:

```powershell
.venv-server/Scripts/python.exe -m app.worker --check
.venv-server/Scripts/python.exe -m app.worker
```

`--check` перевіряє ключі, конфігурацію та необхідні таблиці, не запускаючи jobs. Production Compose вже містить окремі `app` і `worker`; обидва використовують ті самі БД, ключі та private-image volume. Не вмикати фонові цикли також у кожному Uvicorn-процесі. `QUEUE_CONCURRENCY` задає кількість задач для кожного з двох AI-контурів, а не загальний ліміт API провайдера. Глобальний scheduler квот маркетплейсу ще належить додати.

Worker оновлює heartbeat кожні 5 секунд. Неочікуване завершення фонового циклу завершує worker для перезапуску; SIGTERM скасовує задачі керовано. Docker healthcheck перевіряє heartbeat. Сам статус Docker `unhealthy` не є автоматичним перезапуском контейнера — його має обробляти моніторинг/оркестратор.

## Перевірка товарів перед експортом

- `POST /api/v1/workspaces/{workspace_id}/exports/validate` приймає `card_ids` і `destinations` (`xlsx`, `csv`, `google_sheets`, `prom`). Повертає channel errors, SKU checks, warnings та `local_only=true`.
- Перевірка не підтверджує картки й не викликає зовнішні API. Вона не гарантує проходження модерації маркетплейсу.
- Чинний UI після неї використовує `POST /products/review` з `card_ids` і словником `versions`. Якщо картку змінив інший менеджер, вся вибірка отримує 409 без часткового підтвердження. Успішна відповідь повертає поточні підтверджені версії.
- Після конфлікту потрібно оновити каталог, перевірити та вибрати рядки повторно. Старий `/products/confirm` збережений для сумісності API-клієнтів і підтверджує поточний стан; нові інтеграції мають використовувати version-bound `/review`.
- Поточні **локальні** межі PCM: 500 карток у вибірці, 50 у прямому Prom sync. Вони не видаються за офіційні квоти Prom і не означають реалізацію bulk update 50k.

## Повторні спроби

Prom HTTP-відповідь має загальний timeout 20 секунд і межу 8 MiB; одна пряма операція має загальний мережевий budget. Для read-import після 429/5xx/мережевого збою worker записує `next_attempt`: 5/10/15 хвилин плюс jitter. `Retry-After` може збільшити затримку. Після вичерпання спроб або занадто довгої паузи потрібне ручне відновлення з тим самим курсором.

Невизначений результат POST позначається `unknown`; подальші SKU цього пакета не надсилаються. Автоматична повторна відправка такого запису не виконується. Спочатку перевіряють receipt/журнал і канал призначення.

## CI та випуск

[Workflow](../../.github/workflows/ci.yml) перевіряє SQLite/PostgreSQL, Redis connectivity, unit-тести, актуальний single-file UI, dependency advisories та збирає обидва Docker target після gate-ів. Локально перевірено workflow через actionlint і Compose config, а також managed Playwright server mode. GitHub runner та Linux Docker build виконуватимуться після публікації змін; Docker Engine локально відсутній.

Потрібно налаштувати required checks/branch protection у репозиторії. Production release потребує конкретного хоста, HTTPS, погоджених цін і sandbox-перевірок. Ця зміна не публікує образи, не запускає production deploy і не надсилає реальних товарів чи платежів у зовнішні сервіси.
