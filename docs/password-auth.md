# Реальні акаунти: email, пароль і JWT

Основний вхід працює через `/login`, реєстрація — через `/register`. Email-провайдер і OTP для парольної реєстрації не потрібні: за поточною beta-вимогою новий користувач одразу має `is_active=True`. Реєстрація автоматично відкриває його сесію. Бібліотека знань залишається окремим першим кроком перед каталогом.

## Модель і зв’язки

`saas_users` містить `id`, `email`, `hashed_password`, `full_name`, `account_type`, `workspace_id`, `is_active`, а також попередні поля Google/онбордингу. `name` — ORM-аліас `full_name` для сумісності профілю. Реєстрація приймає лише `FOP` або `Company`.

`workspace_id` — типовий простір користувача з FK та `ON DELETE SET NULL`. Власність у `Workspace.owner_id` і членство в `Membership` створюються разом із користувачем та сесією в одній транзакції. Саме членство перевіряє доступ до кожного каталогу; типовий простір не замінює цю перевірку. Наступні простори не перезаписують типовий.

Старі користувачі, назви, членства, сесії та товари зберігаються міграцією `20261017_03`. Типовий простір обирається лише серед наявних членств, переважно власний. Старі OTP/Google-акаунти мають `hashed_password=NULL`; повторна реєстрація з їхнім email не встановлює пароль і не перехоплює акаунт. Їхні попередні перевірені способи входу залишаються в backend API. Скидання/додавання пароля до такого акаунта потребуватиме окремого підтвердженого сценарію відновлення; універсального тестового пароля немає.

## Backend API

```text
POST /api/auth/register
POST /api/auth/login
GET  /api/auth/me
POST /api/auth/logout
```

Також працюють сумісні `/api/v1/auth/register`, `/login`, `/me` та `/logout`. Реєстрація приймає:

```json
{
  "email": "owner@example.com",
  "password": "Example-password-2026!",
  "confirm_password": "Example-password-2026!",
  "full_name": "Ірина Коваленко",
  "account_type": "Company",
  "workspace_name": "Моя компанія"
}
```

`workspace_name` необов’язковий у HTTP-контракті, типово «Мій робочий простір». Login приймає лише `email` та `password`. Register повертає HTTP 201, login — HTTP 200: `access_token`, `token_type="bearer"`, `user`, `workspaces`; також встановлюється cookie. `GET /me` відновлює цю саму сесію, не створюючи нового користувача/простір/JWT. Хеш пароля ніколи не входить у DTO.

Email нормалізується до нижнього регістру. Пароль зберігає пробіли; підтвердження перевіряється також на сервері. Мінімум — 8 символів, максимум — 72 байти UTF-8, NUL заборонений. Ліміт перевіряється до хешування, тому довгі паролі не обрізаються непомітно. [Контракт BCrypt у Passlib](https://passlib.readthedocs.io/en/stable/lib/passlib.hash.bcrypt.html) описує саме обмеження у байтах. Використано Passlib 1.7.4 і сумісний bcrypt 4.0.1, `$2b$`, cost 12 та випадкову сіль.

Неправильний пароль, невідомий email і неактивний акаунт мають однакову відповідь 401. Для невідомих акаунтів також виконується BCrypt-перевірка. Реєстрація обмежена 10 запитами/годину за IP; login — 30 за IP та 10 за email на 5 хвилин. Помилки мають стандартний формат `status`, `code`, `message`; валідація не повертає введені паролі.

## Сесія та frontend

JWT підписується PyJWT/HS256. Перевіряються підпис, строк дії, issuer, audience та обов’язкові `sub`, `sid`, `iat`, `exp`; потім — запис сесії в БД, відповідність користувача, відкликання та `is_active`. Термін звичайної сесії — 12 годин. Logout відкликає її в БД: збережений раніше Bearer після цього не працює.

Постійне збереження JWT — cookie `pim_session`, `HttpOnly`, `SameSite=Lax`, `Path=/`. `Secure` вмикає `COOKIE_SECURE=true` і є обов’язковим для production. JS тримає поточну копію токена лише в пам’яті вкладки; після перезавантаження `/me` відновлює її через cookie. JWT та паролі не пишуться у localStorage, sessionStorage чи IndexedDB.

`AuthProvider` керує загальним станом. HTTP-клієнт додає `Authorization: Bearer …` і cookies до JSON, multipart та завантажень. SSE і приватні зображення використовують cookie. Неправильний пароль показується як помилка форми; 401 приватного API очищує сесію та відкриває login. Мережевий збій дає окремий екран повторного підключення. Некоректна відповідь login не встановлює стан авторизованого користувача. Пізня відповідь оновлення сесії не відновлює її після виходу.

`ProtectedRoute` перенаправляє неавторизовані `/dashboard`, `/products` та старий `/#products` на `/login`. FastAPI віддає React shell також для прямого відкриття `/login` і `/register`. Після входу використовується наявний маршрут каталогу `/#products`. Усі приватні API захищені серверною залежністю `current_user` / `get_current_user`, незалежно від UI.

## Запуск і міграція

У корені проєкту, зупинивши попередній сервер у його терміналі:

```powershell
& .\.venv-server\Scripts\python.exe -m pip install -r requirements.txt
& .\.venv-server\Scripts\python.exe scripts/backup_local.py
& .\.venv-server\Scripts\python.exe -m alembic upgrade head
& .\.venv-server\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Повна збірка frontend і запуск — через `scripts/start-local.ps1`. Міграцію вже застосовано до локальної SQLite з резервною копією у `.runtime`. SQLAlchemy-модель і Alembic-міграція підтримують PostgreSQL через `DATABASE_URL` та наявний `psycopg`; [Compose і production-настройки](saas-implementation.md#postgresql-і-docker) описані окремо. На цій машині немає Docker/PostgreSQL, тому live-перевірка PostgreSQL не виконувалась. Наявний каталог SQLite автоматично не копіюється в іншу базу при зміні URL.

## Файли

| Частина | Файли |
| --- | --- |
| Модель, міграція | `app/models/saas.py`, `migrations/versions/20261017_03_password_auth.py` |
| Вхідні DTO, BCrypt | `app/schemas/auth.py`, `app/services/passwords.py` |
| JWT і приватний доступ | `app/services/security.py` |
| Маршрути | `app/routers/auth.py`, `app/main.py` |
| Акаунт і членство | `app/services/saas_core.py` |
| Форми | `frontend/src/Auth.tsx`, `Login.tsx`, `Register.tsx`, `PasswordField.tsx` |
| Контекст, guard, HTTP | `frontend/src/AuthContext.tsx`, `ProtectedRoute.tsx`, `api.ts`, `authSession.ts`, `main.tsx`, `App.tsx` |
| Перевірки | `tests/test_password_auth.py`, `frontend/src/api.test.ts`, `frontend/src/authSession.test.ts`, `frontend/e2e/password-auth.spec.ts` |

Перевірено після інтеграції: 218 backend-тестів, 47 frontend unit-тестів, 35 браузерних сценаріїв, production-збірка та `pip check`. Браузерний тест працює з реальним локальним API: створює зареєстрований акаунт, проходить онбординг, додає товар, перезавантажує сторінку, виходить, перевіряє відкликання старого JWT і повертається до того самого каталогу після нового входу. Окремо перевірено міграцію зі старими даними, ізоляцію двох зареєстрованих користувачів, неактивні акаунти, 401/429, Bearer для файлів/фото, помилки форм і мобільні теми.
