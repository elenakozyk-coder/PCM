# Синхронізація складських залишків — 8 листопада 2026

## Що реалізовано

Власник явно вмикає Prom для окремого складського SKU на сторінці `/#inventory`. Всі прив’язки вимкнені за замовчуванням; міграція не вмикає жоден існуючий товар. Після увімкнення коригування, резервування, скасування, expiry, відвантаження, повернення й активація складу змінюють версію завдання в тій самій DB-транзакції, що й складський рух.

`StockSyncTarget` — прив’язка та збережений outbox актуального стану. Швидкі зміни об’єднуються в нову `desired_version`; одна застаріла кількість не створює нескінченну чергу POST. Історія рухів зберігається в StockLedger, а кожний результат доставки — у SyncLog `prom_stock` та XLSX/CSV-журналі.

Доступна кількість — сума `available_quantity` активних складів; reserved, неактивні склади й довільні старі атрибути в цей підсумок не входять. Нуль означає «немає в наявності». Перше увімкнення/нова прив’язка з нулем потребує окремого підтвердження власника.

## Налаштування через UI

1. Збережіть токен Prom в «Інтеграціях». Його окрема перевірка доступна там само.
2. Перевірте й підтвердьте картку через чинний review/export flow каталогу. Для кожного SKU створіть складський варіант і внесіть правильний залишок.
3. У «Залишках» натисніть `Prom.ua`, вкажіть ID існуючого звичайного товару Prom і ввімкніть автоматичну передачу. За нульового доступного залишку підтвердьте відсутність окремо.
4. У вкладці «Prom.ua залишки» переглядайте статус, останню підтверджену кількість і повідомлення. Кнопка «Оновити» отримує поточний стан черги.
5. Owner/Boss керує прив’язками й відновленням. Manager/Worker можуть переглядати стан, але не вмикати зовнішню передачу. Header-симулятор не змінює цих прав.

Після першого увімкнення контентні редагування картки не зупиняють автоматичне зменшення доступного залишку. Зміна SKU, токена або прав власника зупиняє роботу до перевірки прив’язки. Під час читання/відправки заміна токена та переналаштування блокуються.

«У черзі» — локальний receipt приймання завдання, не зелений статус Prom. «Підтверджено Prom» з’являється після перевіреного API receipt або GET, який уже повернув потрібну кількість і наявність без нового POST.

## Контракт Prom

Перевірено [офіційний OpenAPI](https://public-api.docs.prom.ua/documentation/index.yaml), [метод редагування](https://public-api.docs.prom.ua/documentation/Products/paths/PostProduct.yaml) та [схему payload](https://public-api.docs.prom.ua/documentation/Products/schemas/PostProductRequestBody.yaml) 8 листопада 2026.

Операція читає `/products/{id}` і перевіряє ID, точний SKU, `is_variation=false`, відсутність `variation_base_id`. Далі надсилає тільки:

```json
[
  {
    "id": 123,
    "quantity_in_stock": 5,
    "in_stock": true,
    "presence": "available"
  }
]
```

POST виконується на `/products/edit`. За нуля — `in_stock=false`, `presence=not_available`. Ціна, назва, опис, фото, валюта, SKU й publication `status` у payload відсутні. Створення нового товару цим шляхом не реалізоване.

Офіційна схема обмежує запис кількості для різновидів з успадкованою наявністю. Перша версія PCM консервативно зупиняє всі Prom-різновиди та відповіді без явного `is_variation=false`; кероване mapping таких товарів — наступний етап.

## Worker, pacing і збої

`stock-sync` є у спільному worker runtime локального combined mode та окремого production worker. Під час HTTP немає відкритої DB-транзакції/утримуваного pool connection. Перед POST повторно перевіряються lockdown, права чинного Boss, SKU та fingerprint токена.

`PromStockGate` серіалізує stock-sync операції всіх workspace з однаковим токеном. Приватний SHA-256 fingerprint не повертається в API. Локальна пауза PCM — щонайменше 5 секунд між завершенням однієї операції та наступною; одна операція може включати GET і POST. Це не офіційна квота Prom і не спільний scheduler для всіх старих content/import конекторів.

- Безпечне читання після network/503 та явний POST 429 отримують збережені паузи 5/10/15 хвилин з jitter і нижньою межею Retry-After. Редагування залишку не скидає cooldown.
- Після вичерпання спроб потрібен ручний resume. Надто довгий Retry-After ставить shared stock-channel на ручну паузу; відновлення потребує перевірки строку/лімітів, а не автоматичного скорочення очікування.
- Timeout, 5xx, некоректний receipt або падіння worker після підготовки POST дають `unknown`. Нові складські рухи зберігають нову версію, але не відновлюють такий POST автоматично.
- Власник має звірити попередню кількість у кабінеті Prom. Після cooldown можна явно відновити відправку актуального стану або підтвердити звірку й вимкнути синхронізацію без нового POST. Другий варіант працює також після заміни/втрати токена.
- Expired lease читання без підготовки POST відновлюється безпечно. Expired lease відправки стає `unknown`. Одночасні зміни під час успішного POST залишають наступну версію в черзі.
- Конкретні помилки SKU потрапляють у журнал, токен редагується як `[REDACTED]`. DB outage залишає durable intent/lease для відновлення.

Без remote idempotency key/operation receipt неможливо довести відсутність дуже пізньої обробки на стороні Prom лише локальним timeout. Саме тому `unknown` вимагає ручної звірки. Модель не обіцяє exactly-once доставку чи зовнішній SLA 0,1 секунди.

## XML та інші канали

Для карток зі складським варіантом XML builder читає доступний підсумок активних складів одним aggregate query, а не старий `attributes.stock_quantity`. Для карток без складського обліку лишається чинний формат атрибутів.

Погодинний snapshot/caching контракт фідів збережено. Зміна резерву не скидає hourly deadline й не створює DDoS оновленнями. Це забезпечує нову кількість у наступному XML-знімку для Prom/Rozetka/Allo, але не означає прямий API цих інших каналів чи миттєве отримання фіда маркетплейсом.

## API та міграція

Базовий шлях — `/api/v1/workspaces/{workspace_id}/inventory`:

- `GET /stock-sync`: `variant_id`, `q`, `offset`, `limit`; без токенів, credential hashes та lease IDs.
- `PUT /variants/{variant_id}/stock-sync/prom`: `remote_id`, `enabled`, `acknowledge_zero=false`.
- `POST /stock-sync/{id}/retry`: `acknowledge_unknown=false`, `acknowledge_rate_limit=false`, `disable_after_review=false`.

Revision `20261108_11` додає тільки `pcm_stock_sync_targets` та `pcm_prom_stock_gates`. Зупиніть API/workers, зробіть backup, потім виконайте:

```powershell
.venv-server/Scripts/python.exe scripts/backup_local.py
.venv-server/Scripts/python.exe -m alembic upgrade head
.venv-server/Scripts/python.exe -m app.worker --check
```

Downgrade відмовляє, якщо є stock-sync state; він не повинен стирати невизначені доставки. Старі товари, ledger, резерви та секрети не перезаписуються.

## Перевірка й наступні межі

Тести охоплюють atomic outbox/rollback, coalescing, паралельні workspace з одним токеном, stale leases, невідомі доставки, token/SKU/role/lockdown перевірки, native PostgreSQL і відновлення UI. Зведення — [verification](roadmap/stock-sync-verification-2026-11-08.json).

Живий sandbox Prom та production deploy цим етапом не виконувались. Потрібні order ingest, outbox подій замовлень, обробка конфліктів зовнішніх checkout, mapping різновидів, спільні квоти всіх конекторів і load-тести 10k/50k. Google-реєстрацію окремо заплановано в [AUTH-G01](roadmap/google-registration.md).
