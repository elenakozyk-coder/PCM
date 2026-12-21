from argparse import ArgumentParser
from collections import Counter
import json
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from textwrap import wrap

from openpyxl import Workbook, load_workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.datavalidation import DataValidation

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "qa-audit"
AUDIT_SHEET = "PCM QA Аудит (35)"
WIDTHS = (10, 24, 32, 46, 44, 14, 24, 52)
HEADERS = (
    "ID", "Модуль / Розділ", "Назва тест-кейсу", "Кроки відтворення (Що зробити)",
    "Очікуваний результат", "Пріоритет", "Статус / Колір", "Чому так (Відповідь критика та пояснення)",
)
STATUS = {
    "green": ("Без помилок", "A9D08E", "000000"),
    "yellow": ("50 на 50", "FFD966", "000000"),
    "red": ("З помилкою", "C00000", "FFFFFF"),
    "blue": ("Неможливо виконати", "2F75B5", "FFFFFF"),
}

CASES = (
    ("Бета-доступ", "Закритий екран доступу", "Відкрити сторінку входу в новій вкладці. Ввести неправильний код.", "Видно екран із маскотом. Форма входу закрита. Повідомлення «Невірний код доступу».", "Високий", "У чистій сесії браузер бачив лише бета-екран. Неправильний код викликав повідомлення про помилку."),
    ("Бета-доступ", "Розблокування й F5", "Ввести PCM-BETA-2026. Після відкриття форми входу оновити вкладку.", "Форма входу залишається доступною в цій сесії.", "Високий", "Справжній запит перевірив код. Після оновлення вкладки форма входу залишилася доступною."),
    ("Обліковий запис", "Панель знайомства з PCM", "Відкрити вхід і реєстрацію при ширині 375 пікселів.", "Пояснення для трьох маркетплейсів видиме. Форми залишаються доступними.", "Середній", "Браузер перевірив заголовок на обох маршрутах при ширині 375 пікселів."),
    ("Обліковий запис", "Симетрія кнопок Google та Apple", "Порівняти розміри й положення кнопок на вході та реєстрації.", "Дві кнопки однакової ширини розташовані в одному ряду.", "Середній", "Браузер зіставив координату верхнього краю та ширину обох кнопок у двох формах."),
    ("Обліковий запис", "Вхід через Google та Apple", "Вибрати Олену в тестовій формі Google. В Apple ввести власні ім’я та адресу. Оновити сторінку.", "Кожен провайдер створює серверну сесію у власному тестовому просторі.", "Високий", "Обидва тестові провайдери повернули сесії з правильною ознакою провайдера. Перезавантаження зберегло вхід."),
    ("Обліковий запис", "Індикатор надійності пароля", "У реєстрації ввести слабкий пароль, потім довгий унікальний.", "Шкала змінюється від 0 до 4. Підпис сильного пароля «Надійний».", "Середній", "Браузер прочитав початкове й кінцеве значення шкали та український підпис."),
    ("Обліковий запис", "Реєстрація нової адреси", "Ввести нову адресу домену pcm.ua, ім’я, компанію та пароль. Підтвердити код.", "Сервер створює акаунт і показує успішне підтвердження пошти.", "Високий", "Форма надіслала справжню реєстрацію з новою адресою. Браузер пройшов перевірку шестицифрового коду."),
    ("Обліковий запис", "Публічне підтвердження електронної пошти", "У чистому контексті відкрити недійсне посилання, потім справжній токен після #.", "Недійсний токен показує картку помилки. Справжній токен перевіряється один раз.", "Критичний", "Браузер зафіксував по одному запиту на посилання, показав обидва стани й дію повторного надсилання. Винятків JavaScript не було."),
    ("Обліковий запис", "Блокування після п’ятої спроби", "У двох вкладках ввести однакову адресу. П’ять разів надіслати неправильний пароль і натиснути F5.", "П’ята спроба дає 429. Таймер і блокування поширюються між вкладками та переживають F5.", "Високий", "Перевірено серверні коди відповідей, вимкнення кнопки в обох вкладках і відлік у форматі хвилини та секунди."),
    ("Обліковий запис", "Відновлення пароля", "Запросити лист у браузері реєстрації. Відкрити тестовий лист і змінити пароль. Спробувати використати те саме посилання.", "Новий пароль працює. Повторний токен відхиляється. Сторонній браузер не бачить тестовий токен.", "Високий", "Локальний поштовий перегляд прив’язано до браузера реєстрації. Перевірено зміну пароля, вхід і відповідь 410 при повторі."),
    ("Навігація й адаптивність", "Порожній дашборд і 5 демотоварів", "Відкрити порожній дашборд і каталог. Завантажити демотовари однією кнопкою.", "В обох розділах видно три дії для старту. Каталог містить п’ять товарів.", "Середній", "Після справжнього запиту до сервера лічильник каталогу показав рівно п’ять демотоварів."),
    ("Навігація й адаптивність", "Переходи через бічне меню", "На дашборді відкрити каталог через бічне меню.", "Змінюється фрагмент URL і вміст робочого простору.", "Середній", "Після натискання пункту меню браузер відкрив маршрут каталогу та показав його вміст."),
    ("Навігація й адаптивність", "Глобальний пошук Ctrl + K", "Зберегти новий SKU. У налаштуваннях відкрити пошук, ввести SKU й натиснути Enter.", "Фокус у полі пошуку. Знайдений товар відкривається в редакторі каталогу.", "Критичний", "Браузер підтвердив фокус, результат для щойно створеного SKU та відкриття потрібної картки з іншого розділу."),
    ("Каталог", "Висота карток і скорочення рядків", "Завантажити демо й додаткові товари. Перемкнутися на сітку та порівняти картки.", "Картки одного ряду мають однакову висоту. Довгі рядки вміщуються.", "Середній", "Висота трьох карток одного ряду збіглася в браузері. Назви й SKU обмежено шириною, повний текст доступний через підказку."),
    ("Каталог", "Без фото та відсутня собівартість", "Відкрити картку без фото й собівартості. Натиснути «Без фото · Додати».", "Маржа й собівартість показані тире. Дія відкриває вкладку «Фото».", "Середній", "У картці було два тире. Кнопка відкрила галерею вибраного товару."),
    ("Каталог", "Числове сортування таблиці", "Створити товари з цінами 3 та 20. Відсортувати за ціною.", "Ціна 3 передує 20 при зростанні. Заголовок має стрілку й стан сортування.", "Високий", "Браузер перевірив перший SKU та атрибут aria-sort після зміни порядку."),
    ("Каталог", "Пошук за SKU і статусом", "Ввести SKU іншим регістром, потім увімкнути статус, якого цей товар не має.", "Спочатку видно один збіг. Після фільтра статусу видно порожній результат.", "Високий", "Лічильник відфільтрував один товар за SKU. Статус «Архів» прибрав цей збіг."),
    ("Каталог", "Атомарні групові операції", "Вибрати три картки. Дублювати, оновити вкладку, змінити статус і видалити одну копію.", "Копії мають різні SKU. Вибір скидається. Після підтвердження видалення копія зникає.", "Критичний", "Перевірено проміжний стан прапорця, три суфікси копій, стійкість після F5, архівування та групове видалення до кошика."),
    ("Каталог", "Пагінація 20 / 50 / 100", "Створити 22 картки. Перейти на останню сторінку, змінити розмір і оновити вкладку.", "Спочатку показано 20 карток. Розміри 50 і 100 повертають на першу сторінку.", "Середній", "Перевірено діапазони 1–20, 21–22 і 1–22 зі зміною розміру на 100 та 50. Після F5 селектор залишився на 50."),
    ("Редактор товару", "Валідація та створення товару", "Спробувати зберегти порожню форму. Заповнити артикул, назву та ціну й зберегти.", "Порожня форма дає повідомлення. Заповнені поля потрапляють у каталог.", "Високий", "Форма відхилила відсутній артикул. Після виправлення сервер повернув картку за новим SKU."),
    ("Редактор товару", "Спільна чернетка чотирьох вкладок", "Заповнити основні поля, змінити категорію, додати бренд і окрему назву Prom.ua. Перемкнутися між вкладками.", "Схема електроніки з’являється. Заповнені дані зберігаються після перемикання й запису.", "Критичний", "Порівняно назву в редакторі та збережені категорію, бренд і назву каналу у відповіді API."),
    ("Редактор товару", "Фото, обкладинка й IndexedDB", "Завантажити три PNG 1800 × 1500. Підняти третє фото, зберегти й оновити сторінку з недоступними файлами API.", "Три стиснені фото відновлюються. Третє фото залишається обкладинкою.", "Критичний", "Браузер перевірив стиснений формат, перше фото після перестановки й обкладинку після F5 з відповідями 404 від сервера файлів."),
    ("Редактор товару", "Прибуток, маржа та націнка", "Ввести 750 ₴ і собівартість 500 ₴, потім знизити ціну до 400 ₴.", "Маржа 33,3%. При збитку видно попередження.", "Високий", "Перевірка Node підтвердила 250 ₴ прибутку, 33,3% маржі та 50% націнки. Інтерфейс показав збиток після зміни ціни."),
    ("Редактор товару", "Генерація опису та застосування", "Заповнити назву й бренд. Запустити генератор і застосувати текст до чернетки.", "Видно джерело тексту, переваги й характеристики. Опис застосовується до картки.", "Середній", "Перевірено джерело тестового генератора, бренд у результаті та перенесення тексту до редактора опису."),
    ("Маркетплейси", "Позначки маркетплейсів", "Увімкнути канали на товарі. Переглянути картку каталогу.", "Чіп каналу показує його назву та стан готовності.", "Середній", "Браузер знайшов чіп Rozetka на картці з увімкненим каналом."),
    ("Маркетплейси", "Перехід із помилки до поля", "Розгорнути перевірку картки без фото. Натиснути помилку про відсутнє фото.", "Редактор відкриває вкладку «Фото» і фокусує завантаження.", "Високий", "Браузер підтвердив вибрану вкладку та активне поле. Перевірка Node охопила всі п’ять типів помилок."),
    ("Маркетплейси", "Синхронізація й журнал", "Підключити три тестові кабінети. Запустити синхронізацію для двох активних SKU, один із них неповний.", "Для кожного каналу один успіх і одна помилка. Журнал відновлюється після F5.", "Високий", "Після синхронізації трьох каналів журнал зберіг точні лічильники, режим і причини помилок."),
    ("Маркетплейси", "Завантаження коректного YML / XML", "Опублікувати активний товар із символами &, лапками та кутовими дужками. Завантажити XML і розібрати його.", "Назва відновлюється без втрат. XML не має помилок синтаксису.", "Критичний", "Файл завантажився з датою та розібрався у DOMParser. Незалежна перевірка підтвердила CDATA, атрибути й HTTPS-фото."),
    ("Команда й ролі", "Матриця шести ролей", "Перевірити дозвіл видалення в шести ролях. Увійти як спостерігач і спробувати створити товар.", "Лише власник і адміністратор можуть видаляти. Спостерігач не може створювати.", "Критичний", "Node перевірив матрицю шести ролей. Браузер підтвердив вимкнену кнопку, API повернув 403 для спостерігача."),
    ("Команда й ролі", "Зайняті та зарезервовані місця", "Запросити спостерігача, перевірити резервування, прийняти запрошення.", "Очікування резервує місце, після прийняття учасник активний.", "Високий", "Перевірено резерв у лічильнику та активний рядок із потрібною роллю після прийняття."),
    ("Команда й ролі", "Публічне запрошення з тестового листа", "Відкрити тестовий лист після F5. У чистому браузері прийняти запрошення.", "Фрагмент URL містить токен. Запрошений отримує серверну сесію зі своєю роллю.", "Високий", "Тестове посилання відновилося після оновлення. Новий учасник увійшов у призначений простір як спостерігач."),
    ("Налаштування й збереження", "Профіль та інтеграції", "Відкрити налаштування. Змінити ім’я профілю, зберегти й оновити сторінку.", "Нове ім’я збережено. Панель «Інтеграції та API» видима.", "Середній", "Браузер підтвердив панель підключень і перевірив збережене ім’я після F5."),
    ("Навігація й адаптивність", "Мобільний екран 375 × 812", "Відкрити таблицю, вибрати товар, відкрити редактор і мобільне меню.", "Таблиця прокручується в контейнері. Панель дій і чотири вкладки вміщуються.", "Критичний", "Документ і редактор не перевищили 375 пікселів. У редакторі видно чотири вкладки, а пункт меню відкрив налаштування."),
    ("Навігація й адаптивність", "Невідомий маршрут", "Відкрити неіснуючий хеш-маршрут. Натиснути повернення до каталогу.", "Відображається сторінка 404 з робочою дією повернення.", "Середній", "Браузер побачив окремий стан «Сторінку не знайдено» і повернувся в каталог."),
    ("Налаштування й збереження", "Локальна черга збереження й відновлення", "Імітувати 503 під час створення з фото. Оновити сторінку й відновити з’єднання. Змоделювати порожній серверний каталог.", "Після F5 товар видимий. Після відновлення API отримує один запис. Локальна копія відновлює порожній каталог.", "Критичний", "Збережений локально SKU пережив F5 і синхронізувався один раз. API також відновив товар із фото у справді порожньому робочому просторі."),
)

PARTIAL = {
    5: "Зовнішнє перенаправлення та повернення з Google і Apple потребують налаштованих облікових даних для перевірки.",
    10: "Відправлення реального повідомлення через SMTP у цьому прогоні не перевіряли.",
    24: "Відповідь робочої мовної моделі за дійсним ключем під час аудиту не перевіряли.",
    27: "Робочі кабінети потребують чинних токенів, а Rozetka й Monomarket також потребують налаштованих серверних шлюзів.",
    31: "Доставка запрошення через реальний поштовий шлюз у цьому прогоні не перевірялася.",
}


def read_tests(paths):
    latest = {}

    def visit(suites):
        for suite in suites:
            for spec in suite.get("specs", []):
                results = [test["results"][-1]["status"] for test in spec["tests"] if test.get("results")]
                if results:
                    latest[spec["title"]] = results
            visit(suite.get("suites", []))

    for path in paths:
        visit(json.loads(path.read_text(encoding="utf-8-sig"))["suites"])
    evidence = {}
    for title, results in latest.items():
        for case_id in re.findall(r"\bTC-\d{2}\b", title):
            evidence.setdefault(case_id, []).extend(results)
    return evidence


def audit_rows(paths):
    evidence = read_tests(paths)
    rows = []
    for number, case in enumerate(CASES, start=1):
        identifier = f"TC-{number:02}"
        module, title, steps, expected, priority, confirmed = case
        observed = evidence.get(identifier, [])
        if any(result in {"failed", "timedOut", "interrupted"} for result in observed):
            status = "red"
            note = "Пов’язана браузерна перевірка завершилася помилкою. Очікуваний результат потребує повторного підтвердження."
        elif "passed" not in observed:
            status = "blue"
            note = "У переданих результатах немає успішного виконання цього сценарію."
        elif number in PARTIAL:
            status = "yellow"
            note = confirmed + " " + PARTIAL[number]
        else:
            status, note = "green", confirmed
        rows.append({"id": identifier, "module": module, "title": title, "steps": steps,
                     "expected": expected, "priority": priority, "status": status, "note": note})
    return rows


def solid(color):
    return PatternFill("solid", fgColor=color)


def table_values(row):
    return (*[row[key] for key in ("id", "module", "title", "steps", "expected", "priority")],
            STATUS[row["status"]][0], row["note"])


def create_workbook(rows, target):
    book = Workbook()
    book.calculation.fullCalcOnLoad = True
    sheet = book.active
    sheet.title = AUDIT_SHEET
    sheet.sheet_view.showGridLines = False
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = "A1:H36"
    for index, width in enumerate(WIDTHS, start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width
    line = Side(style="thin", color="595959")
    border = Border(left=line, right=line, top=line, bottom=line)
    align = Alignment(vertical="center", wrap_text=True)
    header = solid("253744")

    sheet.append(HEADERS)
    sheet.row_dimensions[1].height = 33
    for cell in sheet[1]:
        cell.fill, cell.border = header, border
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
        cell.font = Font(name="Arial", size=10, bold=True, color="FFFFFF")

    for number, row in enumerate(rows, start=2):
        values = table_values(row)
        sheet.append(values)
        _, color, font = STATUS[row["status"]]
        for cell in sheet[number]:
            cell.fill, cell.border, cell.alignment = solid(color), border, align
            cell.font = Font(name="Arial", size=10, color=font, bold=cell.column in (1, 7))
        lines = max(len(wrap(str(value), width=max(6, int(width * 0.94)), break_long_words=True)) for value, width in zip(values, WIDTHS))
        sheet.row_dimensions[number].height = max(34, 15 * lines + 10)

    summary = book.create_sheet("Зведення")
    summary.sheet_view.showGridLines = False
    summary.column_dimensions["A"].width = 31
    summary.column_dimensions["B"].width = 17
    summary.append(["Статус", "Кількість"])
    for cell in summary[1]:
        cell.fill, cell.font = header, Font(name="Arial", size=10, bold=True, color="FFFFFF")
    for row_number, (label, color, font) in enumerate(STATUS.values(), start=2):
        formula = f"=COUNTIF('{AUDIT_SHEET}'!G2:G36,A{row_number})"
        summary.append([label, formula])
        sheet.conditional_formatting.add("A2:H36", FormulaRule(formula=[f'$G2="{label}"'], fill=solid(color), font=Font(color=font)))
        for cell in summary[row_number]:
            cell.fill, cell.font = solid(color), Font(name="Arial", size=10, bold=True, color=font)
    summary.append(["Усього тестів", "=SUM(B2:B5)"])
    for row in summary.iter_rows():
        summary.row_dimensions[row[0].row].height = 25
        for cell in row:
            cell.border, cell.alignment = border, align
    for cell in summary[6]:
        cell.font = Font(name="Arial", size=10, bold=True, color="253744")
    status_list = '"' + ",".join(label for label, _, _ in STATUS.values()) + '"'
    options = DataValidation(type="list", formula1=status_list, allow_blank=False, showErrorMessage=True)
    options.error = "Виберіть один із чотирьох статусів."
    sheet.add_data_validation(options)
    options.add("G2:G36")
    book.save(target)


def create_html(rows, target):
    template = (ROOT / "scripts/pcm-audit-template.html").read_text(encoding="utf-8")
    status_info = {key: {"label": label, "background": "#" + fill, "ink": "#" + ink} for key, (label, fill, ink) in STATUS.items()}
    payload = json.dumps({"rows": rows, "statuses": status_info, "headers": HEADERS}, ensure_ascii=False).replace("<", "\\u003c")
    template = template.replace("__AUDIT_PAYLOAD__", payload)
    with TemporaryDirectory(prefix="pcm-audit-") as scratch:
        directory = Path(scratch)
        content = directory / "report.html"
        content.write_text(template, encoding="utf-8")
        css_input = directory / "input.css"
        css_input.write_text("@tailwind base;\n@tailwind utilities;\n", encoding="utf-8")
        css_output = directory / "output.css"
        tailwind = ROOT / "frontend/node_modules/tailwindcss/lib/cli.js"
        subprocess.run(["node", str(tailwind), "-i", str(css_input), "-o", str(css_output),
                        "--content", str(content), "--minify"], cwd=directory, check=True, capture_output=True)
        html = template.replace("__TAILWIND_CSS__", css_output.read_text(encoding="utf-8"))
    target.write_text(html, encoding="utf-8")


def verify_workbook(target, rows):
    sheet, summary = load_workbook(target).worksheets
    assert sheet.freeze_panes == "A2" and sheet.auto_filter.ref == "A1:H36"
    assert (sheet.max_row, sheet.max_column) == (36, 8)
    assert tuple(sheet.cell(1, number).value for number in range(1, 9)) == HEADERS
    assert tuple(sheet.column_dimensions[get_column_letter(number)].width for number in range(1, 9)) == WIDTHS
    for row, cells in zip(rows, sheet.iter_rows(min_row=2)):
        assert tuple(cell.value for cell in cells) == table_values(row)
        assert all(cell.fill.fgColor.rgb.endswith(STATUS[row["status"]][1]) for cell in cells)
        assert all(cell.alignment.wrap_text and cell.border.left.style == "thin" for cell in cells)
    for index in range(2, 6):
        assert summary[f"B{index}"].value == f"=COUNTIF('{AUDIT_SHEET}'!G2:G36,A{index})"
    assert summary["B6"].value == "=SUM(B2:B5)"


def main():
    parser = ArgumentParser(description="Generate PCM QA reports from Playwright JSON results.")
    parser.add_argument("reports", type=Path, nargs="+", help="Pass retest reports after earlier reports.")
    args = parser.parse_args()
    rows = audit_rows(args.reports)
    assert len(rows) == 35 and len({row["module"] for row in rows}) == 8
    OUTPUT.mkdir(exist_ok=True)
    workbook = OUTPUT / "PCM_QA_Audit_35_Colored.xlsx"
    report = OUTPUT / "PCM_QA_Audit_35.html"
    create_workbook(rows, workbook)
    verify_workbook(workbook, rows)
    create_html(rows, report)
    counts = Counter(row["status"] for row in rows)
    print(json.dumps({key: counts[key] for key in STATUS}, ensure_ascii=False))


if __name__ == "__main__":
    main()
