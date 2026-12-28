import re
import secrets
from datetime import datetime, timedelta, timezone

from flask import Blueprint, current_app, g, request

from auth import issue_guest_token, require_guest
from errors import api_error, api_ok
from extensions import db
from models import STATUS_COMPLETED, STATUS_ERROR, STATUS_ORDER_CHANGE_PENDING, STATUS_QUEUED, STATUS_REJECTED, ChatMessage, Club, GuestAccount, GuestStatus, Order, OrderChangeRequest, Service
from services import ai_search_service, billing_service, category_service, guest_account_service, guest_status_service, song_service, stats_clear_service, table_board_service, table_close_service, table_group_service, vdj_service, vip_service, vip_topup_request_service
from services.google_auth_service import GoogleAuthError, verify_google_credential
from sockets import emit_chat_message, emit_order_created, emit_order_priority_requested, emit_vip_request_created
from vdj import get_vdj_client

YOUTUBE_URL_RE = re.compile(r"^https?://(www\.|m\.|music\.)?(youtube\.com|youtu\.be)/", re.IGNORECASE)

bp = Blueprint("guest", __name__, url_prefix="/api/guest")


def _new_guest_id() -> int:
    """
    Случайный идентификатор анонимного гостя. Помещается в то же поле
    Order.telegram_user_id (BigInteger), что и настоящие Telegram ID из
    старого бота-пути (/api/client/order) — оба пути пишут в одну и ту же
    колонку, оба вида значений одинаково уникальны и используются в коде
    только как непрозрачный идентификатор "чей это заказ", так что
    смешивать их в одной колонке безопасно на этом шаге. Сам вопрос
    переименования/типизации этого поля под Guest App (ТЗ §54) остаётся
    открытым — см. комментарий у Order.telegram_user_id в models.py.
    62 бита — гарантированно помещается в BigInteger и практически
    исключает коллизии в пределах одного клуба за вечер.
    """
    return secrets.randbits(62)


@bp.post("/session")
def create_session():
    """
    Первый вызов Guest App при открытии ссылки/QR-кода — аналог старого
    deep-link venue{id}_table{n} в Telegram-боте (bot.py), но по
    финальной единой модели входа (ТЗ п.45) QR-код НИКОГДА не содержит
    номер стола: сессия всегда создаётся без стола (table_no всегда
    null), независимо от того, какой QR отсканирован. Без авторизации —
    сама возможность создать сессию для club_id и есть право находиться
    в этом клубе (см. issue_guest_token в auth.py — подробное обоснование
    модели доверия).

    Стол выбирается позже, вместе с обязательным входом через Google, в
    одном действии — см. POST /api/guest/profile/link-google. До этого
    момента доступны только просмотр очереди и выбор песни в форму
    (Role 5); сам заказ недоступен.
    """
    payload = request.get_json(silent=True) or {}
    club_id = payload.get("club_id")

    if not isinstance(club_id, int):
        return api_error(400, "VALIDATION_ERROR", "club_id обязателен и должен быть числом")

    club = db.session.get(Club, club_id)
    if club is None or not club.is_active:
        return api_error(404, "CLUB_NOT_FOUND", "Клуб не найден или отключён")

    guest_id = _new_guest_id()
    token = issue_guest_token(
        guest_id, club_id, None,
        current_app.config["GUEST_JWT_SECRET"], current_app.config["GUEST_JWT_TTL_SECONDS"],
    )

    # guest_id — строкой в JSON: см. комментарий у TableGroup.to_dict()
    # (models.py) — 62-битные значения теряют точность в JS Number, и
    # своя идентичность (сравнение "это я?" в TableGroupPanel) должна
    # совпадать посимвольно с guest_id из /table-group, который отдаётся
    # строкой по той же причине.
    return api_ok({"guest_id": str(guest_id), "club_id": club_id, "table_no": None, "token": token})


def _guest_type_and_vip(club_id: int, guest_id: int):
    """
    Единое место, где решается роль гостя (Role 3 vs Role 4/5) — по факту
    наличия VipClient с этим (club_id, guest_id), см. services/vip_service.py.
    VIP определяется так же, как определялся бы Telegram-VIP в старом боте
    (наличие строки vip_clients) — постоянство личности при этом
    обеспечивает GuestAccount (ТЗ п.45), а не сам факт быть VIP.
    """
    vip = vip_service.get_vip_client(club_id, guest_id)
    if vip is not None:
        return "vip", vip
    return None, None


# ДОБАВЛЕНО (2026-10-18): текст плашки "Внимание" по умолчанию, пока KJ не задал свой.
FIRST_ORDER_BANNER_DEFAULT = "Запрещено для заказа: Теремная Романтика, Блатная лирика.\n\nС уважением,\nАдминистрация"


def _table_removed_flag(club_id, guest_id, table_no):
    """True, если гостя сняли со стола и он ещё не выбрал стол заново."""
    if table_no is not None:
        return False
    row = guest_status_service.get_status(club_id, guest_id)
    return bool(row and row.table_removed_at)


@bp.get("/me")
@require_guest
def me():
    """
    Нужна фронтенду сразу после создания сессии, чтобы знать, за каким
    столом/в каком клубе он находится — по образцу /api/kj/me,
    /api/admin/me. С этого шага также определяет VIP-статус (Role 3) —
    см. _guest_type_and_vip выше.
    """
    club = db.session.get(Club, g.club_id)
    guest_type, vip = _guest_type_and_vip(g.club_id, g.guest_id)

    pending_request = vip_service.get_pending_vip_request(g.club_id, g.guest_id)
    # Запрос пользователя 2026-09-30: проактивно показываем "Пополните
    # баланс" уже в /me, не дожидаясь, пока гость попробует заказать песню
    # и получит VIP_BALANCE_NEGATIVE (см. create_order ниже).
    vip_balance_blocked = guest_type == "vip" and billing_service.is_vip_balance_blocked(g.club_id, g.guest_id)
    pending_topup_request = (
        vip_topup_request_service.get_pending_for_guest(g.club_id, g.guest_id) if guest_type == "vip" else None
    )
    account = guest_account_service.get_by_guest_id(g.club_id, g.guest_id)
    has_permanent_profile = account is not None

    # Групповой стол — статус пересчитывается заново на каждый опрос (а не
    # берётся из токена), потому что JWT не переиздаётся при одобрении
    # (см. docstring table_group_service) — фронтенд узнаёт об одобрении
    # именно через периодический опрос этого поля.
    table_group_status = None
    if g.table_no is not None:
        group = table_group_service.get_group(g.club_id, g.table_no)
        if group is not None and group.admin_guest_id == g.guest_id:
            table_group_status = "admin"
        elif table_group_service.is_member(g.club_id, g.table_no, g.guest_id):
            table_group_status = "member"
        elif table_group_service.has_pending_request(g.club_id, g.table_no, g.guest_id):
            table_group_status = "pending"
        else:
            # Гостя кикнули, он сам вышел, или его заявку отклонили — не
            # трактуем это как "pending" (заявки сейчас нет вообще), фронтенд
            # должен предложить запросить присоединение заново
            # (POST /table-group/request-join), а не показывать "ждите".
            table_group_status = "not_joined"

    # Чек за закрытие стола (запрос пользователя 2026-09-27) — раздаётся
    # поллингом этого же эндпоинта, потому что у Guest App нет WebSocket-
    # подключения (см. докстринг sockets.py::emit_chat_message). Не зависит
    # от table_group_status выше (после approve группа уже удалена, гость
    # там неизбежно увидит "not_joined") — берётся отдельно из ещё не
    # истёкшего окна table_close_service.pending_receipt_for_guest.
    table_close_receipt = table_close_service.pending_receipt_for_guest(g.club_id, g.guest_id)

    return api_ok({
        # Строкой — см. комментарий в create_session выше.
        "guest_id": str(g.guest_id),
        "club_id": g.club_id,
        "table_no": g.table_no,
        "table_group_status": table_group_status,
        "table_close_receipt": table_close_receipt,
        "club_name": club.name if club else None,
        "entry_notice": club.entry_notice if club else None,
        "crazy_after_queue": club.crazy_after_queue if club else None,
        # Гость видит групповой стол в профиле только если ведущий включил одобрение присаживания.
        "group_approval_required": bool(club.group_approval_required) if club else False,
        # Круг для повторной плашки крейзи (запрос 2026-10-30): столов × песен на стол и сколько песен уже спето.
        "crazy_round_size": (club.table_count * club.songs_per_table) if club and club.table_count and club.songs_per_table else None,
        "sung_total": Order.query.filter(Order.club_id == g.club_id, Order.status.in_(["playing", STATUS_COMPLETED])).count() if club else 0,
        "table_removed": _table_removed_flag(g.club_id, g.guest_id, g.table_no),
        # ИЗМЕНЕНО (запрос пользователя 2026-10-01): чат гостя с ведущим
        # теперь работает всегда и больше не завязан на этот флаг (см.
        # send_chat_message ниже). Поле оставлено для будущего отдельного
        # чата "гость-гость" (заглушка "Общий чат" в Guest App), когда он
        # будет реализован.
        "chat_enabled": bool(club.chat_enabled) if club else False,
        "is_vip": guest_type == "vip",
        # ТЗ п.45 — есть ли у гостя постоянный профиль (Google уже
        # привязан). Фронтенд использует это вместе с table_no==null, чтобы решить,
        # показывать ли единственный экран "выберите стол и войдите через
        # Google" (см. POST /profile/link-google) — до входа стола нет и
        # заказ недоступен, независимо от того, каким QR открыто приложение.
        "has_permanent_profile": has_permanent_profile,
        # Сколько активных заказов у гостя (не сыгранных, пока ведущий не нажал «Готово»): после второго без профиля приложение просит войти через Google.
        "orders_count": vip_service.count_active_orders(g.club_id, g.guest_id),
        "orders_total": vip_service.count_all_orders(g.club_id, g.guest_id),
        # Имя, которое гость сам себе задал (запрос пользователя 2026-09,
        # "самопереименование гостя") — null, пока не задано или пока нет
        # постоянного профиля вообще, см. PUT /profile/name ниже.
        "display_name": account.display_name if account else None,
        # Фото, которое гость сам загрузил рядом с именем (запрос
        # пользователя 2026-10-01) — необязательное, null, если не
        # загружено или пока нет постоянного профиля, см. PUT /profile/photo
        # ниже.
        "photo_data_url": account.photo_data_url if account else None,
        # Старое: handlers/vip.py::vip_profile (баланс/кэшбэк), п.9-10-11
        # отчёта по Role 3/4/5. join date (added_at) старый бот тоже нигде
        # не показывал — не добавляем и здесь, чтобы не изобретать поле,
        # которого не было в UI старой системы.
        "vip": {"balance": float(vip.balance), "cashback_percent": float(vip.cashback_percent)}
        if vip else None,
        # ДОБАВЛЕНО (2026-10-04, запрос пользователя "в приложении должно
        # быть то же описание VIP, что и в боте") — свой текст клуба про
        # преимущества VIP (см. models.py::Club.vip_description,
        # routes/kj.py::update_vip_settings); Guest App показывает его на
        # вкладке VIP поверх фиксированного списка, см. App.jsx::VipPanel.
        # None — клуб ничего не вписал, показывается только фикс. текст.
        "vip_description": club.vip_description if club else None,
        "vip_request_pending": pending_request is not None,
        "vip_balance_blocked": vip_balance_blocked,
        "vip_topup_pending": pending_topup_request is not None,
        # ДОБАВЛЕНО (2026-10-18, запрос пользователя): работает ли ИИ-поиск песен
        # (есть ли ключ ИИ). Если да — приложение гостя прячет поля ввода
        # названия и исполнителя, и гость выбирает песню через ИИ-поиск.
        "ai_search_available": bool(current_app.config.get("ANTHROPIC_API_KEY")),
        # ДОБАВЛЕНО (2026-10-18): плашка "Внимание" перед первым заказом (настраивается в панели KJ).
        "first_order_banner": {
            "enabled": bool(club.first_order_banner_enabled) if club else False,
            "text": (club.first_order_banner_text if club else None) or FIRST_ORDER_BANNER_DEFAULT,
        },
    })


def _auto_accept_fields(club_id: int, guest_id: int, guest_type: str) -> dict:
    """Auto-accept (2026-10): VIP always; others when the trusted flag is set. Order goes straight to the queue."""
    trusted = guest_type == "vip"
    if not trusted:
        account = GuestAccount.query.filter_by(club_id=club_id, telegram_user_id=guest_id).first()
        status = GuestStatus.query.filter_by(club_id=club_id, telegram_user_id=guest_id).first()
        trusted = (account is not None and bool(account.trusted)) or (status is not None and bool(status.trusted))
    if not trusted:
        return {}
    now = datetime.now(timezone.utc)
    return {"status": STATUS_QUEUED, "queued_at": now, "confirmed_at": now}


def _block_pending_category(f):
    """Пока гость не ответил на смену категории, он не может заказывать, менять или отменять песни."""
    def wrapper(*args, **kwargs):
        if vdj_service.has_pending_category_change(g.club_id, g.guest_id):
            return api_error(409, "PENDING_CATEGORY_CHANGE", "Сначала ответьте на смену категории: «Да» или «Удалить песню»")
        return f(*args, **kwargs)
    wrapper.__name__ = f.__name__
    return wrapper


@bp.post("/order")
@require_guest
@_block_pending_category
def create_order():
    """
    Гостевое создание заказа через Guest App — параллельный путь к
    /api/client/order (тот остаётся для старого Telegram-бота, ТЗ п.7,
    старая система не должна сломаться до полной миграции). club_id/
    table_no/telegram_user_id(=guest_id) берутся ТОЛЬКО из проверенного
    токена (g.*), а не из тела запроса — тело даёт только сами данные
    песни.

    guest_type: определяется по факту VIP-идентификации (см.
    _guest_type_and_vip выше) — "vip", иначе "no_table" при отсутствии
    стола, иначе "client" (1:1 старое деление ролей 3/4/5).

    ТЗ п.45 (финальная единая модель входа): стол и постоянный профиль
    появляются только вместе, одним действием, через POST
    /api/guest/profile/link-google — до этого гость (Role 5) может
    смотреть очередь и выбрать песню в форму, но не может нажать
    "Заказать": сначала он получит TABLE_REQUIRED (стола ещё нет вообще),
    а если стол уже выбран, но профиль почему-то не подтверждён —
    GOOGLE_LINK_REQUIRED (см. проверки ниже).

    service_id (тариф) — необязателен (заказ без выбранной услуги
    по-прежнему допустим, как и раньше в этом шаге), но если передан,
    должен существовать и принадлежать этому же клубу — иначе на
    completion (services/billing_service.py) он просто тихо не будет
    найден, лучше отклонить сразу с понятной ошибкой.

    Лимит активных песен (старое: MAX_ACTIVE_SONGS_PER_USER=2, аудит Role
    3/4/5 п.6) — проверяется здесь так же, как в старом коде, ДО создания
    заказа.

    Групповой стол (утверждённая спецификация, вариант А — полноценный
    шлюз): если у гостя есть стол, заказывать можно только будучи
    одобренным участником (или админом) группы этого стола — единственная
    проверка шлюза во всём этом эндпоинте, без переиздания токена (см.
    docstring table_group_service.ensure_session_group_state).
    """
    payload = request.get_json(silent=True) or {}
    song_title = payload.get("song_title")
    artist = payload.get("artist")
    service_id = payload.get("service_id")

    if not song_title or not isinstance(song_title, str):
        return api_error(400, "VALIDATION_ERROR", "song_title обязателен")

    # ТЗ п.45: смотреть очередь и выбирать песню в форму можно сразу после
    # открытия приложения, а заказывать — только выбрав стол (единственный
    # способ это сделать — POST /api/guest/profile/link-google ниже, где
    # стол выбирается вместе со входом через Google, одним действием).
    if g.table_no is None:
        return api_error(
            409, "TABLE_REQUIRED",
            "Чтобы заказать песню, сначала выберите стол",
        )

    # Заказ не требует постоянного профиля (вход без Google): допуск решает
    # членство за столом ниже.
    if not table_group_service.is_member(g.club_id, g.table_no, g.guest_id):
        return api_error(
            403, "TABLE_ACCESS_REQUIRED",
            "У вас нет доступа к заказам за этим столом — нужно быть одобренным участником группы",
        )

    # По умолчанию None — услуга необязательна (см. докстринг выше), а
    # billing_service.check_vip_balance ниже должна получить именно None,
    # а не упасть с NameError, если гость ничего не выбрал.
    service = None
    if service_id is not None:
        if not isinstance(service_id, int):
            return api_error(400, "VALIDATION_ERROR", "service_id должен быть числом")
        service = db.session.get(Service, service_id)
        # kj_only (решение пользователя 2026-09-29: категорию "Bonus" может
        # применить только KJ) — для гостя такая категория как бы не
        # существует вообще, поэтому та же ошибка, что и для несуществующей
        # услуги, а не отдельный код: список категорий (list_services ниже)
        # её и так не показывает, это только защита на случай, если id всё
        # же передали напрямую в обход формы.
        if service is None or service.club_id != g.club_id or service.kj_only:
            return api_error(404, "SERVICE_NOT_FOUND", "Услуга не найдена")
        if g.table_no is not None and service_id in category_service.blocked_service_ids(g.club_id, g.table_no):
            return api_error(409, "CATEGORY_BLOCKED", "Эта категория сейчас недоступна за вашим столом")

    # ДОБАВЛЕНО (2026-10): тональность по желанию гостя, от -6 до +6.
    tone = payload.get("tone")
    if tone is not None:
        if isinstance(tone, bool) or not isinstance(tone, int) or tone < -6 or tone > 6:
            return api_error(400, "VALIDATION_ERROR", "tone должен быть числом от -6 до 6")
        if tone == 0:
            tone = None

    # ДОБАВЛЕНО (2026-10-09): ссылка YouTube, по которой гость нашёл песню.
    # Сохраняется только ссылка на YouTube (решение пользователя), иначе — нет.
    song_url = payload.get("song_url")
    if not isinstance(song_url, str) or not YOUTUBE_URL_RE.match(song_url.strip()) or len(song_url.strip()) > 500:
        song_url = None
    else:
        song_url = song_url.strip()
    is_karaoke = payload.get("is_karaoke") is True and song_url is not None

    active_count = vip_service.count_active_orders(g.club_id, g.guest_id)
    max_active = current_app.config["MAX_ACTIVE_SONGS_PER_GUEST"]
    if active_count >= max_active:
        return api_error(
            409, "ACTIVE_SONGS_LIMIT",
            f"Можно иметь не более {max_active} заказов одновременно — дождитесь, пока сыграет текущий",
        )

    # ДОБАВЛЕНО (2026-10): случайный повтор той же песни (в любой категории).
    if vip_service.has_active_duplicate(g.club_id, g.guest_id, song_title, artist, g.table_no):
        return api_error(
            409, "DUPLICATE_SONG",
            "Эта песня уже заказана — вами или за вашим столом. Чтобы поменять категорию, откройте «Мои заказы» и нажмите «Заменить песню».",
        )

    detected_guest_type, _vip = _guest_type_and_vip(g.club_id, g.guest_id)
    guest_type = detected_guest_type or ("no_table" if g.table_no is None else "client")

    # Запрос пользователя 2026-09-30: если у VIP-гостя баланс уходит в
    # минус с учётом уже заказанных, но ещё не списанных песен — новую
    # песню заказать нельзя (см. docstring billing_service.check_vip_balance).
    balance_check = billing_service.check_vip_balance(g.club_id, g.guest_id, guest_type, service)
    if balance_check.blocked:
        return api_error(
            409, "VIP_BALANCE_NEGATIVE",
            "Пополните баланс, чтобы заказать ещё одну песню",
        )

    order = Order(
        telegram_user_id=g.guest_id,
        club_id=g.club_id,
        table_no=g.table_no,
        guest_type=guest_type,
        song_title=song_title,
        artist=artist,
        service_id=service_id,
        tone=tone,
        song_url=song_url, is_karaoke=is_karaoke,
        source="guest",
        channel="webapp",
        **_auto_accept_fields(g.club_id, g.guest_id, guest_type),
    )
    db.session.add(order)
    db.session.commit()
    _maybe_auto_enable_chat(g.club_id)

    emit_order_created(order)

    # Запрос пользователя 2026-09-19: сразу в ответе на отправку — номер
    # места в общей очереди клуба (см. docstring
    # table_board_service.get_club_queue_positions), чтобы фронтенд
    # написал "Заказ отправлен! Ваш номер в очереди: N", а не звучал так,
    # будто нужно чьё-то отдельное подтверждение.
    data = order.to_dict()
    data["queue_position"] = table_board_service.get_club_queue_positions(g.club_id).get(order.id)
    return api_ok(data, status_code=201)


def _maybe_auto_enable_chat(club_id: int) -> None:
    """Общий чат включается сам, когда 5 столов сделали по 2 заказа за вечер.
    Работает только если KJ включил автоматику (Club.chat_auto_enabled)."""
    club = db.session.get(Club, club_id)
    if club is None or not club.chat_auto_enabled or club.chat_enabled:
        return
    from services import cashback_service

    since = cashback_service.evening_start(club, datetime.now(timezone.utc))
    rows = (
        db.session.query(Order.table_no, db.func.count(Order.id))
        .filter(
            Order.club_id == club_id,
            Order.table_no.isnot(None),
            Order.created_at >= since,
            Order.status != STATUS_REJECTED,
        )
        .group_by(Order.table_no)
        .all()
    )
    busy_tables = sum(1 for _table_no, count in rows if count >= 2)
    if busy_tables >= (club.chat_auto_tables or 5):
        club.chat_enabled = True
        db.session.commit()



@bp.get("/services")
@require_guest
def list_services():
    """Тарифы клуба (старое: services/venue_services, аудит п.12) — гость
    видит одинаковый прайс независимо от роли; VIP просто может расплатиться
    балансом при завершении песни (billing_service), не-VIP — вне бота.

    kj_only=True (категория "Bonus", решение пользователя 2026-09-29) сюда
    не попадает вообще — такую категорию гость не должен ни видеть в форме
    заказа, ни выбрать. Ставить её можно только самому KJ, отдельно на уже
    принятом заказе (см. routes/kj.py::update_order_category_route)."""
    from services import category_service
    category_service.reset_extra_categories_for_day(g.club_id)
    services = (
        Service.query.filter_by(club_id=g.club_id, kj_only=False, temp_hidden=False, is_enabled=True)
        .order_by(Service.id.asc()).all()
    )
    # Категории, которые ведущий запретил именно этому столу на сегодня.
    if g.table_no is not None:
        blocked = set(category_service.blocked_service_ids(g.club_id, g.table_no))
        services = [s for s in services if s.id not in blocked]
    return api_ok([s.to_dict() for s in services])


def _norm_song_text(value) -> str:
    return " ".join((value or "").lower().split())


def _mark_ordered_today(club_id: int, items: list[dict]) -> list[dict]:
    """
    Помечает в результатах поиска песни, которые в этом клубе уже кто-то
    заказал за последние сутки (запрос пользователя 2026-10: "чтоб другим
    цветом выделялись песни заказанные" — в списке песен у гостя). Только
    подсказка цветом: заказать такую песню по-прежнему можно. Отклонённые
    и ошибочные заказы не считаются. Сравнение по названию + исполнителю
    без учёта регистра и лишних пробелов; если у заказа или у результата
    исполнитель не указан — достаточно совпадения названия.
    """
    if not items:
        return items
    since = datetime.now(timezone.utc) - timedelta(days=1)
    # ИЗМЕНЕНО (2026-10, запрос пользователя: "Закрыть столы полностью
    # завершает вечер"): песни прошлого вечера не помечаются — только то,
    # что заказано после последнего закрытия вечера.
    club = db.session.get(Club, club_id)
    evening_closed_at = club.evening_closed_at if club is not None else None
    if evening_closed_at is not None and evening_closed_at > since:
        since = evening_closed_at
    rows = (
        Order.query.with_entities(Order.song_title, Order.artist)
        .filter(
            Order.club_id == club_id,
            Order.created_at >= since,
            # ИЗМЕНЕНО (2026-10, запрос пользователя): пометка только у реально
            # спетых песен (нажато или автоматически сработало "Готово").
            Order.status.in_([STATUS_COMPLETED, "playing"]),
        )
        .all()
    )
    pairs = set()
    titles_any = set()
    titles_without_artist = set()
    for song_title, artist in rows:
        title_key = _norm_song_text(song_title)
        artist_key = _norm_song_text(artist)
        if not title_key:
            continue
        titles_any.add(title_key)
        if artist_key:
            pairs.add((title_key, artist_key))
        else:
            titles_without_artist.add(title_key)
    for item in items:
        title_key = _norm_song_text(item.get("title"))
        artist_key = _norm_song_text(item.get("artist"))
        if not title_key:
            item["ordered_today"] = False
        elif not artist_key:
            item["ordered_today"] = title_key in titles_any
        else:
            item["ordered_today"] = (title_key, artist_key) in pairs or title_key in titles_without_artist
    return items


@bp.get("/songs/search")
@require_guest
def search_songs():
    """
    Старое: bot.py::inline_search без спецпрефиксов "kj:"/"replace:" (аудит
    п.1) — доступно любому гостю клуба (VIP/клиент со столом/без стола,
    Role 3/4/5 — старый код тоже не ограничивал по роли, только по наличию
    venue_id). Префиксы "kj:" (ручное добавление KJ) и "replace:" (замена
    песни, к тому же не проверявшая в старом коде владельца заказа — аудит,
    находка №3) сюда сознательно не перенесены: это отдельные, ещё не
    реализованные функции, а не часть самого поиска.
    """
    query = request.args.get("q", "")
    songs = song_service.search_songs(g.club_id, query)
    return api_ok(_mark_ordered_today(g.club_id, [s.to_dict() for s in songs]))


@bp.post("/songs/ai-search")
@require_guest
def ai_search_songs():
    """
    Старое: /ai команда бота + ai_search_handlers.py + ai_search.py (аудит
    п.2) — свободное текстовое описание песни -> Claude извлекает 1-3
    вероятных "исполнитель - название" -> Genius ищет реальные треки.
    Доступно любому типу гостя, как и старая команда /ai (проверки роли не
    было). Результат — НЕ из каталога клуба (нет id) и не создаёт заказ сам
    по себе; выбор конкретного варианта на фронтенде заполняет обычную форму
    заказа — та же самая адаптация под веб-UI, что и у GET /songs/search
    (п.1), тот же существующий /api/guest/order с лимитом активных песен
    подхватывается автоматически, без дублирования этой логики здесь.
    """
    payload = request.get_json(silent=True) or {}
    text = payload.get("text", "")
    if not isinstance(text, str) or not text.strip():
        return api_error(400, "VALIDATION_ERROR", "text обязателен и должен быть непустой строкой")

    results = ai_search_service.ai_powered_search(text.strip())
    if isinstance(results, list) and all(isinstance(x, dict) for x in results):
        results = _mark_ordered_today(g.club_id, results)
    return api_ok(results)


# Скриншот сжимается до разумного размера ещё на фронтенде (canvas, см.
# guest-app/src/App.jsx) — это ограничение просто честный верхний предел,
# чтобы случайно присланный огромный оригинал (гость обошёл сжатие,
# прислав файл напрямую через API) не улетел в Claude API как есть.
MAX_SCREENSHOT_BASE64_LEN = 8_000_000


@bp.post("/songs/screenshot-search")
@require_guest
def screenshot_search_songs():
    """
    Третий способ поиска песни (см. ai_search_songs выше) — гость вместо
    текста присылает скриншот (например, из Shazam/Spotify/ВК), где видно
    название и исполнителя. Картинка приходит как base64 в теле JSON (без
    multipart — так проще на фронтенде через FileReader/canvas). Дальше
    Клод смотрит на картинку вместо текста (ai_search_service._ask_claude_vision),
    а остальной путь (iTunes-поиск, выбор варианта гостем, обычный
    /api/guest/order) не отличается от ai_search_songs.
    """
    # ОТКЛЮЧЕНО (запрос пользователя 2026-10-09: "распознавание скриншота в
    # поиске вообще удали, не нужно тратить на это баланс"). Claude больше не
    # вызывается; скриншот гость отправляет ведущему ("📷 Заказ через скриншот").
    return api_error(410, "SCREENSHOT_SEARCH_DISABLED", "Распознавание скриншота отключено")

    payload = request.get_json(silent=True) or {}
    image_base64 = payload.get("image_base64", "")
    media_type = payload.get("media_type", "")

    if not isinstance(image_base64, str) or not image_base64.strip():
        return api_error(400, "VALIDATION_ERROR", "image_base64 обязателен и должен быть непустой строкой")
    if len(image_base64) > MAX_SCREENSHOT_BASE64_LEN:
        return api_error(400, "IMAGE_TOO_LARGE", "Изображение слишком большое")
    if media_type not in ai_search_service.ALLOWED_SCREENSHOT_TYPES:
        return api_error(400, "VALIDATION_ERROR", "media_type должен быть image/jpeg, image/png или image/webp")

    results = ai_search_service.screenshot_powered_search(image_base64.strip(), media_type)
    if isinstance(results, list) and all(isinstance(x, dict) for x in results):
        results = _mark_ordered_today(g.club_id, results)
    return api_ok(results)


@bp.post("/vip/request")
@require_guest
def request_vip():
    """Старое: handlers/client.py::request_vip_status (аудит п.8А)."""
    existing = vip_service.get_pending_vip_request(g.club_id, g.guest_id)
    if existing is not None:
        return api_error(409, "VIP_REQUEST_PENDING", "Заявка уже отправлена, ждите решения KJ")

    existing_vip = vip_service.get_vip_client(g.club_id, g.guest_id)
    if existing_vip is not None:
        return api_error(409, "ALREADY_VIP", "Вы уже VIP")

    result = vip_service.create_vip_request(g.club_id, g.guest_id, g.table_no)
    if result.outcome == "requires_google_link":
        return api_error(
            409, "GOOGLE_LINK_REQUIRED",
            "Чтобы подать заявку на VIP, сначала сохраните профиль через Google",
        )

    emit_vip_request_created(result.request)
    return api_ok(result.request.to_dict(), status_code=201)


@bp.post("/vip/topup-request")
@require_guest
def request_vip_topup():
    """
    Кнопка "Запросить пополнение" у VIP-гостя, чей баланс уже ушёл в минус
    (см. billing_service.is_vip_balance_blocked, поле vip_balance_blocked в
    /me) — сама заявка деньги не переводит, только уведомляет KJ, см.
    докстринг services/vip_topup_request_service.py.
    """
    vip = vip_service.get_vip_client(g.club_id, g.guest_id)
    if vip is None:
        return api_error(403, "NOT_VIP", "Запрос на пополнение доступен только VIP-гостям")

    result = vip_topup_request_service.request_topup(g.club_id, g.guest_id)
    return api_ok(result.request.to_dict(), status_code=201 if result.outcome == "ok" else 200)


@bp.post("/profile/link-google")
@require_guest
def link_google():
    """
    ТЗ п.45 — единственный экран "выберите стол и войдите через Google":
    номер стола и постоянная идентификация гостя устанавливаются здесь
    ОДНИМ действием (заменяет прежний механизм access_code/redeem,
    удалён целиком, и прежнее деление на "способ 1"/"способ 2" — QR
    больше никогда не приносит номер стола сам по себе). table_no
    обязателен в теле запроса, если у гостя ещё вообще нет стола (до этого
    вызова он может только смотреть очередь и выбирать песню в форму, но
    не заказывать); если стол уже выбран этим же способом ранее, а гость
    сейчас лишь переключается на другой уже существующий Google-аккаунт —
    table_no можно не передавать снова, тогда используется уже известный
    стол. После успешного вызова гость получает стол, постоянный профиль и
    становится Role 4 (или 3, если уже был одобрен как VIP).

    guest_account_service.link_google САМ решает: если для этого
    Google-аккаунта в этом клубе уже есть постоянный профиль — им
    становится ОН (то немногое, что гость успел сделать в текущей сессии
    ДО этого вызова, теряется — редкий случай "уже привязывал с другого
    устройства", решение по п.45); если аккаунта ещё нет — постоянным
    номером становится ТЕКУЩИЙ guest_id этой сессии, поэтому всё, что
    гость уже заказал/добавил в избранное до этого вызова, никуда не
    девается — оно и так уже записано на этот номер.
    """
    payload = request.get_json(silent=True) or {}
    credential = payload.get("google_credential")
    table_no = payload.get("table_no")

    if table_no is None:
        if g.table_no is None:
            return api_error(400, "VALIDATION_ERROR", "table_no обязателен — сначала выберите стол")
        effective_table_no = g.table_no
    else:
        if not isinstance(table_no, int) or isinstance(table_no, bool) or table_no <= 0:
            return api_error(400, "VALIDATION_ERROR", "table_no должен быть положительным числом")
        # KJ-04 доп. ТЗ "KJ Pro": у клуба может быть настроено количество
        # столов (Club.table_count, KJ управляет им через
        # PUT /api/kj/table-settings/<club_id>) — старый бот проверял именно
        # здесь (bot.py/handlers/client.py: table_number > venue.table_count
        # -> "table_count_exceeded"). table_count=None означает "без
        # ограничения" (клуб ещё не настроил) — тогда пропускаем проверку.
        club = db.session.get(Club, g.club_id)
        # 2026-10-13: доп. столы ("7/1 Vip") тоже допустимы — см. extra_table_service.
        from services import extra_table_service
        if club is not None and not extra_table_service.is_valid_table(club, table_no):
            return api_error(400, "TABLE_OUT_OF_RANGE", extra_table_service.out_of_range_message(club))
        effective_table_no = table_no

    try:
        identity = verify_google_credential(
            current_app.config["GOOGLE_AUTH_MODE"], current_app.config["GOOGLE_CLIENT_ID"], credential,
        )
    except GoogleAuthError as exc:
        return api_error(401, "GOOGLE_AUTH_FAILED", exc.message)

    result = guest_account_service.link_google(g.club_id, g.guest_id, identity["sub"], identity.get("email"))
    new_guest_id = result.account.telegram_user_id

    # Групповой стол: если постоянная личность отличается от текущей
    # (нашёлся уже существовавший профиль) — переносим членство/заявку по
    # той же логике, что раньше применялась к погашению VIP-кода (см.
    # docstring table_group_service.transfer_identity — сама разбирается,
    # что переносить нечего, если у гостя ещё не было стола). Групповое
    # состояние на выбранном столе создаётся/подтверждается для итоговой
    # личности в любом случае — стол выбирается здесь всегда впервые.
    if new_guest_id != g.guest_id:
        table_group_service.transfer_identity(g.club_id, effective_table_no, g.guest_id, new_guest_id)
    table_group_state = table_group_service.ensure_session_group_state(g.club_id, effective_table_no, new_guest_id)

    # Живой стол в БД (см. models.py::GuestStatus, auth.py::require_guest) —
    # чтобы список гостей в KJ Panel видел актуальный стол сразу, не
    # дожидаясь первого заказа этого гостя.
    guest_status_service.set_table(g.club_id, new_guest_id, effective_table_no)

    token = issue_guest_token(
        new_guest_id, g.club_id, effective_table_no,
        current_app.config["GUEST_JWT_SECRET"], current_app.config["GUEST_JWT_TTL_SECONDS"],
    )
    return api_ok({
        # Строкой — см. комментарий в create_session выше.
        "guest_id": str(new_guest_id), "club_id": g.club_id, "table_no": effective_table_no,
        "token": token, "table_group_status": table_group_state.status,
        "account": result.account.to_dict(),
    })


@bp.post("/order/<int:order_id>/priority-request")
@require_guest
def request_order_priority(order_id):
    """
    Гость просит приоритет для своей песни за столом (2026-10). Заявка уходит
    KJ, песня поднимется только после его подтверждения. Нельзя, если песня
    уже с приоритетом, уже ждёт решения, или уже первая/вторая в очереди.
    """
    from services.table_board_service import ACTIVE_TABLE_STATUSES, table_queue_orders

    order = db.session.get(Order, order_id)
    if order is None or order.club_id != g.club_id or order.telegram_user_id != g.guest_id:
        return api_error(404, "ORDER_NOT_FOUND", "Заказ не найден")
    if g.table_no is None or order.table_no != g.table_no:
        return api_error(403, "TABLE_ACCESS_REQUIRED", "Приоритет можно попросить только за своим столом")
    if order.status not in ACTIVE_TABLE_STATUSES:
        return api_error(409, "ORDER_NOT_ACTIVE", "Приоритет можно попросить только для активной песни")
    if order.priority_slot is not None:
        return api_error(409, "ALREADY_PRIORITY", "Эта песня уже с приоритетом")
    if order.priority_requested:
        return api_error(409, "REQUEST_ALREADY_PENDING", "Запрос уже отправлен — дождитесь решения KJ")

    queue = table_queue_orders(g.club_id, order.table_no)
    index = next((i for i, o in enumerate(queue) if o.id == order.id), None)
    if index is not None and index < 2:
        return api_error(409, "PRIORITY_NOT_NEEDED", "Песня уже первая или вторая в очереди стола")

    order.priority_requested = True
    db.session.commit()
    emit_order_priority_requested(order)
    return api_ok(order.to_dict())


@bp.post("/profile/table-no-login")
@require_guest
def choose_table_without_login():
    """
    Вход без Google (запрос пользователя 2026-10): гость просто выбирает
    номер стола. Имя не спрашивается — в панели KJ он виден как "Гость
    стол N". Постоянного профиля нет, поэтому избранного, VIP и кэшбэка
    у него не будет; заказывать за столом он может, пока он сам — главный
    за этим столом (см. table_group_service.no_login_admin_locked).
    """
    from services import extra_table_service

    payload = request.get_json(silent=True) or {}
    table_no = payload.get("table_no")

    if g.table_no is not None:
        return api_error(409, "TABLE_ALREADY_SET", "Стол уже выбран")
    if not isinstance(table_no, int) or isinstance(table_no, bool) or table_no <= 0:
        return api_error(400, "VALIDATION_ERROR", "table_no обязателен и должен быть положительным числом")

    club = db.session.get(Club, g.club_id)
    if club is not None and not extra_table_service.is_valid_table(club, table_no):
        return api_error(400, "TABLE_OUT_OF_RANGE", extra_table_service.out_of_range_message(club))

    table_group_state = table_group_service.ensure_session_group_state(g.club_id, table_no, g.guest_id)
    guest_status_service.set_table(g.club_id, g.guest_id, table_no)

    token = issue_guest_token(
        g.guest_id, g.club_id, table_no,
        current_app.config["GUEST_JWT_SECRET"], current_app.config["GUEST_JWT_TTL_SECONDS"],
    )
    return api_ok({
        "guest_id": str(g.guest_id), "club_id": g.club_id, "table_no": table_no,
        "token": token, "table_group_status": table_group_state.status, "account": None,
    })


@bp.put("/profile/name")
@require_guest
def set_display_name():
    """
    Гость задаёт/меняет своё отображаемое имя (запрос пользователя 2026-09,
    "самопереименование гостя") — это имя видит KJ в списке гостей и в
    карточке гостя KJ Panel (см. services/guest_directory_service.py)
    вместо (точнее, в дополнение к) голого номера guest_id. Хранится на
    постоянном профиле (models.py::GuestAccount.display_name), как и email
    — поэтому доступно только ПОСЛЕ входа через Google (см. link_google
    выше): до этого у гостя ещё нет записи, к которой можно привязать имя,
    тот же принцип, что и у request_vip/add_favorite. Менять можно сколько
    угодно раз — это не разовая настройка при активации, а именно
    "переименование".
    """
    payload = request.get_json(silent=True) or {}
    raw_name = payload.get("display_name")

    if not isinstance(raw_name, str):
        return api_error(400, "VALIDATION_ERROR", "display_name обязателен и должен быть строкой")

    name = raw_name.strip()
    if not name:
        return api_error(400, "VALIDATION_ERROR", "Имя не может быть пустым")
    if len(name) > guest_account_service.MAX_DISPLAY_NAME_LEN:
        return api_error(
            400, "VALIDATION_ERROR",
            f"Имя не должно быть длиннее {guest_account_service.MAX_DISPLAY_NAME_LEN} символов",
        )

    account = guest_account_service.set_display_name(g.club_id, g.guest_id, name)
    if account is None:
        return api_error(
            409, "GOOGLE_LINK_REQUIRED",
            "Чтобы задать имя, сначала войдите через Google",
        )

    return api_ok(account.to_dict())


@bp.put("/profile/photo")
@require_guest
def set_my_photo():
    """
    Гость сам загружает своё фото, рядом с тем же экраном, где меняет имя
    (запрос пользователя 2026-10-01: "клиент сам загружает своё фото (но
    это не обязательно) там же где Изменить имя") — необязательное,
    photo_data_url: null убирает уже загруженное фото. Фронтенд должен
    прислать уже уменьшенную картинку (см. Guest App ProfileNamePanel),
    здесь только защитный предел на размер строки, тот же, что и у KJ-
    версии этого же поля (routes/kj.py::set_guest_photo).
    """
    payload = request.get_json(silent=True) or {}
    photo_data_url = payload.get("photo_data_url")

    if photo_data_url is not None:
        if not isinstance(photo_data_url, str) or not photo_data_url.startswith("data:image/"):
            return api_error(400, "VALIDATION_ERROR", "photo_data_url должен быть изображением")
        if len(photo_data_url) > 2_000_000:
            return api_error(400, "VALIDATION_ERROR", "Фото слишком большое")

    account = guest_account_service.set_photo(g.club_id, g.guest_id, photo_data_url)
    if account is None:
        return api_error(
            409, "GOOGLE_LINK_REQUIRED",
            "Чтобы загрузить фото, сначала войдите через Google",
        )

    return api_ok(account.to_dict())


@bp.delete("/profile")
@require_guest
def delete_my_profile():
    """
    "Удалить мои данные" (запрос пользователя 2026-10-04, право на
    удаление персональных данных) — гость сам стирает свой постоянный
    профиль (имя, фото, привязку Google) одним нажатием, сразу и
    полностью, без подтверждения диджеем/админом (см.
    guest_account_service.delete_account). После этого /me снова вернёт
    has_permanent_profile=False — то же состояние, что и до первого входа
    через Google, но guest_id сессии не меняется, поэтому уже сделанные
    заказы/VIP-баланс продолжают работать, просто больше ни с каким
    именем/фото/почтой не связаны.
    """
    deleted = guest_account_service.delete_account(g.club_id, g.guest_id)
    if not deleted:
        return api_error(404, "NO_PROFILE", "Постоянный профиль не найден — нечего удалять")
    return api_ok({"deleted": True})


@bp.get("/vip/transactions")
@require_guest
def list_vip_transactions():
    """
    Старое: handlers/vip.py::vip_finances (аудит-отчёт по Finance/cashback
    history) — 4 отдельные секции по типу с промежуточными итогами,
    Telegram-сообщение. Здесь по решению — единая хронологическая лента
    (мобильный React-список), одним запросом, включая ручные корректировки
    KJ (topup/manual_debit), которые в старом боте гостю не были видны
    вообще (аудит, найденный баг №7 по VIP-пополнению).

    ?days=N — необязательный период (как старые кнопки
    сегодня/неделя/месяц), без параметра — последние `limit` операций без
    ограничения по дате.
    """
    days = request.args.get("days", type=int)
    transactions = vip_service.list_transactions(g.club_id, g.guest_id, days=days)
    # Очищенные гостем отрезки "Финансов" (2026-10-09) не показываются; баланс не меняется.
    cleared = stats_clear_service.ranges("guest_finance", f"{g.club_id}:{g.guest_id}")
    transactions = [tx for tx in transactions if not stats_clear_service.is_cleared(tx.created_at, cleared)]
    return api_ok([
        {
            "id": tx.id,
            "amount": float(tx.amount),
            "type": tx.type,
            "description": tx.description,
            "order_id": tx.order_id,
            "created_at": tx.created_at.isoformat() if tx.created_at else None,
        }
        for tx in transactions
    ])


# ДОБАВЛЕНО (2026-10-09): гость очищает у себя "Историю" или "Финансы"
# за день/неделю/месяц/год. Только у себя: KJ и админка видят всё.
@bp.post("/history/clear")
@require_guest
def clear_history():
    payload = request.get_json(silent=True) or {}
    kind = payload.get("kind")
    scope = {"history": "guest_history", "finance": "guest_finance"}.get(kind)
    if scope is None:
        return api_error(400, "VALIDATION_ERROR", "kind: history или finance")
    try:
        stats_clear_service.clear(scope, f"{g.club_id}:{g.guest_id}", payload.get("period"))
    except ValueError:
        return api_error(400, "VALIDATION_ERROR", "period: day, week, month или year")
    return api_ok({"cleared": True})


@bp.post("/favorites")
@require_guest
def add_favorite():
    """Старое: handlers/client.py::order_favorite (аудит п.3). Здесь без
    привязки к каталогу песен (его пока нет, см. отчёт п.1) — песня
    сохраняется как есть."""
    payload = request.get_json(silent=True) or {}
    song_title = payload.get("song_title")
    artist = payload.get("artist")
    service_id = payload.get("service_id")

    # Вход без Google (2026-10): у гостя за столом без постоянного профиля
    # избранного нет — только заказ песни.
    if g.table_no is not None and guest_account_service.get_by_guest_id(g.club_id, g.guest_id) is None:
        return api_error(409, "GOOGLE_LINK_REQUIRED", "Избранное доступно после входа через Google")

    if not song_title or not isinstance(song_title, str):
        return api_error(400, "VALIDATION_ERROR", "song_title обязателен")
    if service_id is not None:
        if not isinstance(service_id, int):
            return api_error(400, "VALIDATION_ERROR", "service_id должен быть числом")
        service = db.session.get(Service, service_id)
        # kj_only — см. create_order выше: если бы это разрешить, гость мог
        # бы сохранить "Bonus" в избранное и потом заказать её через
        # reorder_favorite в обход проверки в create_order.
        if service is None or service.club_id != g.club_id or service.kj_only:
            return api_error(404, "SERVICE_NOT_FOUND", "Услуга не найдена")

    favorite = vip_service.add_favorite(g.club_id, g.guest_id, song_title, artist, service_id)
    return api_ok(favorite.to_dict(), status_code=201)


@bp.get("/favorites")
@require_guest
def list_favorites():
    favorites = vip_service.list_favorites(g.club_id, g.guest_id)
    return api_ok([f.to_dict() for f in favorites])


@bp.delete("/favorites/<int:favorite_id>")
@require_guest
def delete_favorite(favorite_id):
    result = vip_service.remove_favorite(g.club_id, g.guest_id, favorite_id)
    if result.outcome == "not_found":
        return api_error(404, "FAVORITE_NOT_FOUND", "Не найдено")
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Это не ваше избранное")
    return api_ok({"deleted": True})


@bp.post("/favorites/<int:favorite_id>/reorder")
@require_guest
def reorder_favorite(favorite_id):
    """Старое: handlers/client.py|vip.py::fav_reorder (аудит п.3-4) —
    "повторный заказ" в старой системе — это и есть заказ из избранного,
    отдельного экрана истории с кнопкой "заказать снова" не было.

    Тот же шлюз группового стола, что и в create_order выше — заказ из
    избранного создаёт настоящий Order за столом гостя, поэтому проверка
    членства обязательна и здесь, а не только в основном пути заказа.

    ТЗ п.45: тот же гейт "без стола заказ недоступен" и "без Google заказ
    недоступен", что и в create_order.

    ДОБАВЛЕНО (запрос пользователя: категория при заказе из избранного
    должна выбираться заново каждый раз, а не браться автоматически из
    того, что было сохранено в самой записи избранного) — та же
    обязательная проверка service_id, что и в create_order (решение
    пользователя 2026-09-23 про основную форму заказа и форму замены
    песни — теперь и здесь).
    """
    payload = request.get_json(silent=True) or {}
    service_id = payload.get("service_id")

    if g.table_no is None:
        return api_error(409, "TABLE_REQUIRED", "Чтобы заказать песню, сначала выберите стол")

    if guest_account_service.get_by_guest_id(g.club_id, g.guest_id) is None:
        return api_error(409, "GOOGLE_LINK_REQUIRED", "Чтобы заказать песню, сначала войдите через Google")

    if not table_group_service.is_member(g.club_id, g.table_no, g.guest_id):
        return api_error(
            403, "TABLE_ACCESS_REQUIRED",
            "У вас нет доступа к заказам за этим столом — нужно быть одобренным участником группы",
        )

    if service_id is None or isinstance(service_id, bool) or not isinstance(service_id, int):
        return api_error(400, "VALIDATION_ERROR", "service_id обязателен")
    service = db.session.get(Service, service_id)
    if service is None or service.club_id != g.club_id or service.kj_only:
        return api_error(404, "SERVICE_NOT_FOUND", "Услуга не найдена")

    guest_type, _vip = _guest_type_and_vip(g.club_id, g.guest_id)
    guest_type = guest_type or ("no_table" if g.table_no is None else "client")
    max_active = current_app.config["MAX_ACTIVE_SONGS_PER_GUEST"]

    # Та же проверка баланса, что и в create_order — повторный заказ из
    # избранного тоже создаёт настоящий платный Order.
    balance_check = billing_service.check_vip_balance(g.club_id, g.guest_id, guest_type, service)
    if balance_check.blocked:
        return api_error(
            409, "VIP_BALANCE_NEGATIVE",
            "Пополните баланс, чтобы заказать ещё одну песню",
        )

    # ДОБАВЛЕНО (2026-10): тон при повторном заказе из избранного — те же правила, что и в обычном заказе (от -6 до +6, ноль = без тона).
    tone = payload.get("tone")
    if tone is not None:
        if isinstance(tone, bool) or not isinstance(tone, int) or tone < -6 or tone > 6:
            return api_error(400, "VALIDATION_ERROR", "tone должен быть числом от -6 до 6")
        if tone == 0:
            tone = None

    result = vip_service.reorder_favorite(
        g.club_id, g.guest_id, g.table_no, guest_type, favorite_id, max_active, service_id, tone=tone,
    )
    if result.outcome == "not_found":
        return api_error(404, "FAVORITE_NOT_FOUND", "Не найдено")
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Это не ваше избранное")
    if result.outcome == "duplicate":
        return api_error(
            409, "DUPLICATE_SONG",
            "Эта песня уже заказана — вами или за вашим столом. Чтобы поменять категорию, откройте «Мои заказы» и нажмите «Заменить песню».",
        )
    if result.outcome == "limit_reached":
        return api_error(
            409, "ACTIVE_SONGS_LIMIT",
            f"Можно иметь не более {max_active} заказов одновременно — дождитесь, пока сыграет текущий",
        )

    emit_order_created(result.order)
    # 2026-10-14: как и в create_order — номер места в очереди в ответе, чтобы гость
    # видел "Ваш номер в очереди: N" и при заказе из избранного.
    data = result.order.to_dict()
    data["queue_position"] = table_board_service.get_club_queue_positions(g.club_id).get(result.order.id)
    return api_ok(data, status_code=201)


@bp.post("/order/<int:order_id>/replace")
@require_guest
@_block_pending_category
def replace_order(order_id):
    """
    Заявка на замену песни в уже созданном заказе (старое: handlers/client.py
    order_action/order_replace/replace_svc_execute — согласованная и
    утверждённая пользователем спецификация замены песни).

    ИЗМЕНЕНО 2026-09-20 (решение пользователя "Нужно одобрение KJ (запрос →
    Одобрить/Отклонить)"): раньше этот эндпоинт менял песню в заказе сразу.
    Теперь он только создаёт заявку (OrderChangeRequest) — реальная замена
    происходит, когда KJ одобрит её в KJ Panel (см.
    vdj_service.approve_order_change_request, routes/kj.py). Ответ — сама
    заявка (со status="pending"), а не изменённый заказ, — заказ пока не
    менялся вообще.

    club_id/guest_id берутся ТОЛЬКО из проверенного токена (g.*), как и в
    create_order выше — владелец заказа проверяется в
    vdj_service.request_order_replace, HTTP-слой лишь маппит её outcome на
    коды ответа.
    """
    payload = request.get_json(silent=True) or {}
    song_title = payload.get("song_title")
    artist = payload.get("artist")
    service_id = payload.get("service_id")

    if not song_title or not isinstance(song_title, str):
        return api_error(400, "VALIDATION_ERROR", "song_title обязателен")
    if service_id is not None and not isinstance(service_id, int):
        return api_error(400, "VALIDATION_ERROR", "service_id должен быть числом")

    change_request, outcome = vdj_service.request_order_replace(
        order_id, g.guest_id, g.club_id, song_title, artist, service_id,
    )

    if outcome == "not_found":
        return api_error(404, "ORDER_NOT_FOUND", "Заказ не найден")
    if outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Это не ваш заказ")
    if outcome == "not_allowed":
        return api_error(
            409, "REPLACE_NOT_ALLOWED",
            "Эту песню уже нельзя заменить — заказ обрабатывается или скоро прозвучит",
        )
    if outcome == "service_not_found":
        return api_error(404, "SERVICE_NOT_FOUND", "Услуга не найдена")
    if outcome == "already_pending":
        return api_error(
            409, "REQUEST_ALREADY_PENDING",
            "Заявка по этому заказу уже отправлена — дождитесь решения KJ",
        )

    return api_ok(change_request.to_dict(), status_code=201)


# ДОБАВЛЕНО (2026-09-20, жалоба пользователя "нет возможности удалить /
# заменить / сменить категорию" в "Мои заказы"): раньше гость мог только
# заменить песню в заказе (replace_order выше) или ждать решения KJ —
# отменить свой собственный ещё не сыгранный заказ самостоятельно было
# нельзя. Разрешённые статусы — см. vdj_service.CANCELABLE_BY_GUEST_STATUSES
# (те же PENDING/QUEUED, что и у замены песни).
#
# ИЗМЕНЕНО 2026-09-20 (решение пользователя "Нужно одобрение KJ (запрос →
# Одобрить/Отклонить)"): раньше этот эндпоинт отменял заказ немедленно и
# безусловно. Теперь он только создаёт заявку — см. комментарий у
# replace_order выше, здесь ровно та же смена модели.
@bp.post("/order/<int:order_id>/cancel")
@require_guest
@_block_pending_category
def cancel_order(order_id):
    """Гость подаёт заявку на отмену своего заказа, пока он ещё не сыгран
    (см. vdj_service.request_order_cancel) — владелец заказа проверяется
    там же, HTTP-слой только маппит outcome на коды ответа. Реальная
    отмена происходит только после одобрения KJ."""
    change_request, outcome = vdj_service.request_order_cancel(order_id, g.guest_id, g.club_id)

    if outcome == "not_found":
        return api_error(404, "ORDER_NOT_FOUND", "Заказ не найден")
    if outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Это не ваш заказ")
    if outcome == "not_allowed":
        return api_error(
            409, "CANCEL_NOT_ALLOWED",
            "Этот заказ уже нельзя отменить — он обрабатывается или уже сыгран",
        )
    if outcome == "already_pending":
        return api_error(
            409, "REQUEST_ALREADY_PENDING",
            "Заявка по этому заказу уже отправлена — дождитесь решения KJ",
        )

    return api_ok(change_request.to_dict(), status_code=201)


# ДОБАВЛЕНО (2026-10, решение пользователя "без контроля KJ, удалять можно,
# если это не первая или вторая песня"): массовое удаление своих не спетых
# заказов одним нажатием. Заявки KJ не создаются; первые две песни стола не
# трогаются (см. vdj_service.cancel_all_unplayed_by_guest).
@bp.post("/order/<int:order_id>/category-response")
@require_guest
def guest_respond_category_change(order_id):
    """Гость отвечает на смену категории от KJ: accept=true — применить, false — удалить песню."""
    payload = request.get_json(silent=True) or {}
    accept = payload.get("accept")
    if not isinstance(accept, bool):
        return api_error(400, "VALIDATION_ERROR", "accept должен быть true или false")
    order, outcome = vdj_service.respond_category_change(order_id, g.guest_id, g.club_id, accept)
    if outcome == "not_found":
        return api_error(404, "ORDER_NOT_FOUND", "Заказ не найден")
    if outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Нет доступа к этому заказу")
    if outcome == "no_pending":
        return api_error(409, "NO_PENDING_CHANGE", "Смены категории нет или на неё уже ответили")
    return api_ok(order.to_dict())


@bp.post("/orders/cancel-unplayed")
@require_guest
@_block_pending_category
def cancel_unplayed_orders():
    removed = vdj_service.cancel_all_unplayed_by_guest(g.guest_id, g.club_id)
    return api_ok({
        "cancelled": len(removed),
        "order_ids": [o.id for o in removed],
    })


def _guest_labels_for_orders(orders, club_id):
    """ДОБАВЛЕНО (2026-11, запрос пользователя): в "Мои заказы" видны заказы всего стола — каждому гостю подпись: имя, если он его задал, иначе "Гость 1", "Гость 2" по порядку."""
    from models import GuestAccount
    ids_in_order = []
    for o in orders:
        if o.telegram_user_id not in ids_in_order:
            ids_in_order.append(o.telegram_user_id)
    accounts = {}
    if ids_in_order:
        accounts = {
            a.telegram_user_id: a for a in GuestAccount.query.filter(
                GuestAccount.club_id == club_id, GuestAccount.telegram_user_id.in_(ids_in_order),
            ).all()
        }
    labels = {}
    n = 0
    for gid in ids_in_order:
        acc = accounts.get(gid)
        if gid == -1:
            labels[gid] = "Ведущий"
        elif acc is not None and acc.display_name:
            labels[gid] = acc.display_name
        else:
            n += 1
            labels[gid] = f"Гость {n}"
    return labels


@bp.get("/orders")
@require_guest
def list_my_orders():
    """
    Заказы этого же гостя (той же анонимной сессии) в этом клубе.

    can_replace — вычисляется здесь же (по утверждённой матрице замены песни,
    см. vdj_service.can_replace_order), а не отдельным эндпоинтом: фронтенду
    нужно решить, показывать ли кнопку "Заменить" уже в списке заказов, без
    лишнего round-trip на каждую строку.

    ?days=N — необязательный фильтр по периоду (старое: handlers/vip.py
    ::vip_order_history, только для VIP, аудит по "Фильтрация истории
    заказов"). Здесь доступно всем ролям — это не новая бизнес-логика, а
    следствие того, что /orders в новой архитектуре и так один общий
    эндпоинт для всех, старое разделение по ролям для этого экрана не
    переносилось. Фильтруем по created_at (когда заказан), а не completed_at
    — иначе из ленты пропадали бы ещё не сыгранные заказы текущего периода
    (completed_at у них NULL), что было бы регрессией: гость смотрит на
    "мои заказы" как на живой список, а не только на историю сыгранного.
    Сравнение — timezone-aware datetime (тот же приём, что и в
    vip_service.list_transactions), без старого бага со строковым
    DATE('now', ...) и без бага отображения UTC как локального времени.

    ?scope=session — альтернатива ?days=N (ДОБАВЛЕНО 2026-09-24, жалоба
    пользователя "почему в панели гостя висят старые заказы, им уже 2 дня" и
    его же уточнение "правильно разделить на две вкладки история и мои
    заказы, мои заказы — это то что происходит в рамках одной сессии").
    Проблема с ?days=N как единственным фильтром: guest_id у вошедшего через
    Google гостя постоянный (см. docstring routes/guest.py::link_google,
    services/guest_account_service.py), а сам токен живёт до
    GUEST_JWT_TTL_SECONDS (12 часов по умолчанию) — календарные "Сегодня/
    Неделя/Месяц" тут не то же самое, что "этот приход в клуб": гость,
    вернувшийся тем же вечером или на следующий день с тем же Google-
    аккаунтом, при "Сегодня" всё ещё видел бы вперемешку и текущий заказ, и
    то, что заказывал в прошлый визит несколько часов/дней назад.
    ?scope=session вместо календарной даты берёт g.session_started_at (см.
    auth.py::require_guest) — момент выпуска ИМЕННО ЭТОГО токена, т.е. факт
    начала текущего визита, а не произвольное число дней назад. Отдельного
    состояния на клиенте (sessionStorage и т.п.) для этого не заводим —
    источник истины тот же подписанный токен, что и у guest_id/club_id/
    table_no. Используется вкладкой "Мои заказы" (Guest App), тогда как
    ?days=N остаётся у вкладки "История" — так деление на вкладки следует
    из смысла запроса, а не наоборот.

    Отклонённые (rejected) и с ошибкой (error) заказы сюда намеренно не
    попадают вообще (решение пользователя, живой тест 2026-09): гостю в его
    собственном списке они не нужны и только захламляют историю. У KJ в
    его собственной панели эти заказы по-прежнему видны как обычно, этот
    фильтр касается только эндпоинта гостя.

    Уже сыгранные (completed) заказы видны под ?days=N ("История" — там им и
    место), но исключены из ?scope=session ("Мои заказы", см. ниже) —
    подробности решения см. в комментарии у фильтра STATUS_COMPLETED внутри
    ветки scope == "session".

    waiting_position (доп. ТЗ "KJ Pro", запрос пользователя 2026-09-18) —
    номер места (с 1) в невидимом для KJ ожидании, если заказ превышает
    лимит песен на стол (см. docstring services/table_board_service.py::
    get_waiting_positions) — null у заказа, который уже виден KJ на
    карточке стола (в очереди, ждёт решения) или не привязан к столу
    вообще.

    pending_change_request (ДОБАВЛЕНО 2026-09-20, решение пользователя
    "Нужно одобрение KJ"): неразобранная заявка гостя на отмену/замену
    этого заказа, если она есть — {"id", "kind"} или null. Фронтенду это
    нужно здесь же (а не отдельным round-trip на каждую строку), чтобы
    вместо кнопок "🔁 Заменить"/"❌ Отменить" показать "ждите решения
    ведущего" — та же причина, что и у can_replace выше.
    """
    vdj_service.apply_expired_category_changes(g.club_id)
    query = Order.query.filter_by(club_id=g.club_id, telegram_user_id=g.guest_id).filter(
        Order.status.notin_([STATUS_REJECTED, STATUS_ERROR])
    )
    scope = request.args.get("scope")
    if scope == "session":
        # ИЗМЕНЕНО (запрос пользователя 2026-09-28, живой баг "в панели KJ
        # нет заказов, а в панели гостя снова висит заказ" — разбор до
        # конца: гость видел в "Мои заказы" уже сыгранную (STATUS_COMPLETED)
        # песню и не понимал, почему она до сих пор здесь, ведь KJ уже
        # нажал "Готово"). Раньше (2026-09-24) completed-заказы сессии
        # нарочно оставляли здесь же, чтобы гость сразу видел подтверждение
        # "песню спели", не переключая вкладку. На практике это выглядело
        # как зависший заказ — вкладка "Мои заказы" визуально не отличает
        # "уже сыграно" от "ещё не разобрано". Пользователь явно
        # сформулировал ожидаемое поведение: "Готово" -> уйти в историю,
        # "Убрать" -> просто удалиться. Последнее уже работает (rejected
        # исключены фильтром выше); теперь так же исключаем и completed —
        # они остаются только во вкладке "История" (?days=N, ветка ниже),
        # где как раз и есть место уже сыгранному.
        query = query.filter(Order.status != STATUS_COMPLETED)
        if g.table_no is not None:
            from sqlalchemy import or_
            query = Order.query.filter(
                Order.club_id == g.club_id,
                Order.status.notin_([STATUS_REJECTED, STATUS_ERROR, STATUS_COMPLETED]),
                or_(Order.telegram_user_id == g.guest_id, Order.table_no == g.table_no),
            )
        # session_started_at может быть None только если в токене почему-то
        # нет iat (в токенах, выпущенных issue_guest_token, он есть всегда) —
        # тогда ведём себя как без фильтра вовсе, а не роняем запрос 500-й.
        if g.session_started_at is not None:
            query = query.filter(Order.created_at >= g.session_started_at)
    else:
        days = request.args.get("days", type=int)
        if days is not None:
            from datetime import datetime, timedelta, timezone
            cutoff = datetime.now(timezone.utc) - timedelta(days=days)
            query = query.filter(Order.created_at >= cutoff)
        # Очищенные гостем отрезки "Истории" (2026-10-09) не показываются.
        query = query.filter(
            stats_clear_service.exclude(Order.created_at, "guest_history", f"{g.club_id}:{g.guest_id}")
        )
    orders = query.order_by(Order.created_at.asc()).all()
    vdj = get_vdj_client(g.club_id)
    waiting_positions = table_board_service.get_waiting_positions(g.club_id, g.guest_id)
    # Запрос пользователя 2026-09-19: номер места гостя в ОБЩЕЙ очереди
    # клуба (по всем столам) — см. docstring
    # table_board_service.get_club_queue_positions. Пересчитывается заново
    # при каждом опросе, поэтому список "Мои заказы" сам покажет, как номер
    # уменьшается по ходу вечера, без отдельных действий гостя.
    queue_positions = table_board_service.get_club_queue_positions(g.club_id)

    # Один запрос на все неразобранные заявки этих заказов сразу, а не по
    # одной на каждую строку (тот же принцип, что и у waiting_positions/
    # queue_positions выше — они тоже посчитаны один раз для всего списка).
    order_ids = [order.id for order in orders]
    pending_requests_by_order = {}
    if order_ids:
        pending_change_requests = (
            OrderChangeRequest.query
            .filter(
                OrderChangeRequest.order_id.in_(order_ids),
                OrderChangeRequest.status == STATUS_ORDER_CHANGE_PENDING,
            )
            .all()
        )
        for change_request in pending_change_requests:
            pending_requests_by_order[change_request.order_id] = {
                "id": change_request.id,
                "kind": change_request.kind,
            }

    # Последнее решение ведущего по замене песни (одобрено/отклонено) за последние 3 дня —
    # гость видит уведомление «было → стало» (см. guest-app: change_decision).
    decisions_by_order = {}
    if order_ids:
        from datetime import datetime as _dt, timedelta as _td, timezone as _tz
        since = _dt.now(_tz.utc) - _td(days=3)
        decided = (
            OrderChangeRequest.query
            .filter(
                OrderChangeRequest.order_id.in_(order_ids),
                OrderChangeRequest.guest_id == g.guest_id,
                OrderChangeRequest.kind == "replace",
                OrderChangeRequest.status.in_(["approved", "rejected"]),
                OrderChangeRequest.decided_at >= since,
            )
            .order_by(OrderChangeRequest.decided_at.desc(), OrderChangeRequest.id.desc())
            .all()
        )
        for cr in decided:
            if cr.order_id not in decisions_by_order:
                decisions_by_order[cr.order_id] = {
                    "id": cr.id,
                    "status": cr.status,
                    "old_song_title": cr.old_song_title,
                    "old_artist": cr.old_artist,
                    "new_song_title": cr.new_song_title,
                    "new_artist": cr.new_artist,
                }

    result = []
    labels = _guest_labels_for_orders(orders, g.club_id)
    for order in orders:
        data = order.to_dict()
        mine = order.telegram_user_id == g.guest_id
        data["is_mine"] = mine
        data["guest_label"] = labels.get(order.telegram_user_id) if mine else None
        if not mine:
            data["telegram_user_id"] = None
        data["can_replace"] = mine and vdj_service.can_replace_order(order, vdj)
        data["waiting_position"] = waiting_positions.get(order.id)
        data["queue_position"] = queue_positions.get(order.id)
        data["pending_change_request"] = pending_requests_by_order.get(order.id) if mine else None
        data["change_decision"] = decisions_by_order.get(order.id) if mine else None
        result.append(data)
    return api_ok(result)


def _require_table(f):
    """Общая проверка для всех /table-group/* эндпоинтов ниже — они имеют
    смысл только у гостя со столом (Role 5 эта механика не касается,
    утверждённое решение)."""
    from functools import wraps

    @wraps(f)
    def wrapper(*args, **kwargs):
        if g.table_no is None:
            return api_error(400, "NO_TABLE", "У вас нет стола — групповой стол недоступен")
        return f(*args, **kwargs)
    return wrapper


@bp.get("/table-group")
@require_guest
@_require_table
def get_table_group():
    """
    Состояние группового стола гостя — участники (в порядке входа, кто
    админ) и, только если сам вызывающий админ, список ожидающих заявок на
    вход (аналог старого table_group_manage, bot.py:1064-1098, но без
    сокрытия самого факта существования группы от не-админов — им тоже
    нужно видеть список участников и свою кнопку "Покинуть стол").
    """
    view = table_group_service.get_group_view(g.club_id, g.table_no, g.guest_id)
    if view.outcome == "no_group":
        return api_ok({"group": None, "members": [], "pending_requests": [], "is_admin": False})

    # ДОБАВЛЕНО (2026-10, запрос пользователя): имя и фото гостя (если он их
    # задал) — в списке сидящих за столом и в заявках на присоединение.
    ids = [m.guest_id for m in view.members] + [r.guest_id for r in view.pending_requests]
    accounts = {}
    if ids:
        accounts = {
            a.telegram_user_id: a
            for a in GuestAccount.query.filter(
                GuestAccount.club_id == g.club_id,
                GuestAccount.telegram_user_id.in_(ids),
            ).all()
        }

    def _who(guest_id):
        account = accounts.get(guest_id)
        return {
            "display_name": account.display_name if account else None,
            "photo_data_url": account.photo_data_url if account else None,
        }

    return api_ok({
        "group": view.group.to_dict(),
        "is_admin": view.group.admin_guest_id == g.guest_id,
        "members": [
            {**m.to_dict(), **_who(m.guest_id), "is_admin": m.guest_id == view.group.admin_guest_id}
            for m in view.members
        ],
        "pending_requests": [{**r.to_dict(), **_who(r.guest_id)} for r in view.pending_requests],
    })


@bp.post("/table-group/request-join")
@require_guest
@_require_table
def request_table_group_join():
    """
    Явный повторный запрос присоединения — например, после того как гостя
    кикнули, он сам вышел, или его заявку отклонили (table_group_status
    "not_joined" в /me, см. выше). В отличие от POST /api/guest/session, НЕ
    выдаёт новый guest_id/токен — гость не должен терять историю своих
    заказов ради того, чтобы попроситься обратно. Просто повторяет ту же
    атомарную логику ensure_session_group_state под уже существующей
    личностью (той же, что и раньше — быть может, снова станет админом,
    если стол за это время опустел).
    """
    state = table_group_service.ensure_session_group_state(g.club_id, g.table_no, g.guest_id)
    return api_ok({"status": state.status})


@bp.post("/table-group/join-requests/<int:request_id>/approve")
@require_guest
@_require_table
def approve_table_join_request(request_id):
    """Только текущий админ стола (bot.py:1000-1003) — авторизация внутри
    table_group_service.approve_join_request по admin_guest_id из
    TableGroup, а не по значению из тела запроса."""
    result = table_group_service.approve_join_request(
        g.club_id, g.table_no, g.guest_id, request_id, current_app.config["MAX_GROUP_SIZE"],
    )
    if result.outcome == "not_found":
        return api_error(404, "REQUEST_NOT_FOUND", "Заявка не найдена")
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Только админ стола может одобрять заявки")
    if result.outcome == "already_decided":
        return api_error(409, "ALREADY_DECIDED", "Заявка уже обработана")
    if result.outcome == "table_full":
        return api_error(409, "TABLE_FULL", "Стол уже заполнен — заявка автоматически отклонена")
    return api_ok(result.request.to_dict())


@bp.post("/table-group/join-requests/<int:request_id>/reject")
@require_guest
@_require_table
def reject_table_join_request(request_id):
    result = table_group_service.reject_join_request(g.club_id, g.table_no, g.guest_id, request_id)
    if result.outcome == "not_found":
        return api_error(404, "REQUEST_NOT_FOUND", "Заявка не найдена")
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Только админ стола может отклонять заявки")
    if result.outcome == "already_decided":
        return api_error(409, "ALREADY_DECIDED", "Заявка уже обработана")
    return api_ok(result.request.to_dict())


@bp.post("/table-group/kick/<int:target_guest_id>")
@require_guest
@_require_table
def kick_table_group_member(target_guest_id):
    """Настоящее удаление участника — НОВАЯ реализация (в старом коде
    кнопка "Выгнать" на самом деле передавала права админа, реального кика
    не было, см. аудит-отчёт по Групповому столу, утверждённое решение)."""
    result = table_group_service.kick_member(g.club_id, g.table_no, g.guest_id, target_guest_id)
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Только админ стола может убирать участников")
    if result.outcome == "cannot_target_self":
        return api_error(400, "CANNOT_KICK_SELF", "Нельзя выгнать самого себя — используйте выход")
    if result.outcome == "not_a_member":
        return api_error(404, "NOT_A_MEMBER", "Этот гость не состоит в группе")
    # ДОБАВЛЕНО (2026-10): сняли со стола — его неспетые песни убираются.
    vdj_service.close_guest_orders(g.club_id, target_guest_id)
    guest_status_service.mark_removed_from_table(g.club_id, target_guest_id)
    return api_ok({"kicked": True})


@bp.post("/table-group/transfer/<int:target_guest_id>")
@require_guest
@_require_table
def transfer_table_group_admin(target_guest_id):
    """Отдельное действие — перенос РАБОЧЕЙ старой механики set_table_admin
    (bot.py:1108-1141, там ошибочно подписанной как кик), утверждённое
    решение: держим отдельно от настоящего кика выше."""
    result = table_group_service.transfer_admin(g.club_id, g.table_no, g.guest_id, target_guest_id)
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Только текущий админ стола может передать права")
    if result.outcome == "cannot_target_self":
        return api_error(400, "VALIDATION_ERROR", "Вы уже админ стола")
    if result.outcome == "not_a_member":
        return api_error(404, "NOT_A_MEMBER", "Этот гость не состоит в группе")
    return api_ok({"transferred": True})


@bp.post("/table-group/leave")
@require_guest
@_require_table
def leave_table_group():
    """Самостоятельный выход — НОВАЯ реализация (в старом коде это были
    нерабочие мёртвые строки локализации, ни одного обработчика, см. аудит,
    утверждённое решение). При выходе админа права переходят старейшему
    оставшемуся участнику; если участников не осталось — группа удаляется
    (table_group_service._remove_member_and_reassign, 1:1 правильная
    старая логика unbind_user_table, database.py:394-435)."""
    result = table_group_service.leave_group(g.club_id, g.table_no, g.guest_id)
    if result.outcome == "not_a_member":
        return api_error(404, "NOT_A_MEMBER", "Вы не состоите в группе этого стола")
    # ДОБАВЛЕНО (2026-10, запрос пользователя): встал из-за стола — значит
    # статус "Без стола" (и для сидевшего, и для снявшего свою заявку).
    guest_status_service.set_table(g.club_id, g.guest_id, None)
    # ДОБАВЛЕНО (2026-10): ушёл — его неспетые песни убираются из очереди.
    vdj_service.close_guest_orders(g.club_id, g.guest_id)
    return api_ok({"left": True})


@bp.post("/table-group/request-close")
@require_guest
@_require_table
def request_table_group_close():
    """
    "Закрыть стол" по инициативе гостя-админа (запрос пользователя
    2026-09-27) — только заявка, реальное закрытие происходит после того,
    как KJ подтвердит её в KJ Panel (см. docstring
    table_close_service.request_close/approve_request и models.
    TableCloseRequest про то, чем это отличается от уже существующей
    guest_status_service.close_table).
    """
    result = table_close_service.request_close(g.club_id, g.table_no, g.guest_id)
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Только админ стола может запросить закрытие")
    if result.outcome == "already_pending":
        return api_ok(result.request.to_dict())
    return api_ok(result.request.to_dict(), status_code=201)


@bp.post("/chat")
@require_guest
def send_chat_message():
    """
    Гость пишет KJ (ТЗ §20, §49). ИЗМЕНЕНО (запрос пользователя 2026-10-01,
    "чат Гости-KJ работает всегда") — раньше здесь дополнительно проверялся
    Club.chat_enabled (1:1 перенос старого venues.chat_enabled), но
    пользователь явно уточнил: чат гостя с ведущим должен работать всегда,
    без переключателя. Club.chat_enabled остаётся в базе для будущего
    отдельного чата "гость-гость" (пока не реализован, см. заглушку
    "Общий чат" в Guest App) — переписки с ведущим он больше не касается.
    """
    club = db.session.get(Club, g.club_id)
    if club is None:
        return api_error(404, "CLUB_NOT_FOUND", "Клуб не найден")

    payload = request.get_json(silent=True) or {}
    message_text = payload.get("message_text")
    image_data_url = payload.get("image_data_url")
    service_id = payload.get("service_id")

    if message_text is not None and not isinstance(message_text, str):
        return api_error(400, "VALIDATION_ERROR", "message_text должен быть строкой")
    if image_data_url is not None:
        if not isinstance(image_data_url, str) or not image_data_url.startswith("data:image/"):
            return api_error(400, "VALIDATION_ERROR", "image_data_url должен быть изображением")
        if len(image_data_url) > 2_000_000:
            return api_error(400, "VALIDATION_ERROR", "Изображение слишком большое")
    if not (message_text and message_text.strip()) and not image_data_url:
        return api_error(400, "VALIDATION_ERROR", "Нужно указать текст или изображение")

    # ДОБАВЛЕНО (запрос пользователя 2026-10-01, "в заказе через скриншот
    # тоже нужен выбор категории") — та же проверка, что подразумевает
    # список /services для гостя: категория должна принадлежать клубу
    # гостя и не быть скрытой (kj_only), иначе гость мог бы прислать id
    # чужого клуба или служебную категорию, которую сам выбирать не должен.
    if service_id is not None:
        if not isinstance(service_id, int):
            return api_error(400, "VALIDATION_ERROR", "service_id должен быть числом")
        service = Service.query.filter_by(id=service_id, club_id=g.club_id, kj_only=False).first()
        if service is None:
            return api_error(400, "VALIDATION_ERROR", "Такой категории нет")

    # Скриншот с выбранной категорией (запрос пользователя 2026-11): сразу создаём заказ
    # «Скриншот, стол N» с этой категорией и её ценой. Повтор названия не проверяем,
    # иначе второй скриншот за тот же стол не прошёл бы.
    screenshot_order = None
    if image_data_url and service_id is not None:
        if g.table_no is None:
            return api_error(409, "TABLE_REQUIRED", "Чтобы заказать песню, сначала выберите стол")
        if not table_group_service.is_member(g.club_id, g.table_no, g.guest_id):
            return api_error(
                403, "TABLE_ACCESS_REQUIRED",
                "У вас нет доступа к заказам за этим столом — нужно быть одобренным участником группы",
            )
        active_count = vip_service.count_active_orders(g.club_id, g.guest_id)
        max_active = current_app.config["MAX_ACTIVE_SONGS_PER_GUEST"]
        if active_count >= max_active:
            return api_error(
                409, "ACTIVE_SONGS_LIMIT",
                f"Можно иметь не более {max_active} заказов одновременно — дождитесь, пока сыграет текущий",
            )
        detected_guest_type, _vip = _guest_type_and_vip(g.club_id, g.guest_id)
        screenshot_guest_type = detected_guest_type or "client"
        balance_check = billing_service.check_vip_balance(g.club_id, g.guest_id, screenshot_guest_type, service)
        if balance_check.blocked:
            return api_error(409, "VIP_BALANCE_NEGATIVE", "Пополните баланс, чтобы заказать ещё одну песню")
        screenshot_order = Order(
            telegram_user_id=g.guest_id,
            club_id=g.club_id,
            table_no=g.table_no,
            guest_type=screenshot_guest_type,
            song_title=f"Скриншот, стол {g.table_no}",
            artist="",
            service_id=service_id,
            source="guest",
            channel="webapp",
            **_auto_accept_fields(g.club_id, g.guest_id, screenshot_guest_type),
        )
        db.session.add(screenshot_order)
    message = ChatMessage(
        club_id=g.club_id,
        telegram_user_id=g.guest_id,
        table_no=g.table_no,
        from_guest=True,
        message_text=message_text or "",
        image_data_url=image_data_url,
        service_id=service_id,
    )
    db.session.add(message)
    db.session.commit()

    emit_chat_message(message)
    if screenshot_order is not None:
        emit_order_created(screenshot_order)

    return api_ok(message.to_dict(), status_code=201)


@bp.get("/chat")
@require_guest
def list_chat_messages():
    """Вся переписка этого гостя с KJ, в обе стороны, по времени."""
    messages = (
        ChatMessage.query
        .filter_by(club_id=g.club_id, telegram_user_id=g.guest_id)
        .order_by(ChatMessage.created_at.asc())
        .all()
    )
    return api_ok([m.to_dict() for m in messages])


# ДОБАВЛЕНО (2026-10-04, запрос пользователя "нигде нет кнопки удаления
# сообщений и очистки чата... и в приложении гостя тоже") — гость может
# удалить любое сообщение в своей переписке с KJ (и своё, и ответ KJ) —
# это целиком его собственный диалог, см. тот же выбор на стороне KJ
# (routes/kj.py::delete_chat_message/clear_chat).
@bp.delete("/chat/<int:message_id>")
@require_guest
def delete_own_chat_message(message_id):
    message = db.session.get(ChatMessage, message_id)
    if message is None:
        return api_error(404, "MESSAGE_NOT_FOUND", "Сообщение не найдено")
    if message.club_id != g.club_id or message.telegram_user_id != g.guest_id:
        return api_error(403, "FORBIDDEN", "Нет доступа к этому сообщению")
    db.session.delete(message)
    db.session.commit()
    return api_ok({"deleted": True})


@bp.delete("/chat")
@require_guest
def clear_own_chat():
    """"Очистить чат" — удаляет всю переписку этого гостя с KJ целиком."""
    ChatMessage.query.filter_by(club_id=g.club_id, telegram_user_id=g.guest_id).delete()
    db.session.commit()
    return api_ok({"cleared": True})


# ДОБАВЛЕНО (2026-10-13): доп. столы клуба ("7/1 (Vip)") — гость выбирает
# их кнопкой на экране "Выберите стол".
@bp.get("/extra-tables")
@require_guest
def list_extra_tables():
    from services import extra_table_service
    return api_ok([e.to_dict() for e in extra_table_service.list_extra(g.club_id)])


@bp.get("/song-lists")
@require_guest
def song_lists():
    """ДОБАВЛЕНО (2026-10, запрос пользователя): списки над живой очередью —
    "История за час", "Популярные", "Новинки" (services/song_lists_service.py)."""
    from services import song_lists_service
    return api_ok({
        "recent": song_lists_service.recent_hour(g.club_id),
        "popular": song_lists_service.popular(g.club_id),
        "new": song_lists_service.new_songs(g.club_id),
        "duet": song_lists_service.new_songs(g.club_id, kind="duet"),
    })


@bp.get("/queue")
@require_guest
def queue():
    """
    Живая очередь VirtualDJ клуба — единая для всех ролей (это требование
    было с самого начала задачи: очередь видна и KJ Pro, и Guest App, без
    различий по источнику заказа, ТЗ §22/§35). Раньше отдавала голые данные
    VirtualDJ; теперь дополнительно подсвечивает VIP-заказы, заказы с
    платной категорией "Крейзи" и собственную песню гостя (запрос
    пользователя, 2026-10) — см. services/vdj_service.py::
    get_guest_queue_view().
    """
    # KJ выключил показ очереди гостям (кнопка "Показывать очередь гостям" в
    # панели KJ) — отдаём visible=false, гость видит "Очередь не отображается".
    club = db.session.get(Club, g.club_id)
    if club is not None and not club.guest_queue_visible:
        return api_ok({"visible": False, "items": []})
    return api_ok(vdj_service.get_guest_queue_view(g.club_id, g.guest_id))

@bp.get("/precheck")
@require_guest
def guest_precheck():
    if g.table_no is None:
        return api_error(409, "NO_TABLE", "Сначала выберите стол")
    receipt = table_close_service.preview_receipt(g.club_id, g.table_no)
    if receipt is None:
        return api_error(404, "TABLE_EMPTY", "За этим столом сейчас песен нет")
    return api_ok(receipt)
