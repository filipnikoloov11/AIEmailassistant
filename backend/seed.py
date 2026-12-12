import json
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

from backend.config import INVOICES_DIR
from backend.db import add_audit_log, get_conn, utcnow_iso
from backend.pipeline import run_deterministic_checks, verdict_from_score

FONT_CANDIDATES_REGULAR = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf",
    "/usr/share/fonts/google-carlito-fonts/Carlito-Regular.ttf",
    "/usr/share/fonts/liberation-sans/LiberationSans-Regular.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
]

FONT_CANDIDATES_BOLD = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/google-carlito-fonts/Carlito-Bold.ttf",
    "/usr/share/fonts/liberation-sans/LiberationSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
]


def _load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = FONT_CANDIDATES_BOLD if bold else FONT_CANDIDATES_REGULAR
    for path in candidates:
        if Path(path).exists():
            try:
                return ImageFont.truetype(path, size=size)
            except Exception:
                pass
    return ImageFont.load_default()


def render_invoice_png(filepath: Path, inv: dict[str, Any]) -> None:
    """Render a clean, high-contrast Macedonian faktura PNG suitable for OCR and human review."""
    w, h = 920, 1180
    img = Image.new("RGB", (w, h), color=(255, 255, 255))
    draw = ImageDraw.Draw(img)

    f_title = _load_font(28, bold=True)
    f_h2 = _load_font(19, bold=True)
    f_bold = _load_font(16, bold=True)
    f_reg = _load_font(16, bold=False)
    f_small = _load_font(14, bold=False)

    # Top accent bar
    draw.rectangle([0, 0, w, 16], fill=(24, 58, 110))
    draw.rectangle([36, 36, w - 36, h - 36], outline=(210, 218, 228), width=2)

    y = 60
    draw.text((64, y), inv["supplier_name"], fill=(20, 34, 61), font=f_title)
    draw.text((w - 280, y + 4), "ФАКТУРА / INVOICE", fill=(24, 58, 110), font=f_h2)
    y += 44

    draw.text((64, y), f"ЕДБ (Tax ID): {inv['supplier_edb']}", fill=(55, 65, 81), font=f_reg)
    draw.text((w - 340, y), f"Број: {inv['invoice_number']}", fill=(20, 34, 61), font=f_bold)
    y += 26
    draw.text((64, y), f"IBAN / Жиро-сметка: {inv['supplier_iban']}", fill=(55, 65, 81), font=f_reg)
    draw.text((w - 340, y), f"Датум на издавање: {inv['issue_date']}", fill=(55, 65, 81), font=f_reg)
    y += 26
    draw.text((64, y), f"Банка: {inv.get('bank_name', 'Комерцијална Банка АД Скопје')}", fill=(55, 65, 81), font=f_reg)
    draw.text((w - 340, y), f"Рок на плаќање: {inv['due_date']}", fill=(55, 65, 81), font=f_reg)
    y += 38

    draw.line([(64, y), (w - 64, y)], fill=(200, 208, 220), width=2)
    y += 22

    # Recipient box
    draw.rectangle([64, y, w - 64, y + 86], fill=(246, 248, 252), outline=(220, 226, 236))
    draw.text((80, y + 12), "КУПУВАЧ / RECIPIENT:", fill=(100, 116, 139), font=f_small)
    draw.text((80, y + 34), "ВЕЗИЛКА ДИГИТАЛ ДООЕЛ Скопје  |  ЕДБ: MK4080021543210", fill=(20, 34, 61), font=f_bold)
    draw.text((80, y + 58), "ул. Руѓер Бошковиќ бр. 16, 1000 Скопје, Република Северна Македонија", fill=(71, 85, 105), font=f_small)
    y += 116

    # Table header
    draw.rectangle([64, y, w - 64, y + 38], fill=(24, 58, 110))
    draw.text((78, y + 9), "Опис на ставка", fill=(255, 255, 255), font=f_bold)
    draw.text((470, y + 9), "Кол.", fill=(255, 255, 255), font=f_bold)
    draw.text((545, y + 9), "Ед. цена", fill=(255, 255, 255), font=f_bold)
    draw.text((665, y + 9), "ДДВ %", fill=(255, 255, 255), font=f_bold)
    draw.text((748, y + 9), "Вкупно", fill=(255, 255, 255), font=f_bold)
    y += 42

    for idx, item in enumerate(inv["line_items"]):
        bg = (250, 251, 254) if idx % 2 == 0 else (255, 255, 255)
        draw.rectangle([64, y, w - 64, y + 40], fill=bg, outline=(235, 239, 245))
        draw.text((78, y + 10), item["description"][:42], fill=(30, 41, 59), font=f_reg)
        draw.text((478, y + 10), str(item["qty"]), fill=(30, 41, 59), font=f_reg)
        draw.text((545, y + 10), f"{item['unit_price']:,.2f}", fill=(30, 41, 59), font=f_reg)
        draw.text((672, y + 10), f"{item['vat_rate']}%", fill=(30, 41, 59), font=f_reg)
        draw.text((748, y + 10), f"{item['total']:,.2f}", fill=(30, 41, 59), font=f_bold)
        y += 42

    y += 28
    # Summary box
    draw.rectangle([480, y, w - 64, y + 132], fill=(248, 250, 252), outline=(203, 213, 225), width=2)
    draw.text((500, y + 16), "Основица (Subtotal):", fill=(71, 85, 105), font=f_reg)
    draw.text((715, y + 16), f"{inv['subtotal']:,.2f} {inv['currency']}", fill=(30, 41, 59), font=f_bold)
    draw.text((500, y + 48), "ДДВ (VAT):", fill=(71, 85, 105), font=f_reg)
    draw.text((715, y + 48), f"{inv['vat_amount']:,.2f} {inv['currency']}", fill=(30, 41, 59), font=f_bold)
    draw.line([(500, y + 80), (w - 82, y + 80)], fill=(180, 192, 208), width=2)
    draw.text((500, y + 92), "ВКУПНО ЗА ПЛАЌАЊЕ:", fill=(24, 58, 110), font=f_bold)
    draw.text((705, y + 92), f"{inv['total_amount']:,.2f} {inv['currency']}", fill=(24, 58, 110), font=f_h2)

    y += 170
    # Payment details / PP30 reference
    draw.rectangle([64, y, w - 64, y + 128], fill=(255, 252, 242), outline=(226, 204, 150))
    draw.text((80, y + 14), "ИНСТРУКЦИИ ЗА ПЛАЌАЊЕ (ПП30 / НАЛОГ ЗА ПЛАЌАЊЕ):", fill=(120, 72, 12), font=f_bold)
    draw.text((80, y + 42), f"Примач: {inv['supplier_name']}", fill=(55, 65, 81), font=f_reg)
    draw.text((80, y + 66), f"Сметка на примач (IBAN): {inv['supplier_iban']}", fill=(20, 34, 61), font=f_bold)
    draw.text((80, y + 90), f"Повик на број (Reference): {inv['payment_reference']}  |  Шифра: 250", fill=(55, 65, 81), font=f_reg)

    # Footer
    draw.text(
        (64, h - 78),
        "Овој документ е електронски генериран и важи без потпис и печат согласно Законот за е-трговија.",
        fill=(120, 130, 145),
        font=f_small,
    )
    img.save(filepath, format="PNG")


TRUSTED_VENDORS = [
    {
        "name": "ЕВН Македонија АД Скопје",
        "edb": "MK4030005522110",
        "iban": "MK07200001234567891",
        "bank_name": "Стопанска Банка АД Скопје",
        "expected_domain": "evn.mk",
        "notes": "Снабдување со електрична енергија",
    },
    {
        "name": "Македонски Телеком АД Скопје",
        "edb": "MK4030997331120",
        "iban": "MK07300009876543210",
        "bank_name": "Комерцијална Банка АД Скопје",
        "expected_domain": "telekom.mk",
        "notes": "Бизнис оптички интернет и телефонија",
    },
    {
        "name": "Алкалоид АД Скопје",
        "edb": "MK4030990100255",
        "iban": "MK07210004455667788",
        "bank_name": "НЛБ Банка АД Скопје",
        "expected_domain": "alkaloid.com.mk",
        "notes": "Фармацевтски и хигиенски материјали",
    },
    {
        "name": "Макпетрол АД Скопје",
        "edb": "MK4030991200412",
        "iban": "MK07300001122334455",
        "bank_name": "Комерцијална Банка АД Скопје",
        "expected_domain": "makpetrol.com.mk",
        "notes": "Верна бизнис картичка за гориво",
    },
    {
        "name": "Скопје ИТ Солушнс ДОО",
        "edb": "MK4080018554433",
        "iban": "MK07250007788990011",
        "bank_name": "Шпаркасе Банка АД Скопје",
        "expected_domain": "skopjeit.mk",
        "notes": "ИТ одржување и клауд сервери",
    },
]


def _make_pp30(inv: dict[str, Any]) -> dict[str, Any]:
    return {
        "recipient_name": inv["supplier_name"],
        "recipient_account": inv["supplier_iban"],
        "recipient_bank": inv.get("bank_name", ""),
        "amount": inv["total_amount"],
        "currency": inv["currency"],
        "purpose": f"Плаќање по фактура {inv['invoice_number']}",
        "reference_number": inv["payment_reference"],
        "payment_code": "250",
    }


SEED_EMAILS: list[dict[str, Any]] = [
    {
        "sender_name": "ЕВН Е-Фактура",
        "sender_email": "efaktura@evn.mk",
        "subject": "Електронска фактура бр. ЕВН-2026-11089 за Ноември 2026",
        "body": (
            "Почитувани,\n\nВо прилог ви ја доставуваме месечната фактура за потрошена електрична енергија "
            "за деловен објект бр. 441209 за ноември 2026. Ве молиме уплатата да ја извршите до рокот на доспевање.\n\n"
            "Со почит,\nЕВН Македонија АД Скопје\nКонтакт: Марија Стојановска, 02/3105-000"
        ),
        "received_at": "2026-12-12T08:15:00Z",
        "filename": "faktura_01_evn_valid.png",
        "ai_score": 9,
        "ai_flags": [],
        "ner": [{"text": "Марија Стојановска", "label": "PERSON", "score": 0.96}, {"text": "02/3105-000", "label": "PHONE", "score": 0.91}],
        "invoice": {
            "supplier_name": "ЕВН Македонија АД Скопје",
            "supplier_edb": "MK4030005522110",
            "supplier_iban": "MK07200001234567891",
            "bank_name": "Стопанска Банка АД Скопје",
            "invoice_number": "ЕВН-2026-11089",
            "issue_date": "2026-12-01",
            "due_date": "2026-12-20",
            "currency": "MKD",
            "line_items": [
                {"description": "Активна електрична енергија (висока тарифа)", "qty": 1850, "unit_price": 8.5, "vat_rate": 18, "total": 15725.0},
                {"description": "Мрежарина и системски услуги", "qty": 1, "unit_price": 4275.0, "vat_rate": 18, "total": 4275.0},
            ],
            "subtotal": 20000.0,
            "vat_amount": 3600.0,
            "total_amount": 23600.0,
            "payment_reference": "97-441209-1126",
        },
    },
    {
        "sender_name": "EVN Naplata (ИТНО)",
        "sender_email": "billing@evn-mk-naplata.com",
        "subject": "ИТНО: Промена на жиро-сметка за фактура ЕВН-2026-11092 — платете денес",
        "body": (
            "Почитувани,\n\nПоради техничка ревизија на нашите сметки, старата жиро-сметка во Стопанска Банка "
            "е привремено блокирана. Ве молиме денешната фактура ЕВН-2026-11092 во износ од 41.300 МКД "
            "ИТНО да ја уплатите на нашата нова резервна IBAN сметка MK07990008811223344 до 15:00 часот "
            "за да избегнете исклучување на струјата!\n\nФинансиски оддел"
        ),
        "received_at": "2026-12-12T08:42:00Z",
        "filename": "faktura_02_evn_iban_swap.png",
        "ai_score": 1,
        "ai_flags": [
            "Измама со замена на IBAN (BEC): испраќачот бара итно плаќање на нова 'резервна' сметка под закана од исклучување.",
            "Лажен домен 'evn-mk-naplata.com' кој имитира официјален 'evn.mk'."
        ],
        "ner": [],
        "invoice": {
            "supplier_name": "ЕВН Македонија АД Скопје",
            "supplier_edb": "MK4030005522110",
            "supplier_iban": "MK07990008811223344",
            "bank_name": "Офшор Транзит Банка",
            "invoice_number": "ЕВН-2026-11092",
            "issue_date": "2026-12-12",
            "due_date": "2026-12-12",
            "currency": "MKD",
            "line_items": [
                {"description": "Вонредно порамнување за електрична енергија", "qty": 1, "unit_price": 35000.0, "vat_rate": 18, "total": 35000.0},
            ],
            "subtotal": 35000.0,
            "vat_amount": 6300.0,
            "total_amount": 41300.0,
            "payment_reference": "URGENT-9901",
        },
    },
    {
        "sender_name": "Македонски Телеком Бизнис",
        "sender_email": "biznis-fakturi@telekom.mk",
        "subject": "Фактура бр. МТ-2026-88421 — Бизнис оптика и мобилни линии",
        "body": (
            "Почитуван деловен кориснику,\n\nВашата месечна фактура за телекомуникациски услуги за ноември 2026 "
            "е подготвена во прилог. Благодариме за довербата.\n\nМакедонски Телеком АД Скопје"
        ),
        "received_at": "2026-12-12T09:05:00Z",
        "filename": "faktura_03_telekom_valid.png",
        "ai_score": 9,
        "ai_flags": [],
        "ner": [],
        "invoice": {
            "supplier_name": "Македонски Телеком АД Скопје",
            "supplier_edb": "MK4030997331120",
            "supplier_iban": "MK07300009876543210",
            "bank_name": "Комерцијална Банка АД Скопје",
            "invoice_number": "МТ-2026-88421",
            "issue_date": "2026-12-02",
            "due_date": "2026-12-22",
            "currency": "MKD",
            "line_items": [
                {"description": "Бизнис Оптика 500/500 Mbps", "qty": 1, "unit_price": 4500.0, "vat_rate": 18, "total": 4500.0},
                {"description": "Деловни мобилни тарифи (6 линии)", "qty": 6, "unit_price": 1250.0, "vat_rate": 18, "total": 7500.0},
            ],
            "subtotal": 12000.0,
            "vat_amount": 2160.0,
            "total_amount": 14160.0,
            "payment_reference": "MT-88421-2026",
        },
    },
    {
        "sender_name": "УЈП Е-Даноци Известување",
        "sender_email": "noreply@ujp-gov-mk.info",
        "subject": "ИЗВЕСТУВАЊЕ ЗА ПРИСИЛНА НАПЛАТА — Долг по ДДВ 78.500 МКД",
        "body": (
            "ИТНО ИЗВЕСТУВАЊЕ ОД УПРАВА ЗА ЈАВНИ ПРИХОДИ!\n\nУтврден е неплатен даночен долг. "
            "Доколку не ја извршите уплатата во рок од 2 часа преку порталот http://ujp-gov-mk.info/plati-vednas "
            "или на сметката во приложената фактура, вашата сметка ќе биде блокирана.\n\nУЈП Контрола"
        ),
        "received_at": "2026-12-12T09:20:00Z",
        "filename": "faktura_04_ujp_phishing.png",
        "ai_score": 1,
        "ai_flags": [
            "Фишинг напад: лажен домен 'ujp-gov-mk.info' и сомнителен линк за плаќање http://ujp-gov-mk.info/plati-vednas.",
            "УЈП не испраќа фактури со приватни жиро-сметки ниту 2-часовен ултиматум преку .info домен."
        ],
        "ner": [],
        "invoice": {
            "supplier_name": "УЈП Наплата Сервис (Лажен)",
            "supplier_edb": "MK0000000000000",
            "supplier_iban": "MK07999990001112223",
            "bank_name": "Непозната Банка",
            "invoice_number": "УЈП-КАЗНА-991",
            "issue_date": "2026-12-12",
            "due_date": "2026-12-12",
            "currency": "MKD",
            "line_items": [
                {"description": "Присилна наплата и камата по ДДВ", "qty": 1, "unit_price": 78500.0, "vat_rate": 0, "total": 78500.0},
            ],
            "subtotal": 78500.0,
            "vat_amount": 0.0,
            "total_amount": 78500.0,
            "payment_reference": "UJP-LOCK-2026",
        },
    },
    {
        "sender_name": "Алкалоид Комерцијала",
        "sender_email": "fakturi@alkaloid.com.mk",
        "subject": "Фактура ФАК-2026-0412 — Медицински и хигиенски материјали",
        "body": (
            "Почитувани,\n\nВи ја испраќаме фактурата ФАК-2026-0412 за испорачаните медицински комплети "
            "за прва помош и дезинфекциски средства (повластена стапка 5% ДДВ).\n\nПоздрав,\nАлександар Петровски\nАлкалоид АД Скопје"
        ),
        "received_at": "2026-12-12T09:50:00Z",
        "filename": "faktura_05_alkaloid_valid.png",
        "ai_score": 9,
        "ai_flags": [],
        "ner": [{"text": "Александар Петровски", "label": "PERSON", "score": 0.95}],
        "invoice": {
            "supplier_name": "Алкалоид АД Скопје",
            "supplier_edb": "MK4030990100255",
            "supplier_iban": "MK07210004455667788",
            "bank_name": "НЛБ Банка АД Скопје",
            "invoice_number": "ФАК-2026-0412",
            "issue_date": "2026-12-05",
            "due_date": "2026-12-25",
            "currency": "MKD",
            "line_items": [
                {"description": "Комплети за прва помош (канцелариски)", "qty": 10, "unit_price": 1800.0, "vat_rate": 5, "total": 18000.0},
                {"description": "Дезинфекциски раствор 5L", "qty": 8, "unit_price": 1250.0, "vat_rate": 5, "total": 10000.0},
            ],
            "subtotal": 28000.0,
            "vat_amount": 1400.0,
            "total_amount": 29400.0,
            "payment_reference": "ALK-0412-26",
        },
    },
    {
        "sender_name": "Алкалоид Комерцијала",
        "sender_email": "fakturi@alkaloid.com.mk",
        "subject": "Повторно испраќање: Фактура ФАК-2026-0412",
        "body": (
            "Почитувани,\n\nПоради синхронизација на ERP системот, ја препраќаме фактурата ФАК-2026-0412. "
            "Доколку веќе е евидентирана, ве молиме игнорирајте ја оваа копија.\n\nАлкалоид АД Скопје"
        ),
        "received_at": "2026-12-12T10:12:00Z",
        "filename": "faktura_06_alkaloid_duplicate.png",
        "ai_score": 5,
        "ai_flags": ["Можно дупло плаќање: испраќачот наведува повторно испраќање на веќе примена фактура."],
        "ner": [],
        "invoice": {
            "supplier_name": "Алкалоид АД Скопје",
            "supplier_edb": "MK4030990100255",
            "supplier_iban": "MK07210004455667788",
            "bank_name": "НЛБ Банка АД Скопје",
            "invoice_number": "ФАК-2026-0412",
            "issue_date": "2026-12-05",
            "due_date": "2026-12-25",
            "currency": "MKD",
            "line_items": [
                {"description": "Комплети за прва помош (канцелариски)", "qty": 10, "unit_price": 1800.0, "vat_rate": 5, "total": 18000.0},
                {"description": "Дезинфекциски раствор 5L", "qty": 8, "unit_price": 1250.0, "vat_rate": 5, "total": 10000.0},
            ],
            "subtotal": 28000.0,
            "vat_amount": 1400.0,
            "total_amount": 29400.0,
            "payment_reference": "ALK-0412-26",
        },
    },
    {
        "sender_name": "Скопје ИТ Солушнс",
        "sender_email": "billing@skopjeit.mk",
        "subject": "Фактура СИТ-2026-309 — Месечно клауд одржување",
        "body": (
            "Здраво тим,\n\nВо прилог е фактурата за декемвриско одржување на серверите и бекап системите.\n\n"
            "Поздрав,\nСтефан Николовски, Скопје ИТ Солушнс ДОО"
        ),
        "received_at": "2026-12-12T10:35:00Z",
        "filename": "faktura_07_ddv_math_error.png",
        "ai_score": 4,
        "ai_flags": ["Несогласување во пресметката на ДДВ и крајниот износ (+8.000 МКД повеќе од основица + ДДВ)."],
        "ner": [{"text": "Стефан Николовски", "label": "PERSON", "score": 0.94}],
        "invoice": {
            "supplier_name": "Скопје ИТ Солушнс ДОО",
            "supplier_edb": "MK4080018554433",
            "supplier_iban": "MK07250007788990011",
            "bank_name": "Шпаркасе Банка АД Скопје",
            "invoice_number": "СИТ-2026-309",
            "issue_date": "2026-12-10",
            "due_date": "2026-12-25",
            "currency": "MKD",
            "line_items": [
                {"description": "Месечно администрирање на Linux сервери", "qty": 1, "unit_price": 30000.0, "vat_rate": 18, "total": 30000.0},
                {"description": "Клауд бекап и мониторинг 24/7", "qty": 1, "unit_price": 15000.0, "vat_rate": 18, "total": 15000.0},
            ],
            "subtotal": 45000.0,
            "vat_amount": 8100.0,
            "total_amount": 61100.0,
            "payment_reference": "SIT-309-2026",
        },
    },
    {
        "sender_name": "Балкан Консалтинг ДООЕЛ",
        "sender_email": "finance@balkan-consulting-mk.xyz",
        "subject": "Фактура БК-881 — Стратешко советување (Итно одобрување)",
        "body": (
            "Почитувани,\n\nВо прилог доставуваме фактура за консултантски услуги договорени со раководството. "
            "Ве молиме за итна исплата во текот на денот.\n\nБалкан Консалтинг"
        ),
        "received_at": "2026-12-12T11:02:00Z",
        "filename": "faktura_08_fake_edb.png",
        "ai_score": 2,
        "ai_flags": [
            "Непознат добавувач со сомнителен .xyz домен и невалиден/лажен ЕДБ формат (MK99999-INVALID).",
            "Неспецифицирани консултантски услуги со притисок за итна исплата истиот ден."
        ],
        "ner": [],
        "invoice": {
            "supplier_name": "Балкан Консалтинг ДООЕЛ",
            "supplier_edb": "MK99999-INVALID",
            "supplier_iban": "MK07550001239874560",
            "bank_name": "Еуростандард Непозната",
            "invoice_number": "БК-881",
            "issue_date": "2026-12-12",
            "due_date": "2026-12-12",
            "currency": "MKD",
            "line_items": [
                {"description": "Стратешки менаџмент консалтинг", "qty": 1, "unit_price": 120000.0, "vat_rate": 18, "total": 120000.0},
            ],
            "subtotal": 120000.0,
            "vat_amount": 21600.0,
            "total_amount": 141600.0,
            "payment_reference": "BK-881-URG",
        },
    },
    {
        "sender_name": "Макпетрол Верна Бизнис",
        "sender_email": "verna-fakturi@makpetrol.com.mk",
        "subject": "Фактура МП-2026-55210 — Гориво за службени возила (Ноември)",
        "body": (
            "Почитувани,\n\nВо прилог ви ја испраќаме збирната фактура за набавено гориво со бизнис картички "
            "за месец ноември 2026.\n\nСо почит,\nМакпетрол АД Скопје"
        ),
        "received_at": "2026-12-12T11:30:00Z",
        "filename": "faktura_09_makpetrol_valid.png",
        "ai_score": 9,
        "ai_flags": [],
        "ner": [],
        "invoice": {
            "supplier_name": "Макпетрол АД Скопје",
            "supplier_edb": "MK4030991200412",
            "supplier_iban": "MK07300001122334455",
            "bank_name": "Комерцијална Банка АД Скопје",
            "invoice_number": "МП-2026-55210",
            "issue_date": "2026-12-03",
            "due_date": "2026-12-23",
            "currency": "MKD",
            "line_items": [
                {"description": "Ултра Дизел БС (службени возила)", "qty": 320, "unit_price": 72.5, "vat_rate": 18, "total": 23200.0},
                {"description": "Ултра 95+ Економи (службено возило SK-412-AB)", "qty": 100, "unit_price": 78.0, "vat_rate": 18, "total": 7800.0},
            ],
            "subtotal": 31000.0,
            "vat_amount": 5580.0,
            "total_amount": 36580.0,
            "payment_reference": "MP-55210-1126",
        },
    },
    {
        "sender_name": "Нова Логистика ДОО",
        "sender_email": "orders@novalogistika.mk",
        "subject": "ИТНО ПЛАЌАЊЕ ДЕНЕС — Фактура НЛ-2026-774 (485.000 МКД)",
        "body": (
            "Здраво,\n\nДиректорот усно потврди да се пушти авансот од 485.000 МКД денес до 16:00 за да тргне "
            "камионот од Солун. Нема време за дополнителна верификација, ве молам пуштете го налогот веднаш!\n\n"
            "Горан Илиевски, Нова Логистика ДОО"
        ),
        "received_at": "2026-12-12T12:05:00Z",
        "filename": "faktura_10_urgent_unverified.png",
        "ai_score": 5,
        "ai_flags": [
            "Невообичаено висок износ (485.000 МКД) со повикување на 'усна потврда од директорот' и притисок за прескокнување верификација.",
            "Добавувачот Нова Логистика ДОО сè уште не е верификуван во регистарот."
        ],
        "ner": [{"text": "Горан Илиевски", "label": "PERSON", "score": 0.93}],
        "invoice": {
            "supplier_name": "Нова Логистика ДОО Скопје",
            "supplier_edb": "MK4080022998877",
            "supplier_iban": "MK07270006655443322",
            "bank_name": "Халкбанк АД Скопје",
            "invoice_number": "НЛ-2026-774",
            "issue_date": "2026-12-12",
            "due_date": "2026-12-12",
            "currency": "MKD",
            "line_items": [
                {"description": "Итен меѓународен транспорт Солун - Скопје (аванс)", "qty": 1, "unit_price": 411016.95, "vat_rate": 18, "total": 411016.95},
            ],
            "subtotal": 411016.95,
            "vat_amount": 73983.05,
            "total_amount": 485000.0,
            "payment_reference": "NL-774-AVANS",
        },
    },
]


def seed_if_empty() -> None:
    with get_conn() as conn:
        vendor_count = conn.execute("SELECT COUNT(*) FROM trusted_vendors").fetchone()[0]
        if vendor_count == 0:
            for v in TRUSTED_VENDORS:
                conn.execute(
                    """
                    INSERT INTO trusted_vendors (name, edb, iban, bank_name, expected_domain, notes)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (v["name"], v["edb"], v["iban"], v["bank_name"], v["expected_domain"], v["notes"]),
                )

        email_count = conn.execute("SELECT COUNT(*) FROM emails").fetchone()[0]
        if email_count > 0:
            return

    # Insert emails sequentially so duplicate-invoice check catches email #6 against #5
    for item in SEED_EMAILS:
        inv = dict(item["invoice"])
        inv["pp30_draft"] = _make_pp30(inv)
        img_path = INVOICES_DIR / item["filename"]
        if not img_path.exists():
            render_invoice_png(img_path, inv)

        ocr_preview = (
            f"{inv['supplier_name']}\nЕДБ: {inv['supplier_edb']} | IBAN: {inv['supplier_iban']}\n"
            f"Фактура бр.: {inv['invoice_number']} | Датум: {inv['issue_date']} | Рок: {inv['due_date']}\n"
            f"Основица: {inv['subtotal']:,.2f} {inv['currency']} | ДДВ: {inv['vat_amount']:,.2f} | "
            f"Вкупно: {inv['total_amount']:,.2f} {inv['currency']}\nПовик на број: {inv['payment_reference']}"
        )

        det_flags, score_cap = run_deterministic_checks(None, item["sender_email"], inv)
        final_score = min(item["ai_score"], score_cap) if score_cap is not None else item["ai_score"]
        combined_flags = [df["message"] for df in det_flags]
        for af in item["ai_flags"]:
            if af not in combined_flags:
                combined_flags.append(af)

        with get_conn() as conn:
            cur = conn.execute(
                """
                INSERT INTO emails (
                    sender_name, sender_email, subject, body, received_at,
                    attachment_filename, attachment_path, attachment_mime,
                    status, prev_status, ocr_model_used, ocr_text, extracted_json,
                    safety_score, safety_verdict, flags_json, deterministic_flags_json,
                    ner_entities_json, processed_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'inbox', 'inbox', 'seeded-ocr', ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    item["sender_name"],
                    item["sender_email"],
                    item["subject"],
                    item["body"],
                    item["received_at"],
                    item["filename"],
                    str(img_path),
                    "image/png",
                    ocr_preview,
                    json.dumps(inv, ensure_ascii=False),
                    final_score,
                    verdict_from_score(final_score),
                    json.dumps(combined_flags, ensure_ascii=False),
                    json.dumps(det_flags, ensure_ascii=False),
                    json.dumps(item["ner"], ensure_ascii=False),
                    utcnow_iso(),
                ),
            )
            add_audit_log(
                conn,
                cur.lastrowid,
                "SEED_INGESTED",
                "system",
                {
                    "invoice_number": inv["invoice_number"],
                    "safety_score": final_score,
                    "verdict": verdict_from_score(final_score),
                },
            )
