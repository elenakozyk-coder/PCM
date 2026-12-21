# AUTH-G01 — реєстрація та вхід через Google

Додано на прохання користувача 8 листопада 2026. Етап: **акаунти та онбординг**, до відкритої beta/production. Статус на 21 грудня 2026: **реалізовано, живу Google-реєстрацію підтверджено в локальному тестовому середовищі. Створено Google OAuth client для розгорнутої бети PCM, потрібна його активація на Railway**.

У React V2 працюють кнопки Google на вході й реєстрації. Новий користувач обирає тип акаунту та назву простору, підтверджує згоду, проходить Google OAuth і онбординг у PCM. Власник наявного акаунту може прив’язати Google через налаштування профілю з підтвердженням поточного пароля або повторного входу. Авторизація і зв’язування використовують серверний authorization code flow з PKCE, state і nonce.

Критерії завершення:

- Кнопка «Продовжити з Google» на вході та реєстрації; коректний стан, якщо provider ще не налаштований.
- Контекст нового користувача: ФОП/Компанія та назва простору. Після створення — бібліотека знань/онбординг.
- Одноразові state/nonce/PKCE, перевірені issuer/audience/email та захист від повторного callback.
- Явне безпечне зв’язування з чинним password-account із підтвердженням входу; не приєднувати акаунти лише через збіг email.
- Чинна JWT/HttpOnly-сесія, захист приватних API, відмова неактивному користувачу, logout і відновлення сесії.
- Обробка скасування Google consent, неправильного callback і недоступності provider без зависання UI.
- `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET` та точний дозволений redirect URI налаштовуються на сервері. Secret не потрапляє в HTML або чат.
- Контрактні тести та реальний прохід Google consent на налаштованому тестовому OAuth client перед позначкою «готово».

## Налаштування тестового Google Cloud проєкту

1. У [Google Cloud Console](https://console.cloud.google.com/) виберіть наявний проєкт PCM для тестування або створіть `PCM Enterprise Dev`.
2. У [Google Auth Platform](https://console.cloud.google.com/auth/overview) налаштуйте **Branding**. Назва застосунку — `PCM Enterprise`. Оберіть актуальні контактні адреси підтримки й розробника.
3. У **Audience** оберіть `External` і залиште статус `Testing`. Для ідентифікаційних scope `openid`, `email`, `profile` діє виняток Google щодо списку тестових користувачів. Реєстрація в закритій beta PCM керується серверними інвайтами.
4. У [Clients](https://console.cloud.google.com/auth/clients) створіть OAuth client з типом **Web application** і назвою `PCM Enterprise Local`.
5. У **Authorized redirect URIs** додайте точно `http://127.0.0.1:8000/api/v1/auth/google/callback`. Серверний flow використовує callback, тому список **Authorized JavaScript origins** можна залишити порожнім.
6. Збережіть Client ID і Client Secret у локальному `.env` або змінних середовища сервера. Завантажений JSON OAuth client і Client Secret є конфіденційними.

```dotenv
PUBLIC_URL="http://127.0.0.1:8000"
GOOGLE_OAUTH_CLIENT_ID=""
GOOGLE_OAUTH_CLIENT_SECRET=""
```

Перезапустіть backend після налаштування. `GET /api/v1/auth/capabilities` має повертати `"google": true`. Відкривайте PCM за `PUBLIC_URL`, оскільки браузер зберігає state у cookie саме цього origin.

Локальний OAuth client `PCM Enterprise Local` створено у [проєкті PCM Enterprise Dev](https://console.cloud.google.com/auth/overview?project=pcm-enterprise-dev). Дозволені callback `http://127.0.0.1:8000/api/v1/auth/google/callback` та `http://localhost:8001/api/v1/auth/google/callback`. Остання адреса використовувалася для живого тесту на окремій SQLite-базі. Client ID та Client Secret для Dev встановлено в приватному локальному `.env`.

Живий тест 21 грудня 2026 підтвердив Google consent, перевірений email, один активний постійний акаунт, простір типу Company з обраною назвою та тарифом START, чинну серверну сесію й відкриття онбордингу. Повний набір backend-тестів: 515 успішних, один пропущений. Окремі браузерні тести перевіряють передачу параметрів реєстрації і повернення після скасування Google consent.

## OAuth клієнт розгорнутої бети PCM

| Параметр | Значення |
| --- | --- |
| Google Cloud проєкт | [PCM Enterprise Beta](https://console.cloud.google.com/auth/overview?project=pcm-enterprise-beta) |
| OAuth client | `PCM Enterprise Railway Beta` (Web application) |
| Аудиторія | External, Testing |
| Railway origin | `https://pcm-production.up.railway.app` |
| Authorized redirect URI | `https://pcm-production.up.railway.app/api/v1/auth/google/callback` |

Збережений JSON клієнта перевірено на відповідність проєкту та callback. У сервісі `pcm` → Railway Variables вже встановлено правильні `PUBLIC_URL` та `COOKIE_SECURE=true`. Після розгортання реалізації додайте `GOOGLE_OAUTH_CLIENT_ID` і `GOOGLE_OAUTH_CLIENT_SECRET` із JSON до змінних Railway. Значення секрету передавайте через захищений ввід або серверні змінні, зберігайте у приватному сховищі.

## Реальна перевірка

- На [сторінці реєстрації](http://127.0.0.1:8000/#/register) після доступу за інвайтом натисніть «Продовжити з Google», оберіть тип акаунту та назву простору, підтвердьте згоду та оберіть Google-акаунт. Після повернення має бути створено один постійний простір, план `START`, підтверджену пошту й сесію.
- Вийдіть, відкрийте вхід, натисніть «Продовжити з Google» й оберіть той самий акаунт. Має відкритися попередній простір. Користувачі, що вже мають акаунт PCM, можуть відкрити вхід із бета-екрана.
- Для чинного акаунту з паролем спершу увійдіть цим паролем, у налаштуваннях натисніть «Підключити Google» та підтвердьте пароль. Підключення потребує збігу пошти і чинної сесії; повторний вхід Google має відкрити той самий простір.
- Скасування згоди має повернути на сторінку PCM із повідомленням. Невідповідний state, nonce чи повторний callback не створюють сесію.

## Публічне середовище

Для публічного запуску створіть окремий Google Cloud проєкт і OAuth client, встановіть `PUBLIC_URL` у фактичний HTTPS origin застосунку та додайте точний URI `{PUBLIC_URL}/api/v1/auth/google/callback`. Підготуйте публічну сторінку застосунку, політику конфіденційності й фактичний домен для Branding та перевірки Google. Залиште доступ Google лише до `openid email profile`. Інтеграція з Google Sheets налаштовується окремим процесом за [описом SaaS](../saas-implementation.md).

Офіційна документація: [OpenID Connect](https://developers.google.com/identity/openid-connect/openid-connect), [налаштування аудиторії](https://support.google.com/cloud/answer/15549945), [підготовка до production](https://developers.google.com/identity/protocols/oauth2/production-readiness/policy-compliance), [вимоги до кнопки Google](https://developers.google.com/identity/branding-guidelines). Logo кнопки завантажено з [офіційних матеріалів Google](https://developers.google.com/static/identity/images/g-logo.png).
