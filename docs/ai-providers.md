# Gemini й OpenRouter для генерації товарів

Активна генерація каталогу використовує стратегію з `AI_PROVIDER` у серверному `.env`. Перемикання застосовується після перезапуску FastAPI. Ключі не передаються браузеру; наявні OpenAI/Anthropic credentials не видалено, але явний вибір Gemini/OpenRouter не переходить до них при помилці.

## Gemini — основний варіант

```dotenv
AI_PROVIDER="gemini"
GEMINI_API_KEY=""
GEMINI_MODEL="gemini-3.8-flash"
RUN_WORKERS=true
```

Отримайте ключ у [Google AI Studio](https://aistudio.google.com/api-keys) і вставте його **лише локально** в `GEMINI_API_KEY`. `.env` виключено з git. Після зміни перезапустіть `start-local.cmd`.

Використовується офіційний **`google-genai==2.31.0`**, а не застарілий `google-generativeai`: Google припинив підтримку попередніх бібліотек. `gemini-1.5-flash` більше не працює, тому початкове значення — `gemini-3.8-flash`. Застарілі 1.5/2.0 відхиляються до платного запиту. [Стан SDK](https://ai.google.dev/gemini-api/docs/libraries.md), [чинні моделі](https://ai.google.dev/gemini-api/docs/models).

Google документує безкоштовний рівень для input/output цієї Flash-моделі; фактичні ліміти й доступ залежать від проєкту. Додавання ключа платного Google-проєкту не переводить його в Free Tier. Перевірте білінг/квоти в AI Studio; код не активує платний тариф і не робить прихованих fallback-викликів. [Тарифи Google](https://ai.google.dev/gemini-api/docs/pricing).

## OpenRouter — окремий провайдер

```dotenv
AI_PROVIDER="openrouter"
OPENROUTER_API_KEY=""
OPENROUTER_MODEL="openrouter/free"
AI_FREE_ONLY=true
RUN_WORKERS=true
```

Ключ створюється в [OpenRouter Keys](https://openrouter.ai/settings/keys). `openrouter/free` підтримує текст/фото і вибирає сумісні безкоштовні моделі. При `AI_FREE_ONLY=true` дозволені тільки `openrouter/free` або конкретні моделі із суфіксом `:free`. Платний model ID відхиляється до HTTP-запиту. Параметр `require_parameters=true` вимагає підтримки структурованого JSON; якщо сумісних безкоштовних endpoint немає, користувач бачить помилку, резерв квитка повертається. Перехід до платної моделі або іншого AI-провайдера не виконується. [Free Router](https://openrouter.ai/openrouter/free), [Structured Outputs](https://openrouter.ai/docs/guides/features/structured-outputs).

`AI_FREE_ONLY` перевіряє ID моделі OpenRouter; він не керує білінгом Google або Anthropic. Лише явне `AI_PROVIDER=anthropic` чи режим старої сумісності `auto` використовують Claude у пакетній генерації. AI Magic підтримує Gemini/OpenRouter. Навігаційний Claude copilot і вимкнені старі OpenAI endpoints цим перемиканням не переписуються.

## Серверний сервіс

```python
from app.services.ai.vision import generate_product

# Це довірений серверний виклик. Публічний API має перевіряти членство й
# резервувати/завершувати AI-квиток, як /workspaces/{id}/ai/actions.
result = await generate_product(
    image="https://images.example.com/product.jpg",
    prompt="Опиши видимий товар українською та російською",
    draft={"sku": "000001", "price": "499.00", "currency": "UAH"},
)
product = result["product"]
warnings = result["warnings"]
```

`image` приймає `bytes`, чистий base64, `data:image/jpeg|png|webp;base64,…` або публічний HTTPS URL. URL має безпосередньо повертати фото на порту 443, без user/password і redirects. Завантаження обмежено 20 секундами/8 МіБ, локальні/приватні адреси блокуються, перевірені DNS IP використовуються без повторного resolve для сокета. Вміст перевіряється Pillow та перетворюється на JPEG. URL із реальними секретами/доступом до приватних систем для цього сервісу не потрібні.

Повертається словник `product` зі SKU, title, description, category, price, currency, attributes, translations.uk/ru, seo_tags, marketplaces, image_urls, габаритами та notes; поруч — `warnings`. Pydantic перевіряє результат, а HTML описів очищається. Власні SKU, фото, канали й введена ціна зберігаються. Сервіс сам не публікує картку.

## Файли й залежності

- `app/services/ai/gemini.py` — async SDK, JSON Schema, обмежені повтори 429/5xx.
- `app/services/ai/openrouter.py` — REST Vision та `response_format=json_schema`.
- `app/services/ai/vision.py` — вибір адаптера й універсальний `generate_product`.
- `app/services/ai/vision_contract.py` — спільний промпт, схема та mapping.
- `app/services/ai/image_input.py` — bytes/base64/HTTPS і перевірка фото.
- `app/config.py`, `.env.example`, `requirements.txt` — конфігурація й пакети.

Установка з кореня проєкту:

```powershell
.\.venv-server\Scripts\python.exe -m pip install -r requirements.txt
.\.venv-server\Scripts\python.exe -m pip check
.\.venv-server\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Для SDK оновлено сумісні Pydantic (`2.12.5`) та httpx (`0.28.1`); додано `google-genai==2.31.0` й `aiohttp>=3.12,<4`. Резервування/повернення квитків спільне для обох адаптерів. AI Magic запам’ятовує провайдера під час постановки в чергу, тому зміна `.env` не перенаправить уже створену дію до іншого сервісу. Після реальної помилки потрібна нова явна дія, а повторення невизначеного запиту використовує той самий ключ.

На момент реалізації обидва ключі відсутні. Автоматичні перевірки використовують mock transports/SDK-відповіді; вони перевіряють контракт інтеграції, а не доступ користувацького Google/OpenRouter акаунта.
