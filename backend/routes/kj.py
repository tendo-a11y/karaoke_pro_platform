import json
from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation

from flask import Blueprint, current_app, g, jsonify, request

from auth import issue_kj_google_token, require_kj
from errors import api_error, api_ok
from extensions import db
from models import AdminKjMessage, ChatMessage, Club, GuestAccount, KJOperator, KjSuggestion, Order, STATUS_PLAYING, TableGroupMember, VipClient, VipRequest
from services import category_service, extra_table_service, vdj_service, guest_account_service, guest_directory_service, guest_status_service, song_service, table_board_service, table_close_service, table_group_service, vip_service, vip_topup_request_service
from services.guest_directory_service import GUEST_TYPES, GuestDirectoryError
from services.category_service import CategoryServiceError
from services.google_auth_service import GoogleAuthError, verify_google_credential
from services.table_board_service import (
    QUEUE_MODE_CHOICES,
    get_orders_board,
    get_queue_mode,
    get_queue_start_table,
)
from services.vdj_service import (
    add_manual_song,
    approve_order_change_request,
    claim_vdj_queue_item,
    confirm_order,
    get_kj_queue_view,
    link_order_to_vdj_item,
    list_pending_change_requests,
    mark_played,
    push_order_to_queue,
    reject_order,
    reject_order_change_request,
    rename_order,
    update_order_category,
    update_order_table,
)
from sockets import emit_admin_message, emit_chat_message, emit_table_group_moved
from vdj import bridge_status

bp = Blueprint("kj", __name__, url_prefix="/api/kj")


@bp.post("/auth/google")
def kj_google_login():
    """
    Вход в KJ Panel через клубный Google-аккаунт (запрос пользователя
    2026-09: "доступ KJ Pro определяется Google-аккаунтом клуба" — основной
    способ входа наряду с /kjpanel через бота, см. auth.py::issue_kj_google_token
    и docstring KJOperator в models.py). Без @require_kj — это как раз тот
    эндпоинт, который выдаёт токен, а не проверяет его.

    В отличие от routes/guest.py::link_google, здесь Google-аккаунт НЕ
    привязывается сам фактом входа с любой почты — сначала администратор
    клуба должен явно вписать разрешённую почту в KJOperator.google_email
    (Admin App, см. services/kj_admin_service.assign_kj). Первый успешный
    вход с этой почтой заполняет google_sub — дальше уже он, а не email,
    служит источником истины (сверка по email при каждом входе была бы
    менее надёжной: email технически можно сменить на стороне Google).
    """
    payload = request.get_json(silent=True) or {}
    credential = payload.get("credential")
    try:
        identity = verify_google_credential(
            current_app.config["GOOGLE_AUTH_MODE"], current_app.config.get("GOOGLE_CLIENT_ID"), credential,
        )
    except GoogleAuthError as exc:
        return api_error(400, "GOOGLE_AUTH_ERROR", exc.message)

    sub = identity["sub"]
    email = identity.get("email")

    kj = KJOperator.query.filter_by(google_sub=sub).first()
    if kj is None and email:
        kj = KJOperator.query.filter_by(google_email=email.lower(), google_sub=None).first()
        if kj is not None:
            kj.google_sub = sub
            db.session.commit()

    if kj is None:
        return api_error(
            403, "GOOGLE_NOT_REGISTERED",
            "Этот Google-аккаунт не привязан ни к одному клубу — обратитесь к администратору",
        )
    if not kj.is_active:
        return api_error(403, "FORBIDDEN", "Доступ KJ заблокирован")
    if not kj.club or not kj.club.is_active:
        return api_error(403, "FORBIDDEN", "Клуб недоступен")

    token = issue_kj_google_token(
        sub, current_app.config["KJ_JWT_SECRET"], current_app.config["KJ_JWT_TTL_SECONDS"],
    )
    return api_ok({"token": token})


def _ensure_own_club(club_id: int):
    """ТЗ п.24-25: KJ одного клуба не должен иметь доступ к заказам/очереди
    другого клуба, даже если он подставит чужой club_id в URL."""
    if club_id != g.club_id:
        return api_error(403, "FORBIDDEN", "Нет доступа к этому клубу")
    return None


@bp.get("/me")
@require_kj
def me():
    """
    Не входит в минимальный список ТЗ п.23, но необходима React KJ Panel,
    чтобы узнать свой club_id и имя сразу после перехода по ссылке с
    токеном — без этого фронтенду неоткуда взять club_id для остальных
    запросов. Данные берутся из g.kj (см. require_kj), т.е. из БД, а не из
    токена.
    """
    return api_ok({
        "kj_id": g.kj.id,
        "display_name": g.kj.display_name,
        "club_id": g.kj.club_id,
        "club_name": g.kj.club.name if g.kj.club else None,
    })


@bp.get("/orders/<int:club_id>")
@require_kj
def list_orders(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied

    status = request.args.get("status", "pending")
    query = Order.query.filter_by(club_id=club_id)
    if status != "all":
        query = query.filter_by(status=status)
    orders = query.order_by(Order.created_at.asc()).all()
    return api_ok([o.to_dict() for o in orders])


@bp.get("/orders-board/<int:club_id>")
@require_kj
def orders_board(club_id):
    """
    Доп. ТЗ "KJ Pro" (запрос пользователя 2026-09-18): сетка карточек
    столов для экрана "Заказы" — по одной карточке на стол, с местами по
    числу Club.songs_per_table. См. докстринг
    services/table_board_service.py::get_orders_board про то, что именно
    попадает на карточку и почему заказы сверх лимита стола сюда не
    попадают вовсе.
    """
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    return api_ok(get_orders_board(club_id))


@bp.get("/order/<int:order_id>")
@require_kj
def get_order(order_id):
    order = db.session.get(Order, order_id)
    if order is None:
        return api_error(404, "ORDER_NOT_FOUND", "Заказ не найден")
    denied = _ensure_own_club(order.club_id)
    if denied:
        return denied
    return api_ok(order.to_dict())


_OUTCOME_HTTP = {
    "not_found": (404, "ORDER_NOT_FOUND", "Заказ не найден"),
    "forbidden": (403, "FORBIDDEN", "Нет доступа к этому заказу"),
    "conflict": (409, "ORDER_ALREADY_PROCESSED", "Заказ уже обработан"),
}


@bp.put("/order/<int:order_id>/confirm")
@require_kj
def confirm(order_id):
    # ДОБАВЛЕНО (запрос пользователя: KJ не должен принимать заказы, пока
    # не выбрано, с какого стола начинается очередь) — проверяется всегда,
    # независимо от режима показа очереди (QUEUE_MODE_SEQUENTIAL в
    # services/table_board_service.py — это только про отображение порядка
    # на карточках, а это отдельная и обязательная для любого режима проверка).
    club = db.session.get(Club, g.kj.club_id)
    if club is not None and table_board_service.get_queue_mode(club) == table_board_service.QUEUE_MODE_SEQUENTIAL and not club.queue_start_table:
        return api_error(
            400,
            "QUEUE_START_TABLE_REQUIRED",
            "Сначала укажите, с какого стола начинается очередь — поле рядом с кнопкой \"Закрыть все столы\" на экране \"Заказы по столам\"",
        )

    order, outcome = confirm_order(order_id, g.kj)

    if outcome == "queued":
        return api_ok(order.to_dict())

    if outcome in _OUTCOME_HTTP:
        status_code, error_code, message = _OUTCOME_HTTP[outcome]
        payload = {"success": False, "error": error_code, "message": message}
        if order is not None:
            payload["order"] = order.to_dict()
        response = jsonify(payload)
        response.status_code = status_code
        return response

    return api_error(500, "INTERNAL_ERROR", "Неизвестный результат обработки заказа")


@bp.put("/order/<int:order_id>/priority")
@require_kj
def set_order_priority(order_id):
    """
    Приоритет песни за столом (2026-10): KJ ставит галочку — песня встаёт
    на место 1, прежний первый уходит на место 2, прежний второй теряет
    приоритет (2026-10-16); снятие галочки снимает приоритет и отклоняет
    запрос гостя. Заказ гостя просит
    приоритет через POST /api/guest/order/<id>/priority-request, и песня
    поднимается только после этого подтверждения.
    """
    from services.table_board_service import ACTIVE_TABLE_STATUSES

    payload = request.get_json(silent=True) or {}
    flag = payload.get("priority")
    if not isinstance(flag, bool):
        return api_error(400, "VALIDATION_ERROR", "priority обязателен и должен быть true или false")

    order = db.session.get(Order, order_id)
    if order is None or order.club_id != g.kj.club_id:
        return api_error(404, "ORDER_NOT_FOUND", "Заказ не найден")
    if order.table_no is None:
        return api_error(400, "NO_TABLE", "Приоритет доступен только для заказов за столом")
    if order.status not in ACTIVE_TABLE_STATUSES:
        return api_error(409, "ORDER_NOT_ACTIVE", "Приоритет можно поставить только активной песне")

    if flag:
        # 2026-10-16 (решение пользователя): новый приоритет всегда становится
        # первым. Прежний первый уходит на второе место, прежний второй
        # теряет приоритет и встаёт в обычную очередь по времени заказа.
        if order.priority_slot != 1:
            others = (
                Order.query.filter(
                    Order.club_id == order.club_id,
                    Order.table_no == order.table_no,
                    Order.status.in_(ACTIVE_TABLE_STATUSES),
                    Order.priority_slot.isnot(None),
                    Order.id != order.id,
                ).all()
            )
            for other in others:
                if other.priority_slot == 1:
                    other.priority_slot = 2
                elif other.priority_slot == 2:
                    other.priority_slot = None
            order.priority_slot = 1
        order.priority_requested = False
    else:
        order.priority_slot = None
        order.priority_requested = False

    db.session.commit()
    return api_ok(order.to_dict())


@bp.put("/order/<int:order_id>/reject")
@require_kj
def reject(order_id):
    order, outcome = reject_order(order_id, g.kj)

    if outcome == "rejected":
        return api_ok(order.to_dict())

    if outcome in _OUTCOME_HTTP:
        status_code, error_code, message = _OUTCOME_HTTP[outcome]
        return api_error(status_code, error_code, message)

    return api_error(500, "INTERNAL_ERROR", "Неизвестный результат обработки заказа")


@bp.put("/order/<int:order_id>/mark-played")
@require_kj
def mark_played_route(order_id):
    """
    ЗАМЕНЯЕТ старую ручку /order/<id>/complete (запрос пользователя
    2026-09-30 — см. подробности в docstring mark_played() в
    services/vdj_service.py). Кнопка "Готово" теперь есть у ЛЮБОЙ карточки
    в очереди (и VIP, и обычной, см. kj-panel/src/App.jsx), а не только у
    VIP — раньше фронтенд показывал её только для VIP-заказов, потому что
    только они что-то списывали. Теперь она ничего не списывает — только
    убирает карточку с экрана. Деньги (и с VIP, и с обычных гостей)
    считаются одной суммой при закрытии стола.
    """
    order, outcome = mark_played(order_id, g.kj)

    if outcome == "played":
        return api_ok(order.to_dict())

    if outcome in _OUTCOME_HTTP:
        status_code, error_code, message = _OUTCOME_HTTP[outcome]
        return api_error(status_code, error_code, message)

    return api_error(500, "INTERNAL_ERROR", "Неизвестный результат обработки заказа")


_RENAME_LINK_OUTCOME_HTTP = {
    "not_found": (404, "ORDER_NOT_FOUND", "Заказ не найден"),
    "forbidden": (403, "FORBIDDEN", "Нет доступа к этому заказу"),
    "not_allowed": (409, "ORDER_NOT_EDITABLE", "Этот заказ уже нельзя изменить — он сыгран или снят"),
    "vdj_error": (502, "VDJ_UNAVAILABLE", "Нет связи с VirtualDJ"),
    "item_not_found": (404, "VDJ_ITEM_NOT_FOUND", "Этой песни уже нет в очереди VirtualDJ"),
    "already_linked": (409, "ALREADY_LINKED", "Эта песня VirtualDJ уже привязана к другому заказу"),
}


@bp.put("/order/<int:order_id>/rename")
@require_kj
def rename_order_route(order_id):
    """
    KJ исправляет название (и исполнителя) песни в заказе на точное, как в
    VirtualDJ (запрос пользователя 2026-10) — после этого заказ и "ничья"
    позиция VirtualDJ с тем же названием сливаются в живой очереди в одну
    строку. См. vdj_service.rename_order.
    """
    payload = request.get_json(silent=True) or {}
    song_title = payload.get("song_title")
    artist = payload.get("artist")
    if not isinstance(song_title, str) or not song_title.strip():
        return api_error(400, "VALIDATION_ERROR", "Название песни обязательно")
    if artist is not None and not isinstance(artist, str):
        return api_error(400, "VALIDATION_ERROR", "Исполнитель должен быть строкой")
    song_title = song_title.strip()[:500]
    artist = (artist or "").strip()[:500] or None

    order, outcome = rename_order(order_id, g.kj, song_title, artist)
    if outcome == "ok":
        return api_ok(order.to_dict())
    status_code, error_code, message = _RENAME_LINK_OUTCOME_HTTP.get(
        outcome, (500, "INTERNAL_ERROR", "Неизвестный результат обработки заказа"),
    )
    return api_error(status_code, error_code, message)


@bp.put("/order/<int:order_id>/link-vdj")
@require_kj
def link_order_to_vdj_route(order_id):
    """
    Кнопка "🔗 Это одна песня" в живой очереди: KJ указывает, какая позиция
    VirtualDJ — это и есть данный принятый заказ. См.
    vdj_service.link_order_to_vdj_item.
    """
    payload = request.get_json(silent=True) or {}
    vdj_item_id = payload.get("vdj_item_id")
    if not isinstance(vdj_item_id, str) or not vdj_item_id:
        return api_error(400, "VALIDATION_ERROR", "vdj_item_id обязателен")

    order, outcome = link_order_to_vdj_item(order_id, g.kj, vdj_item_id)
    if outcome == "ok":
        return api_ok(order.to_dict())
    status_code, error_code, message = _RENAME_LINK_OUTCOME_HTTP.get(
        outcome, (500, "INTERNAL_ERROR", "Неизвестный результат обработки заказа"),
    )
    return api_error(status_code, error_code, message)


@bp.put("/order/<int:order_id>/push-to-vdj")
@require_kj
def push_order_to_vdj_route(order_id):
    """
    KJ Pro, кнопка "🎵 В очередь VDJ" на уже принятом заказе (OrdersBoardSlot,
    запрос пользователя 2026-10 — жалоба "мой заказ не подсвечивается
    зелёным", см. docstring push_order_to_queue() в services/vdj_service.py
    за полным обоснованием). Ставит именно этот, настоящий заказ гостя в
    живую очередь VirtualDJ, не теряя его личность — в отличие от "➕
    Добавить песню" ниже (add_manual_order), которая всегда создаёт
    "ничей" заказ. Только так подсветка VIP/Крейзи/"моя песня" в Guest App
    может сработать.
    """
    order, outcome = push_order_to_queue(order_id, g.kj)

    if outcome == "queued":
        return api_ok(order.to_dict())

    if outcome == "vdj_error":
        return api_error(502, "VDJ_UNAVAILABLE", "Не удалось добавить песню в VirtualDJ")

    if outcome == "already_queued":
        return api_error(409, "ALREADY_IN_VDJ_QUEUE", "Эта песня уже в очереди VirtualDJ")

    if outcome in _OUTCOME_HTTP:
        status_code, error_code, message = _OUTCOME_HTTP[outcome]
        return api_error(status_code, error_code, message)

    return api_error(500, "INTERNAL_ERROR", "Неизвестный результат обработки заказа")


_QUEUE_EDIT_OUTCOME_HTTP = {
    "not_found": (404, "ORDER_NOT_FOUND", "Заказ не найден"),
    "forbidden": (403, "FORBIDDEN", "Нет доступа к этому заказу"),
    "not_queued": (409, "ORDER_NOT_QUEUED", "Менять можно только у песни, ещё стоящей в очереди"),
    "service_not_found": (404, "SERVICE_NOT_FOUND", "Категория не найдена"),
}


@bp.put("/order/<int:order_id>/table")
@require_kj
def update_order_table_route(order_id):
    """
    Доп. ТЗ "KJ Pro": смена номера стола у песни, уже стоящей в очереди —
    экран "Живая очередь VirtualDJ" (см. update_order_table() в
    services/vdj_service.py). table_no: null — снять стол ("Без стола").
    """
    payload = request.get_json(silent=True) or {}
    table_no = payload.get("table_no")

    if table_no is not None and (
        isinstance(table_no, bool) or not isinstance(table_no, int) or table_no <= 0
    ):
        return api_error(400, "VALIDATION_ERROR", "table_no должен быть положительным числом, либо null (без стола)")

    # KJ-04: то же ограничение по количеству столов клуба, что и в
    # /order/manual и /table-settings выше.
    club = db.session.get(Club, g.club_id)
    if table_no is not None and club is not None and not extra_table_service.is_valid_table(club, table_no):
        return api_error(400, "TABLE_OUT_OF_RANGE", extra_table_service.out_of_range_message(club))

    order, outcome = update_order_table(order_id, g.kj, table_no)
    if outcome == "updated":
        return api_ok(order.to_dict())
    if outcome in _QUEUE_EDIT_OUTCOME_HTTP:
        status_code, error_code, message = _QUEUE_EDIT_OUTCOME_HTTP[outcome]
        return api_error(status_code, error_code, message)
    return api_error(500, "INTERNAL_ERROR", "Неизвестный результат обработки заказа")


@bp.put("/order/<int:order_id>/category")
@require_kj
def update_order_category_route(order_id):
    """
    Доп. ТЗ "KJ Pro": назначение/смена категории у песни, уже стоящей в
    очереди (см. update_order_category() в services/vdj_service.py).
    service_id: null — снять категорию ("Без категории").
    """
    payload = request.get_json(silent=True) or {}
    service_id = payload.get("service_id")

    if service_id is not None and (isinstance(service_id, bool) or not isinstance(service_id, int)):
        return api_error(400, "VALIDATION_ERROR", "service_id должен быть числом, либо null (без категории)")

    skip_consent = payload.get("skip_consent") is True
    order, outcome = update_order_category(order_id, g.kj, service_id, skip_consent=skip_consent)
    if outcome == "updated":
        return api_ok(order.to_dict())
    if outcome in _QUEUE_EDIT_OUTCOME_HTTP:
        status_code, error_code, message = _QUEUE_EDIT_OUTCOME_HTTP[outcome]
        return api_error(status_code, error_code, message)
    return api_error(500, "INTERNAL_ERROR", "Неизвестный результат обработки заказа")


@bp.post("/order/<int:order_id>/category-cancel")
@require_kj
def cancel_order_category_change_route(order_id):
    """KJ отменяет смену категории, которую гость ещё не подтвердил."""
    order, outcome = vdj_service.cancel_category_change(order_id, g.kj)
    if outcome == "cancelled":
        return api_ok(order.to_dict())
    messages = {
        "not_found": (404, "ORDER_NOT_FOUND", "Заказ не найден"),
        "forbidden": (403, "FORBIDDEN", "Нет доступа к этому заказу"),
        "no_pending": (409, "NO_PENDING_CHANGE", "Нет ожидающей смены категории"),
    }
    status_code, error_code, message = messages.get(outcome, (500, "INTERNAL_ERROR", "Неизвестный результат"))
    return api_error(status_code, error_code, message)




# Дежурные сообщения KJ гостям (запрос 2026-10-30): фразы вроде «Не свистите в зале».
# Хранятся по клубу как JSON-список. Пока KJ ничего не сохранил, выдаём стартовый набор.
DEFAULT_STANDARD_MESSAGES = [
    'Не свистите в зале',
    'Пишите песни корректно, правильно, без ошибок',
]


def _read_standard_messages(club):
    raw = club.standard_messages if club else None
    if raw is None:
        return list(DEFAULT_STANDARD_MESSAGES)
    try:
        data = json.loads(raw)
    except ValueError:
        return list(DEFAULT_STANDARD_MESSAGES)
    if not isinstance(data, list):
        return list(DEFAULT_STANDARD_MESSAGES)
    return [str(x) for x in data]


@bp.get('/standard-messages/<int:club_id>')
@require_kj
def get_standard_messages(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    return api_ok(_read_standard_messages(db.session.get(Club, club_id)))


@bp.put('/standard-messages/<int:club_id>')
@require_kj
def put_standard_messages(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}
    items = payload.get('messages')
    if not isinstance(items, list) or any(not isinstance(x, str) for x in items):
        return api_error(400, 'VALIDATION_ERROR', 'messages должен быть списком строк')
    cleaned = []
    for item in items:
        text = item.strip()[:300]
        if text and text not in cleaned:
            cleaned.append(text)
    club = db.session.get(Club, club_id)
    if club is None:
        return api_error(404, 'NOT_FOUND', 'Клуб не найден')
    club.standard_messages = json.dumps(cleaned, ensure_ascii=False)
    db.session.commit()
    return api_ok(cleaned)


# ДОБАВЛЕНО (2026-12-02, запрос пользователя): какие блоки статистики показывать клубу.
# Хранится по клубу целиком (JSON-список ключей). Пока KJ ничего не выключил — показываем всё.
STATS_BLOCK_KEYS = ["evening", "categories", "compare", "guests", "vip"]


def _read_stats_blocks(club):
    raw = club.stats_blocks if club else None
    if raw is None:
        return list(STATS_BLOCK_KEYS)
    try:
        data = json.loads(raw)
    except ValueError:
        return list(STATS_BLOCK_KEYS)
    if not isinstance(data, list):
        return list(STATS_BLOCK_KEYS)
    return [x for x in data if x in STATS_BLOCK_KEYS]


@bp.get('/stats-settings/<int:club_id>')
@require_kj
def get_stats_settings(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    return api_ok({"blocks": _read_stats_blocks(db.session.get(Club, club_id)), "all": STATS_BLOCK_KEYS})


@bp.put('/stats-settings/<int:club_id>')
@require_kj
def put_stats_settings(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}
    items = payload.get('blocks')
    if not isinstance(items, list) or any(x not in STATS_BLOCK_KEYS for x in items):
        return api_error(400, 'VALIDATION_ERROR', 'blocks должен быть списком известных блоков')
    club = db.session.get(Club, club_id)
    if club is None:
        return api_error(404, 'NOT_FOUND', 'Клуб не найден')
    cleaned = [k for k in STATS_BLOCK_KEYS if k in items]
    club.stats_blocks = json.dumps(cleaned)
    db.session.commit()
    return api_ok({"blocks": cleaned, "all": STATS_BLOCK_KEYS})


@bp.get("/chat/<int:club_id>")
@require_kj
def list_chat(club_id):
    """
    Вся переписка клуба, по умолчанию сгруппированной по гостю фронтенд
    сделает сам (данных достаточно — telegram_user_id/table_no в каждом
    сообщении). ?telegram_user_id=... сужает до переписки с одним гостем —
    именно так KJ Panel будет открывать конкретный диалог для ответа.
    """
    denied = _ensure_own_club(club_id)
    if denied:
        return denied

    query = ChatMessage.query.filter_by(club_id=club_id)
    # Автоуведомления гостю "скоро ваша очередь" KJ не показываем (запрос
    # пользователя 2026-10) — это не переписка.
    query = query.filter(
        db.or_(
            ChatMessage.from_guest.is_(True),
            db.and_(
                ~ChatMessage.message_text.like("🎤 Приготовьтесь! До вашей песни%"),
                ~ChatMessage.message_text.like("🎤 Вы следующий! Ваша песня%"),
            ),
        )
    )
    telegram_user_id = request.args.get("telegram_user_id", type=int)
    if telegram_user_id is not None:
        query = query.filter_by(telegram_user_id=telegram_user_id)
    messages = query.order_by(ChatMessage.created_at.asc()).all()
    return api_ok([m.to_dict() for m in messages])


@bp.post("/chat/<int:club_id>")
@require_kj
def reply_chat(club_id):
    """
    Ответ KJ конкретному гостю. В старом боте отвечал тот KJ, кто первым
    нажал «Ответить» под сообщением — отдельного назначения "чей это
    диалог" не было и здесь не вводится: любой активный KJ этого клуба
    может ответить любому гостю клуба.
    """
    denied = _ensure_own_club(club_id)
    if denied:
        return denied

    payload = request.get_json(silent=True) or {}
    telegram_user_id = payload.get("telegram_user_id")
    message_text = payload.get("message_text")

    # ИЗМЕНЕНО (2026-10): номер гостя принимается и строкой из цифр — так
    # его теперь присылает KJ Panel, чтобы большие номера не округлялись в
    # браузере (см. "guest_id" в ChatMessage.to_dict).
    if isinstance(telegram_user_id, str) and telegram_user_id.strip().lstrip("-").isdigit():
        telegram_user_id = int(telegram_user_id.strip())
    if isinstance(telegram_user_id, bool) or not isinstance(telegram_user_id, int):
        return api_error(400, "VALIDATION_ERROR", "telegram_user_id обязателен и должен быть числом")
    if not message_text or not isinstance(message_text, str):
        return api_error(400, "VALIDATION_ERROR", "message_text обязателен")

    message = ChatMessage(
        club_id=club_id,
        telegram_user_id=telegram_user_id,
        from_guest=False,
        message_text=message_text,
    )
    db.session.add(message)
    db.session.commit()

    emit_chat_message(message)

    return api_ok(message.to_dict(), status_code=201)


# ДОБАВЛЕНО (2026-10-04, запрос пользователя "нигде нет кнопки удаления
# сообщений и очистки чата") — реальное удаление строки(строк)
# ChatMessage, без мягкого флага: переписка короткая и ситуативная (на
# один вечер), отдельной истории версий для неё, в отличие от заказов/
# транзакций, в проекте никогда не было. KJ может удалить любое
# сообщение в переписке своего клуба — и гостя, и своё — та же логика
# модерации, что и везде в KJ Panel (блокировка гостя, удаление его
# фото и т.п.).
@bp.delete("/chat/<int:message_id>")
@require_kj
def delete_chat_message(message_id):
    message = db.session.get(ChatMessage, message_id)
    if message is None:
        return api_error(404, "MESSAGE_NOT_FOUND", "Сообщение не найдено")
    if message.club_id != g.club_id:
        return api_error(403, "FORBIDDEN", "Нет доступа к этому сообщению")
    db.session.delete(message)
    db.session.commit()
    return api_ok({"deleted": True})


@bp.delete("/chat/<int:club_id>/<int:telegram_user_id>")
@require_kj
def clear_chat(club_id, telegram_user_id):
    """"Очистить чат" — удаляет всю переписку с одним гостем целиком, та
    же модерация, что и у отдельного сообщения выше, но на весь диалог."""
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    ChatMessage.query.filter_by(club_id=club_id, telegram_user_id=telegram_user_id).delete()
    db.session.commit()
    return api_ok({"cleared": True})


@bp.get("/table-category-blocks/<int:club_id>/<int:table_no>")
@require_kj
def get_table_category_blocks(club_id, table_no):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    from services import category_service
    return api_ok(category_service.blocked_service_ids(club_id, table_no))


@bp.put("/table-category-blocks/<int:club_id>/<int:table_no>/<int:service_id>")
@require_kj
def set_table_category_block(club_id, table_no, service_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}
    blocked = payload.get("blocked") is True
    from services import category_service
    category_service.set_table_category_block(club_id, table_no, service_id, blocked)
    return api_ok({"blocked": blocked})


@bp.delete("/chat/<int:club_id>/all")
@require_kj
def clear_all_chats(club_id):
    """Кнопка "Очистить все чаты": удаляет всю переписку всех гостей клуба."""
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    ChatMessage.query.filter_by(club_id=club_id).delete()
    db.session.commit()
    return api_ok({"cleared": True})


@bp.get("/admin-messages/<int:club_id>")
@require_kj
def list_admin_messages(club_id):
    """
    Переписка с администрацией клуба (запрос пользователя 2026-10-03:
    "в админке есть панель управления KJ... сообщения приходят KJ в его
    панель сообщений"). Отдельная от ChatMessage (гость↔KJ) переписка —
    см. models.py::AdminKjMessage.
    """
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    messages = AdminKjMessage.query.filter_by(club_id=club_id).order_by(AdminKjMessage.created_at.asc()).all()
    return api_ok([m.to_dict() for m in messages])


@bp.post("/admin-messages/<int:club_id>")
@require_kj
def reply_admin_message(club_id):
    """Ответ KJ администрации (режим переписки двусторонний, запрос
    пользователя 2026-10-03: "режим переписки 2 да")."""
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}
    message_text = payload.get("message_text")
    if not message_text or not isinstance(message_text, str) or not message_text.strip():
        return api_error(400, "VALIDATION_ERROR", "message_text обязателен")
    message = AdminKjMessage(club_id=club_id, from_admin=False, message_text=message_text.strip())
    db.session.add(message)
    db.session.commit()
    emit_admin_message(message)
    return api_ok(message.to_dict(), status_code=201)


@bp.put("/admin-messages/<int:club_id>/read")
@require_kj
def mark_admin_messages_read(club_id):
    """Отметка прочтения — сообщение от администрации должно "висеть,
    пока не откроет" (запрос пользователя 2026-10-03), поэтому снимается
    только явным действием, а не автоматически при списке."""
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    AdminKjMessage.query.filter_by(club_id=club_id, from_admin=True, is_read_by_kj=False).update(
        {"is_read_by_kj": True}
    )
    db.session.commit()
    return api_ok({"marked_read": True})


# ДОБАВЛЕНО (2026-10, запрос пользователя "совсем удаляем у обоих"):
# удаление переписки с администрацией — одно сообщение или вся целиком.
# Удаляется насовсем, у KJ и у администрации.
@bp.delete("/admin-messages/<int:club_id>/<int:message_id>")
@require_kj
def delete_admin_message(club_id, message_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    AdminKjMessage.query.filter_by(club_id=club_id, id=message_id).delete()
    db.session.commit()
    return api_ok({"deleted": True})


@bp.delete("/admin-messages/<int:club_id>")
@require_kj
def clear_admin_messages(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    AdminKjMessage.query.filter_by(club_id=club_id).delete()
    db.session.commit()
    return api_ok({"cleared": True})


# ДОБАВЛЕНО (2026-10-09, запрос пользователя): предложение KJ по улучшению
# приложения для администрации. Ответа нет — KJ сразу получает автоответ
# в "Сообщениях от администрации".
SUGGESTION_AUTO_REPLY = "Спасибо! Ваше предложение принято и будет учтено при ближайшем обновлении."


@bp.post("/suggestions/<int:club_id>")
@require_kj
def send_suggestion(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}
    message_text = payload.get("message_text")
    if not message_text or not isinstance(message_text, str) or not message_text.strip():
        return api_error(400, "VALIDATION_ERROR", "Напишите предложение")
    kj = getattr(g, "kj", None)
    suggestion = KjSuggestion(
        club_id=club_id,
        kj_name=(kj.display_name if kj is not None else None),
        message_text=message_text.strip(),
    )
    reply = AdminKjMessage(club_id=club_id, from_admin=True, message_text=SUGGESTION_AUTO_REPLY)
    db.session.add(suggestion)
    db.session.add(reply)
    db.session.commit()
    emit_admin_message(reply)
    return api_ok({"suggestion": suggestion.to_dict(), "reply": reply.to_dict()}, status_code=201)


@bp.get("/vip-requests/<int:club_id>")
@require_kj
def list_vip_requests(club_id):
    """Старое: KJ видел заявки на VIP как личное сообщение в Telegram с
    кнопками — здесь тот же смысл списком (KJ Pro ещё не имеет экрана для
    этого, эндпоинт готовится заранее, как и /queue раньше)."""
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    status = request.args.get("status", "pending")
    query = VipRequest.query.filter_by(club_id=club_id)
    if status != "all":
        query = query.filter_by(status=status)
    requests_ = query.order_by(VipRequest.created_at.asc()).all()
    return api_ok([r.to_dict() for r in requests_])


@bp.put("/vip-requests/<int:request_id>/approve")
@require_kj
def approve_vip_request(request_id):
    """
    Старое: handlers/kj.py::vip_request_approve (аудит п.8А). ТЗ п.45:
    VIP выдаётся на уже существующий постоянный профиль гостя (см.
    docstring services/vip_service.py::approve_vip_request) — прежний
    ответ с одноразовым access_code удалён вместе со всем этим механизмом.
    """
    result = vip_service.approve_vip_request(request_id, g.kj)
    if result.outcome == "not_found":
        return api_error(404, "VIP_REQUEST_NOT_FOUND", "Заявка не найдена")
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Нет доступа к этой заявке")
    if result.outcome == "already_decided":
        return api_error(409, "ALREADY_DECIDED", "Заявка уже обработана")
    if result.outcome == "guest_account_missing":
        return api_error(
            409, "GUEST_ACCOUNT_MISSING",
            "У заявителя больше нет постоянного профиля — заявку нужно отклонить",
        )
    return api_ok({
        "request": result.request.to_dict(),
        "vip_client": result.vip_client.to_dict(),
    })


@bp.put("/vip-requests/<int:request_id>/reject")
@require_kj
def reject_vip_request(request_id):
    result = vip_service.reject_vip_request(request_id, g.kj)
    if result.outcome == "not_found":
        return api_error(404, "VIP_REQUEST_NOT_FOUND", "Заявка не найдена")
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Нет доступа к этой заявке")
    if result.outcome == "already_decided":
        return api_error(409, "ALREADY_DECIDED", "Заявка уже обработана")
    return api_ok(result.request.to_dict())


@bp.get("/vip-topup-requests/<int:club_id>")
@require_kj
def list_vip_topup_requests(club_id):
    """
    Запросы VIP-гостей "хочу пополнить баланс" (см. докстринг
    services/vip_topup_request_service.py) — тот же вид списка, что и
    /vip-requests выше. Решённые заявки KJ Panel не показывает, поэтому
    без параметра ?status, в отличие от /vip-requests.
    """
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    requests_ = vip_topup_request_service.list_pending(club_id)
    return api_ok([r.to_dict() for r in requests_])


@bp.put("/vip-topup-requests/<int:request_id>/resolve")
@require_kj
def resolve_vip_topup_request(request_id):
    """
    KJ отмечает заявку на пополнение обработанной — деньги он уже зачислил
    вручную через POST /vip-clients/<id>/topup (как и раньше), эта кнопка
    только убирает уведомление из списка во всех открытых панелях клуба.
    """
    result = vip_topup_request_service.resolve_request(g.club_id, request_id, g.kj)
    if result.outcome == "not_found":
        return api_error(404, "VIP_TOPUP_REQUEST_NOT_FOUND", "Заявка не найдена")
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Нет доступа к этой заявке")
    if result.outcome == "already_decided":
        return api_error(409, "ALREADY_DECIDED", "Заявка уже обработана")
    return api_ok(result.request.to_dict())


@bp.get("/order-change-requests/<int:club_id>")
@require_kj
def list_order_change_requests(club_id):
    """
    ДОБАВЛЕНО 2026-09-20 — решение пользователя "Нужно одобрение KJ (запрос
    → Одобрить/Отклонить)": неразобранные заявки гостей на отмену/замену
    уже принятых заказов (см. services/vdj_service.py::request_order_cancel/
    request_order_replace). Аналог list_vip_requests выше, но всегда только
    pending — уже решённые заявки (approved/rejected) отдельного экрана
    "истории заявок" в этом шаге не получают (то же решение, что и у
    отклонённых/сыгранных заказов в routes/guest.py::list_my_orders — не
    захламлять текущий список).

    order_song_title/order_artist/table_no — не хранятся в самой заявке
    (см. models.OrderChangeRequest), а подтягиваются здесь же из
    связанного Order одним заходом, чтобы KJ Panel могла показать заявку
    сразу с понятным текстом ("стол 5: Билет на самолёт"), без отдельного
    запроса самого заказа по order_id.
    """
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    requests_ = list_pending_change_requests(club_id)

    order_ids = [r.order_id for r in requests_]
    orders_by_id = {}
    if order_ids:
        orders_by_id = {
            o.id: o for o in Order.query.filter(Order.id.in_(order_ids)).all()
        }

    result = []
    for r in requests_:
        data = r.to_dict()
        order = orders_by_id.get(r.order_id)
        data["table_no"] = order.table_no if order else None
        data["order_song_title"] = order.song_title if order else None
        data["order_artist"] = order.artist if order else None
        result.append(data)
    return api_ok(result)


@bp.put("/order-change-requests/<int:request_id>/approve")
@require_kj
def approve_order_change_request_route(request_id):
    """
    KJ одобряет заявку — см. vdj_service.approve_order_change_request про
    то, что именно происходит с самим заказом (отмена/замена) и почему
    заявка может автоматически стать "устаревшей" (outcome "stale"), если
    заказ успел измениться, пока заявка ждала решения.
    """
    change_request, order, outcome = approve_order_change_request(request_id, g.kj)
    if outcome == "not_found":
        return api_error(404, "REQUEST_NOT_FOUND", "Заявка не найдена")
    if outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Нет доступа к этой заявке")
    if outcome == "already_decided":
        return api_error(409, "ALREADY_DECIDED", "Заявка уже обработана")
    if outcome == "stale":
        return api_error(
            409, "ORDER_CHANGED",
            "Заказ уже изменился, пока заявка ждала решения — заявка автоматически отклонена",
        )
    return api_ok({
        "request": change_request.to_dict(),
        "order": order.to_dict() if order else None,
    })


@bp.put("/order-change-requests/<int:request_id>/reject")
@require_kj
def reject_order_change_request_route(request_id):
    """KJ отклоняет заявку — сам заказ остаётся без изменений."""
    change_request, outcome = reject_order_change_request(request_id, g.kj)
    if outcome == "not_found":
        return api_error(404, "REQUEST_NOT_FOUND", "Заявка не найдена")
    if outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Нет доступа к этой заявке")
    if outcome == "already_decided":
        return api_error(409, "ALREADY_DECIDED", "Заявка уже обработана")
    return api_ok(change_request.to_dict())


@bp.get("/vip-clients/<int:club_id>")
@require_kj
def list_vip_clients(club_id):
    """
    Block D KJ Pro — список VIP-клиентов клуба, нужен фронтенду, чтобы
    вообще было над кем вызывать /cashback|/topup|/debit|/balance ниже
    (см. services/vip_service.py::list_vip_clients docstring про то,
    почему это простой список, а не поиск, как в старом боте).

    ТЗ п.45: ручное создание VIP "из ничего" (POST /vip-clients) удалено —
    VIP всегда возникает через заявку гостя (см. approve_vip_request
    выше), KJ его никогда не создаёт напрямую.
    """
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    clients = vip_service.list_vip_clients(club_id)
    # ДОБАВЛЕНО (2026-09-23, запрос пользователя "нужно иметь возможность
    # блокировать VIP"): is_blocked нужен фронтенду вкладки VIP, чтобы
    # показать актуальное состояние кнопки "Заблокировать"/"Разблокировать"
    # — сами эндпоинты блокировки уже существуют и не менялись
    # (POST /guests/<id>/block|unblock ниже, до этого использовались только
    # из карточки гостя во вкладке "Гости").
    result = []
    for c in clients:
        row = c.to_dict()
        status = guest_status_service.get_status(club_id, c.telegram_user_id)
        row["is_blocked"] = bool(status.is_blocked) if status else False
        # ДОБАВЛЕНО (запрос пользователя 2026-10-01, "не видно имя гостя во
        # вкладке VIP"): у VipClient своего имени нет — оно живёт в
        # постоянном профиле гостя (GuestAccount, см. его докстринг), сюда
        # просто подмешиваем display_name и фото оттуда по тому же
        # (club_id, telegram_user_id), по которому уже ищем guest_status
        # выше.
        account = GuestAccount.query.filter_by(club_id=club_id, telegram_user_id=c.telegram_user_id).first()
        row["display_name"] = account.display_name if account else None
        row["photo_data_url"] = account.photo_data_url if account else None
        result.append(row)
    return api_ok(result)


@bp.put("/vip-clients/<int:vip_client_id>/cashback")
@require_kj
def update_vip_cashback(vip_client_id):
    """
    Старое: handlers/kj.py::vip_add_cashback / client_commission_manage
    (аудит п.8Б/11) — единственное реальное место, где cashback_percent
    когда-либо менялся (venues.vip_cashback был декоративным, аудит п.11,
    сюда намеренно не переносится как единственный "настоящий" рычаг).
    """
    vip_client = db.session.get(VipClient, vip_client_id)
    if vip_client is None:
        return api_error(404, "VIP_CLIENT_NOT_FOUND", "VIP-клиент не найден")
    if vip_client.club_id != g.club_id:
        return api_error(403, "FORBIDDEN", "Нет доступа к этому VIP-клиенту")

    payload = request.get_json(silent=True) or {}
    cashback_percent = payload.get("cashback_percent")
    if not isinstance(cashback_percent, (int, float)) or not (0 <= cashback_percent <= 100):
        return api_error(400, "VALIDATION_ERROR", "cashback_percent должен быть числом от 0 до 100")

    vip_client.cashback_percent = cashback_percent
    db.session.commit()
    return api_ok(vip_client.to_dict())


def _parse_amount(payload: dict, field: str):
    """
    Общая валидация денежной суммы для ручных корректировок баланса ниже.
    Decimal(str(x)), а не Decimal(x) — чтобы не тащить двоичную погрешность
    float внутрь Numeric(10,2)-колонки (тот же приём, что и в
    services/billing_service.py). Возвращает (Decimal, None) или (None, str
    с текстом ошибки).
    """
    raw = payload.get(field)
    if not isinstance(raw, (int, float)) or isinstance(raw, bool):
        return None, f"{field} должен быть числом"
    try:
        value = Decimal(str(raw)).quantize(Decimal("0.01"))
    except InvalidOperation:
        return None, f"{field} должен быть корректным числом"
    return value, None


@bp.post("/vip-clients/<int:vip_client_id>/topup")
@require_kj
def topup_vip_balance(vip_client_id):
    """
    ➕ Начислить (старое: handlers/kj.py::balance_add, аудит по
    VIP-пополнению). Гость просит пополнение УСТНО, в баре — это не
    цифровая заявка гость→KJ, а прямое действие KJ над уже существующим
    VIP-счётом, поэтому здесь нет request/approve, только сама операция.
    """
    payload = request.get_json(silent=True) or {}
    amount, error = _parse_amount(payload, "amount")
    if error:
        return api_error(400, "VALIDATION_ERROR", error)
    if amount <= 0:
        return api_error(400, "VALIDATION_ERROR", "amount должен быть положительным")

    result = vip_service.topup_balance(g.club_id, vip_client_id, amount)
    if result.outcome == "not_found":
        return api_error(404, "VIP_CLIENT_NOT_FOUND", "VIP-клиент не найден")
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Нет доступа к этому VIP-клиенту")
    return api_ok(result.vip_client.to_dict())


@bp.post("/vip-clients/<int:vip_client_id>/debit")
@require_kj
def debit_vip_balance(vip_client_id):
    """➖ Списать (старое: handlers/kj.py::balance_sub). Сознательно без
    защиты от ухода в минус — см. docstring vip_service.debit_balance."""
    payload = request.get_json(silent=True) or {}
    amount, error = _parse_amount(payload, "amount")
    if error:
        return api_error(400, "VALIDATION_ERROR", error)
    if amount <= 0:
        return api_error(400, "VALIDATION_ERROR", "amount должен быть положительным")

    result = vip_service.debit_balance(g.club_id, vip_client_id, amount)
    if result.outcome == "not_found":
        return api_error(404, "VIP_CLIENT_NOT_FOUND", "VIP-клиент не найден")
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Нет доступа к этому VIP-клиенту")
    return api_ok(result.vip_client.to_dict())


@bp.put("/vip-clients/<int:vip_client_id>/balance")
@require_kj
def set_vip_balance(vip_client_id):
    """🔄 Установить (старое: handlers/kj.py::balance_set) — прямое
    назначение абсолютного значения баланса, а не относительное
    изменение."""
    payload = request.get_json(silent=True) or {}
    balance, error = _parse_amount(payload, "balance")
    if error:
        return api_error(400, "VALIDATION_ERROR", error)
    if balance < 0:
        return api_error(400, "VALIDATION_ERROR", "balance не может быть отрицательным")

    result = vip_service.set_balance(g.club_id, vip_client_id, balance)
    if result.outcome == "not_found":
        return api_error(404, "VIP_CLIENT_NOT_FOUND", "VIP-клиент не найден")
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Нет доступа к этому VIP-клиенту")
    return api_ok(result.vip_client.to_dict())


@bp.delete("/vip-clients/<int:vip_client_id>")
@require_kj
def remove_vip_client(vip_client_id):
    """
    "🗑 Удалить" во вкладке VIP (запрос пользователя 2026-09-23) — переводит
    VIP-гостя обратно в простые, см. docstring
    vip_service.remove_vip_client про то, почему это именно удаление
    строки VipClient, а не отдельный флаг, и почему баланс должен быть
    предварительно обнулён.
    """
    result = vip_service.remove_vip_client(g.club_id, vip_client_id)
    if result.outcome == "not_found":
        return api_error(404, "VIP_CLIENT_NOT_FOUND", "VIP-клиент не найден")
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Нет доступа к этому VIP-клиенту")
    if result.outcome == "balance_not_zero":
        return api_error(
            409, "VIP_BALANCE_NOT_ZERO",
            "Сначала обнулите баланс (кнопка «Установить» = 0), потом можно перевести в простые",
        )
    return api_ok({"removed": True})


@bp.post("/songs/import")
@require_kj
def import_songs():
    """
    Старое: handlers/kj.py::handle_csv_upload (аудит п.1) — загрузка CSV с
    каталогом песен клуба, доступная KJ/Admin. Здесь доступна только KJ
    (Admin App ещё не начат — см. явное указание не переходить к нему).
    Формат/парсинг/дедупликация — 1:1 см. services/song_service.py.
    """
    file = request.files.get("file")
    if file is None or not file.filename:
        return api_error(400, "VALIDATION_ERROR", "Файл не передан")
    if not file.filename.lower().endswith(".csv"):
        return api_error(400, "VALIDATION_ERROR", "Ожидается файл .csv")

    file_content = file.read()
    songs, status_msg = song_service.parse_csv_songs(file_content)

    if not songs:
        return api_error(400, "CSV_EMPTY_OR_INVALID", status_msg)

    added = song_service.bulk_add_songs(g.club_id, songs)
    skipped = len(songs) - added
    return api_ok({"added": added, "skipped": skipped, "message": status_msg}, status_code=201)


@bp.get("/queue/<int:club_id>")
@require_kj
def queue(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied

    return api_ok(get_kj_queue_view(club_id))


_CLAIM_OUTCOME_HTTP = {
    "already_claimed": (409, "ALREADY_CLAIMED", "Этой позиции уже назначен заказ"),
    "service_not_found": (404, "SERVICE_NOT_FOUND", "Категория не найдена"),
}


@bp.post("/queue/claim")
@require_kj
def claim_queue_item():
    """
    Доп. ТЗ "KJ Pro" (запрос пользователя 2026-09-14): назначить стол и/или
    категорию позиции живой очереди, у которой ещё нет заказа (KJ добавил
    песню прямо в VirtualDJ, минуя Guest App — GET /api/kj/queue/<club_id>
    отдаёт такую позицию с order_id=null). vdj_item_id/song_title/artist
    берутся из того же ответа очереди — фронтенд отправляет их обратно как
    есть. См. claim_vdj_queue_item() в services/vdj_service.py.
    """
    payload = request.get_json(silent=True) or {}
    vdj_item_id = payload.get("vdj_item_id")
    song_title = payload.get("song_title")
    artist = payload.get("artist")
    table_no = payload.get("table_no")
    service_id = payload.get("service_id")

    if not vdj_item_id or not isinstance(vdj_item_id, str):
        return api_error(400, "VALIDATION_ERROR", "vdj_item_id обязателен")
    if not song_title or not isinstance(song_title, str):
        return api_error(400, "VALIDATION_ERROR", "song_title обязателен")
    if table_no is not None and (
        isinstance(table_no, bool) or not isinstance(table_no, int) or table_no <= 0
    ):
        return api_error(400, "VALIDATION_ERROR", "table_no должен быть положительным числом, либо null")
    if service_id is not None and (isinstance(service_id, bool) or not isinstance(service_id, int)):
        return api_error(400, "VALIDATION_ERROR", "service_id должен быть числом, либо null")

    # KJ-04: то же ограничение по количеству столов клуба, что и у остальных
    # мест, где KJ сам вводит номер стола (см. /order/manual ниже).
    club = db.session.get(Club, g.club_id)
    if table_no is not None and club is not None and not extra_table_service.is_valid_table(club, table_no):
        return api_error(400, "TABLE_OUT_OF_RANGE", extra_table_service.out_of_range_message(club))

    order, outcome = claim_vdj_queue_item(g.kj, vdj_item_id, song_title, artist, table_no, service_id)
    if outcome == "claimed":
        return api_ok(order.to_dict(), status_code=201)
    if outcome in _CLAIM_OUTCOME_HTTP:
        status_code, error_code, message = _CLAIM_OUTCOME_HTTP[outcome]
        return api_error(status_code, error_code, message)
    return api_error(500, "INTERNAL_ERROR", "Неизвестный результат")


@bp.post("/order/manual")
@require_kj
def add_manual_order():
    """
    KJ Pro, экран "Добавить песню" (см. add_manual_song() в vdj_service.py
    за полным обоснованием решений) — KJ сам находит песню в VirtualDJ и
    указывает стол, заказ сразу уходит в очередь, без "Заказы"/подтверждения.
    club_id берётся из токена KJ (g.club_id, см. require_kj), а не из тела
    запроса — так же, как /songs/import выше, а не как /queue/<club_id>,
    потому что у ещё не существующего заказа нет чужого club_id, который
    нужно было бы сверять.
    """
    payload = request.get_json(silent=True) or {}
    song_title = payload.get("song_title")
    artist = payload.get("artist")
    table_no = payload.get("table_no")

    if not song_title or not isinstance(song_title, str):
        return api_error(400, "VALIDATION_ERROR", "song_title обязателен")
    if artist is not None and not isinstance(artist, str):
        return api_error(400, "VALIDATION_ERROR", "artist должен быть строкой")
    if not isinstance(table_no, int) or isinstance(table_no, bool) or table_no <= 0:
        return api_error(400, "VALIDATION_ERROR", "table_no обязателен и должен быть положительным числом")

    # KJ-04: то же ограничение по количеству столов клуба, что и у гостя в
    # routes/guest.py::link_google — иначе KJ мог бы вручную создать заказ на
    # несуществующий стол, пока для гостя этот же номер уже недоступен.
    club = db.session.get(Club, g.club_id)
    if club is not None and not extra_table_service.is_valid_table(club, table_no):
        return api_error(400, "TABLE_OUT_OF_RANGE", extra_table_service.out_of_range_message(club))

    order, outcome = add_manual_song(g.kj, song_title, artist, table_no)

    if outcome == "queued":
        return api_ok(order.to_dict(), status_code=201)

    return api_error(502, "VDJ_UNAVAILABLE", "Не удалось добавить песню в VirtualDJ")


# --- Категории песни (доп. ТЗ "KJ Pro", KJ-01/KJ-03/KJ-07) ---
# Категория = уже существовавшая модель Service ("услуга/тариф", см. её
# докстринг в models.py и docstring services/category_service.py) — по
# решению пользователя это одно и то же понятие, просто KJ теперь может
# им управлять сам, а не только через прямую правку базы данных.

@bp.get("/categories/<int:club_id>")
@require_kj
def list_categories(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    category_service.reset_extra_categories_for_day(club_id)
    categories = category_service.list_categories(club_id)
    return api_ok([c.to_dict() for c in categories])


@bp.post("/categories/<int:club_id>")
@require_kj
def create_category(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}
    try:
        category = category_service.create_category(
            club_id,
            payload.get("name"),
            payload.get("description"),
            payload.get("price", 0),
            payload.get("is_free", False),
            payload.get("section", "main"),
        )
    except CategoryServiceError as exc:
        return api_error(400, exc.code, exc.message)
    return api_ok(category.to_dict(), status_code=201)


@bp.put("/categories/<int:club_id>/<int:category_id>")
@require_kj
def update_category(club_id, category_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}
    fields = {k: payload[k] for k in ("name", "description", "price", "is_free", "temp_hidden", "color", "section", "link_default", "is_enabled") if k in payload}
    try:
        category = category_service.update_category(club_id, category_id, **fields)
    except CategoryServiceError as exc:
        status = 404 if exc.code == "NOT_FOUND" else 400
        return api_error(status, exc.code, exc.message)
    return api_ok(category.to_dict())


@bp.delete("/categories/<int:club_id>/<int:category_id>")
@require_kj
def delete_category(club_id, category_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    try:
        category_service.delete_category(club_id, category_id)
    except CategoryServiceError as exc:
        status = 404 if exc.code == "NOT_FOUND" else 409
        return api_error(status, exc.code, exc.message)
    return api_ok({"deleted": True})


# --- Настройки столов (доп. ТЗ "KJ Pro", KJ-04) ---
# В старом боте это была настройка самого KJ, не админа (handlers/kj.py:
# tables_count_edit/tables_settings_save, FSM TableSettingsForm ->
# database.py::update_venue_settings(venue_id, table_count=...), с проверкой
# int(text) >= 1). У клубов разное число столов — это Club.table_count,
# поле уже существует в модели (models.py) и уже используется для Admin App
# (services/club_service.py::create_club/update_club, там же
# _validate_table_count) и для генерации QR — здесь просто даём это же поле
# в руки KJ напрямую, отдельным эндпоинтом, а не через Admin App (KJ не
# имеет доступа к admin-эндпоинтам). None означает "не ограничено" — старое
# поведение по умолчанию, пока KJ явно не задал число.
#
# 2026-09-17, запрос пользователя: рядом со столами добавлено второе число —
# songs_per_table (сколько песен от одного стола может быть в очереди
# одновременно; см. models.py::Club.songs_per_table — это пока только
# хранение, переключение самого лимита заказа с общего
# MAX_ACTIVE_SONGS_PER_GUEST на это поле сюда не входит).
_TABLE_SETTINGS_FIELDS = {
    "table_count": "table_count должен быть положительным целым числом, либо null (без ограничения)",
    "songs_per_table": "songs_per_table должен быть положительным целым числом, либо null (не задано)",
    "crazy_after_queue": "crazy_after_queue должен быть положительным целым числом, либо null (выключено)",
}

# ДОБАВЛЕНО (2026-09-24, "варианты очереди" — быстрый тумблер на вкладке
# "Столы"): queue_mode отдельно от числовых полей выше — это строка из
# фиксированного набора QUEUE_MODE_CHOICES, а не число/null, поэтому у неё
# своя валидация и она не может быть null (см. models.py::Club.queue_mode,
# server_default="manual").
_QUEUE_MODE_ERROR = f"queue_mode должен быть одним из: {', '.join(QUEUE_MODE_CHOICES)}"

# ДОБАВЛЕНО (2026-09-25, запрос пользователя после бага с обгоном стола 3
# стола 16 в круговом обходе): "Начало очереди" — номер стола, с которого
# KJ вручную запускает круг QUEUE_MODE_SEQUENTIAL (см. models.py::
# Club.queue_start_table и докстринг services/table_board_service.py::
# QUEUE_MODE_SEQUENTIAL). Число, как table_count/songs_per_table, но
# дополнительно не может быть больше текущего table_count клуба — стола с
# таким номером просто не существует.
_QUEUE_START_TABLE_ERROR = (
    "queue_start_table должен быть положительным целым числом не больше "
    "table_count, либо null (не задано)"
)


# ДОБАВЛЕНО (2026-10-13, запрос пользователя): доп. столы между обычными
# ("7/1 (Vip)" между 7 и 8) — см. services/extra_table_service.py.
@bp.get("/extra-tables/<int:club_id>")
@require_kj
def list_extra_tables(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    return api_ok([e.to_dict() for e in extra_table_service.list_extra(club_id)])


@bp.post("/extra-tables/<int:club_id>")
@require_kj
def create_extra_table(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    club = db.session.get(Club, club_id)
    payload = request.get_json(silent=True) or {}
    try:
        extra = extra_table_service.create(club, payload.get("after_table"), payload.get("name"))
    except extra_table_service.ExtraTableError as exc:
        return api_error(exc.status, exc.code, exc.message)
    return api_ok(extra.to_dict(), status_code=201)


@bp.delete("/extra-tables/<int:club_id>/<int:table_no>")
@require_kj
def delete_extra_table(club_id, table_no):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    club = db.session.get(Club, club_id)
    try:
        extra_table_service.delete(club, table_no)
    except extra_table_service.ExtraTableError as exc:
        return api_error(exc.status, exc.code, exc.message)
    return api_ok({"deleted": True})


@bp.get("/table-settings/<int:club_id>")
@require_kj
def get_table_settings(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    club = db.session.get(Club, club_id)
    if club is None:
        return api_error(404, "CLUB_NOT_FOUND", "Клуб не найден")
    return api_ok({
        "table_count": club.table_count,
        "songs_per_table": club.songs_per_table,
        "crazy_after_queue": club.crazy_after_queue,
        "queue_mode": get_queue_mode(club),
        "queue_start_table": (club.queue_start_table or None),
        "guest_queue_visible": bool(club.guest_queue_visible),         "group_approval_required": bool(club.group_approval_required),
        "chat_auto_enabled": bool(club.chat_auto_enabled),
        "chat_auto_tables": int(club.chat_auto_tables or 5),
    })


@bp.put("/table-settings/<int:club_id>")
@require_kj
def update_table_settings(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}

    club = db.session.get(Club, club_id)
    if club is None:
        return api_error(404, "CLUB_NOT_FOUND", "Клуб не найден")

    # Патч-семантика (а не "всегда переустановить оба поля"): значение
    # меняется только для ключей, реально присутствующих в теле запроса.
    # Это специально сделано так из-за порядка выкладки — фронтенд и бэкенд
    # этого эндпоинта обновляются раздельными коммитами (см. историю
    # деплоя), и старый фронтенд, знающий только про table_count, не должен
    # тихо обнулять songs_per_table каждым своим сохранением, пока не
    # обновлён сам. queue_mode/queue_start_table — тот же принцип: тумблер и
    # поле "Начало очереди" на вкладке "Столы" шлют только свои ключи, не
    # трогая остальные настройки.
    updates = {}
    for field, error_message in _TABLE_SETTINGS_FIELDS.items():
        if field not in payload:
            continue
        value = payload.get(field)
        if value is not None and (isinstance(value, bool) or not isinstance(value, int) or value < 1):
            return api_error(400, "VALIDATION_ERROR", error_message)
        updates[field] = value

    if "queue_mode" in payload:
        value = payload.get("queue_mode")
        if value not in QUEUE_MODE_CHOICES:
            return api_error(400, "VALIDATION_ERROR", _QUEUE_MODE_ERROR)
        updates["queue_mode"] = value

    if "guest_queue_visible" in payload:
        value = payload.get("guest_queue_visible")
        if not isinstance(value, bool):
            return api_error(400, "VALIDATION_ERROR", "guest_queue_visible должен быть true или false")
        updates["guest_queue_visible"] = value

    if "group_approval_required" in payload:
        value = payload.get("group_approval_required")
        if not isinstance(value, bool):
            return api_error(400, "VALIDATION_ERROR", "group_approval_required должен быть true или false")
        updates["group_approval_required"] = value

    if "chat_auto_enabled" in payload:
        value = payload.get("chat_auto_enabled")
        if not isinstance(value, bool):
            return api_error(400, "VALIDATION_ERROR", "chat_auto_enabled должен быть true или false")
        updates["chat_auto_enabled"] = value

    if "chat_auto_tables" in payload:
        value = payload.get("chat_auto_tables")
        if isinstance(value, bool) or not isinstance(value, int) or value < 1 or value > 50:
            return api_error(400, "VALIDATION_ERROR", "chat_auto_tables должен быть целым числом от 1 до 50")
        updates["chat_auto_tables"] = value

    if "queue_start_table" in payload:
        value = payload.get("queue_start_table")
        if value is not None:
            if isinstance(value, bool) or not isinstance(value, int) or value < 1:
                return api_error(400, "VALIDATION_ERROR", _QUEUE_START_TABLE_ERROR)
            effective_table_count = updates.get("table_count", club.table_count)
            if effective_table_count is not None and value > effective_table_count:
                return api_error(400, "VALIDATION_ERROR", _QUEUE_START_TABLE_ERROR)
        updates["queue_start_table"] = value
        # 2026-10-13: KJ заново задал "Начало очереди" — круг начинается с
        # этого стола, уже спетые песни на положение круга больше не влияют.
        updates["queue_round_since"] = datetime.now(timezone.utc)

    for field, value in updates.items():
        setattr(club, field, value)
    db.session.commit()
    return api_ok({
        "table_count": club.table_count,
        "songs_per_table": club.songs_per_table,
        "crazy_after_queue": club.crazy_after_queue,
        "queue_mode": get_queue_mode(club),
        "queue_start_table": get_queue_start_table(club),
        "guest_queue_visible": bool(club.guest_queue_visible),         "group_approval_required": bool(club.group_approval_required),
    })


# Плашка на экране входа гостя (запрос 2026-10-27): текст меняет KJ.
@bp.get("/entry-notice")
@require_kj
def get_entry_notice():
    club = db.session.get(Club, g.club_id)
    return api_ok({"text": club.entry_notice if club else None})


@bp.put("/entry-notice")
@require_kj
def set_entry_notice():
    club = db.session.get(Club, g.club_id)
    if club is None:
        return api_error(404, "NOT_FOUND", "Клуб не найден")
    payload = request.get_json(silent=True) or {}
    text = payload.get("text")
    text = text.strip()[:1000] if isinstance(text, str) else ""
    club.entry_notice = text or None
    db.session.commit()
    return api_ok({"text": club.entry_notice})


# ДОБАВЛЕНО (2026-10, запрос пользователя): переключатель "Общий чат"
# (ссылка на группу в Telegram у гостя) — Вкл/Откл из KJ Panel.
@bp.get("/general-chat")
@require_kj
def get_general_chat():
    club = db.session.get(Club, g.club_id)
    return api_ok({"enabled": bool(club.chat_enabled) if club else False})


@bp.put("/general-chat")
@require_kj
def set_general_chat():
    club = db.session.get(Club, g.club_id)
    if club is None:
        return api_error(404, "NOT_FOUND", "Клуб не найден")
    payload = request.get_json(silent=True) or {}
    club.chat_enabled = bool(payload.get("enabled"))
    db.session.commit()
    return api_ok({"enabled": bool(club.chat_enabled)})


# ДОБАВЛЕНО (2026-10, запрос пользователя): "Новинки" — галочка у песни в
# живой очереди, см. services/song_lists_service.py.
@bp.get("/new-songs")
@require_kj
def list_new_songs():
    from services import song_lists_service
    return api_ok(song_lists_service.new_songs(g.club_id) + song_lists_service.new_songs(g.club_id, kind="duet"))


@bp.put("/new-songs")
@require_kj
def set_new_song():
    from services import song_lists_service
    payload = request.get_json(silent=True) or {}
    song_title = payload.get("song_title")
    artist = payload.get("artist")
    if not isinstance(song_title, str) or not song_title.strip():
        return api_error(400, "VALIDATION_ERROR", "song_title обязателен")
    if artist is not None and not isinstance(artist, str):
        return api_error(400, "VALIDATION_ERROR", "artist должен быть строкой")
    kind = payload.get("kind") or "new"
    if kind not in ("new", "duet"):
        return api_error(400, "VALIDATION_ERROR", "kind должен быть new или duet")
    song_lists_service.set_new(g.club_id, song_title, artist, bool(payload.get("is_new")), kind=kind)
    return api_ok(song_lists_service.new_songs(g.club_id) + song_lists_service.new_songs(g.club_id, kind="duet"))


# Массовое добавление песен списком в "Новинки" или "Дуэты".
@bp.post("/new-songs/bulk")
@require_kj
def bulk_new_songs():
    from services import song_lists_service
    payload = request.get_json(silent=True) or {}
    lines = payload.get("lines")
    kind = payload.get("kind") or "new"
    if not isinstance(lines, list) or not all(isinstance(x, str) for x in lines):
        return api_error(400, "VALIDATION_ERROR", "lines должен быть списком строк")
    if len(lines) > 500:
        return api_error(400, "VALIDATION_ERROR", "За раз можно добавить не больше 500 строк")
    if kind not in ("new", "duet"):
        return api_error(400, "VALIDATION_ERROR", "kind должен быть new или duet")
    added, skipped = song_lists_service.bulk_add(g.club_id, lines, kind=kind)
    return api_ok({
        "added": added,
        "skipped": skipped,
        "new": song_lists_service.new_songs(g.club_id),
        "duet": song_lists_service.new_songs(g.club_id, kind="duet"),
    })


# ДОБАВЛЕНО (2026-10, запрос пользователя): KJ управляет списками гостя
# "История за час" / "Популярные" / "Новинки" — скрыть / вернуть песню.
@bp.get("/song-lists")
@require_kj
def kj_song_lists():
    from services import song_lists_service
    return api_ok({
        "recent": song_lists_service.recent_hour(g.club_id),
        "popular": song_lists_service.popular(g.club_id),
        "new": song_lists_service.new_songs(g.club_id),
        "duet": song_lists_service.new_songs(g.club_id, kind="duet"),
        "hidden_popular": song_lists_service.hidden_popular(g.club_id),
    })


@bp.post("/song-lists/hide")
@require_kj
def kj_song_lists_hide():
    from services import song_lists_service
    payload = request.get_json(silent=True) or {}
    kind = payload.get("kind")
    if kind == "popular":
        song_title = payload.get("song_title")
        if not isinstance(song_title, str) or not song_title.strip():
            return api_error(400, "VALIDATION_ERROR", "song_title обязателен")
        artist = payload.get("artist")
        song_lists_service.hide(g.club_id, "popular", song_title=song_title,
                                artist=artist if isinstance(artist, str) else None)
    elif kind == "history":
        order_id = payload.get("order_id")
        if not isinstance(order_id, int) or isinstance(order_id, bool):
            return api_error(400, "VALIDATION_ERROR", "order_id обязателен")
        song_lists_service.hide(g.club_id, "history", order_id=order_id)
    else:
        return api_error(400, "VALIDATION_ERROR", "kind должен быть popular или history")
    return api_ok({"hidden": True})


@bp.post("/song-lists/clear-popular-hidden")
@require_kj
def kj_song_lists_clear_popular_hidden():
    """Полностью удалить все скрытые из «Популярных» записи клуба (без восстановления)."""
    from services import song_lists_service
    removed = song_lists_service.clear_hidden_popular(g.club_id)
    return api_ok({"removed": removed})


@bp.post("/song-lists/unhide/<int:hidden_id>")
@require_kj
def kj_song_lists_unhide(hidden_id):
    from services import song_lists_service
    song_lists_service.unhide(g.club_id, hidden_id)
    return api_ok({"unhidden": True})


# ДОБАВЛЕНО (2026-10, запрос пользователя): автозакрытие столов в заданное
# время по часам компьютера KJ — см. services/auto_close_service.py.
def _auto_close_view(club):
    return {
        "enabled": bool(club.auto_close_enabled),
        "time": club.auto_close_time or "07:00",
    }


@bp.get("/auto-close")
@require_kj
def get_auto_close():
    club = db.session.get(Club, g.club_id)
    if club is None:
        return api_error(404, "NOT_FOUND", "Клуб не найден")
    return api_ok(_auto_close_view(club))


@bp.put("/auto-close")
@require_kj
def set_auto_close():
    from services import auto_close_service
    club = db.session.get(Club, g.club_id)
    if club is None:
        return api_error(404, "NOT_FOUND", "Клуб не найден")
    payload = request.get_json(silent=True) or {}
    time_value = payload.get("time")
    if auto_close_service.parse_time(time_value) is None:
        return api_error(400, "VALIDATION_ERROR", "Время должно быть в формате ЧЧ:ММ")
    tz_offset = payload.get("tz_offset")
    if isinstance(tz_offset, bool) or not isinstance(tz_offset, int) or not -840 <= tz_offset <= 840:
        return api_error(400, "VALIDATION_ERROR", "tz_offset должен быть числом минут")
    club.auto_close_enabled = bool(payload.get("enabled"))
    club.auto_close_time = time_value.strip()
    club.auto_close_tz_offset = tz_offset
    # Уже прошедшее сегодня время не должно сработать сразу после
    # сохранения — первое автозакрытие будет в следующий раз.
    club.auto_close_last_date = auto_close_service.last_occurrence_date(club)
    db.session.commit()
    return api_ok(_auto_close_view(club))


# ДОБАВЛЕНО (2026-10, запрос пользователя): статистика своего клуба для
# KJ Panel. Только чтение. Экран в панели пока скрыт (открывается только
# по адресу с ?stats=1), см. services/club_stats_service.py.
@bp.get("/stats/<int:club_id>")
@require_kj
def club_stats(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    from datetime import date as _date
    from services import club_stats_service
    try:
        tz_offset = int(request.args.get("tz", "0"))
    except ValueError:
        return api_error(400, "VALIDATION_ERROR", "tz должен быть числом")
    if not -840 <= tz_offset <= 840:
        return api_error(400, "VALIDATION_ERROR", "tz вне допустимого диапазона")
    today = club_stats_service.today_club_day(tz_offset)
    try:
        date_from = _date.fromisoformat(request.args["from"]) if request.args.get("from") else today
        date_to = _date.fromisoformat(request.args["to"]) if request.args.get("to") else date_from
    except ValueError:
        return api_error(400, "VALIDATION_ERROR", "Даты должны быть в формате ГГГГ-ММ-ДД")
    if abs((date_to - date_from).days) > 366:
        return api_error(400, "VALIDATION_ERROR", "Период не больше года")
    return api_ok(club_stats_service.get_stats(club_id, date_from, date_to, tz_offset))


# ДОБАВЛЕНО (2026-10-09): очистка статистики клуба за день/неделю/месяц/год —
# только в панели KJ (чеки, история гостей и отчёты админки не меняются).
@bp.post("/stats/<int:club_id>/clear")
@require_kj
def clear_club_stats(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    from services import stats_clear_service
    period = (request.get_json(silent=True) or {}).get("period")
    try:
        stats_clear_service.clear("kj", club_id, period)
    except ValueError:
        return api_error(400, "VALIDATION_ERROR", "period: day, week, month или year")
    return api_ok({"cleared": True})


# ДОБАВЛЕНО (2026-10-04, запрос пользователя "бот и приложение — два
# отдельных инструмента, что в боте то и в приложении, во вкладку VIP надо
# добавить то, что есть в боте") — перенос handlers/kj.py::
# vip_description_edit старого бота (кнопка "📝 Описание VIP (RU)"): KJ сам
# вписывает текст про преимущества VIP своего клуба, он показывается
# гостю в Guest App на вкладке VIP поверх фиксированного списка
# (пополнение/кешбек/повтор песен), см. routes/guest.py::me и
# guest-app App.jsx::VipPanel. По образцу table-settings выше — тот же
# паттерн get/put по club_id с _ensure_own_club.
@bp.get("/vip-settings/<int:club_id>")
@require_kj
def get_vip_settings(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    club = db.session.get(Club, club_id)
    if club is None:
        return api_error(404, "CLUB_NOT_FOUND", "Клуб не найден")
    return api_ok({"vip_description": club.vip_description, "first_order_banner_enabled": club.first_order_banner_enabled, "first_order_banner_text": club.first_order_banner_text})


@bp.put("/vip-settings/<int:club_id>")
@require_kj
def update_vip_settings(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}
    club = db.session.get(Club, club_id)
    if club is None:
        return api_error(404, "CLUB_NOT_FOUND", "Клуб не найден")
    if "vip_description" in payload:
        value = payload.get("vip_description")
        if value is not None and not isinstance(value, str):
            return api_error(400, "VALIDATION_ERROR", "vip_description должен быть строкой или null")
        club.vip_description = (value or "").strip() or None
        db.session.commit()
    # ДОБАВЛЕНО (2026-10-18): плашка "Внимание" перед первым заказом — вкл/выкл и текст.
    if "first_order_banner_enabled" in payload:
        flag = payload.get("first_order_banner_enabled")
        if not isinstance(flag, bool):
            return api_error(400, "VALIDATION_ERROR", "first_order_banner_enabled должен быть true или false")
        club.first_order_banner_enabled = flag
    if "first_order_banner_text" in payload:
        banner_text = payload.get("first_order_banner_text")
        if banner_text is not None and not isinstance(banner_text, str):
            return api_error(400, "VALIDATION_ERROR", "first_order_banner_text должен быть строкой или null")
        club.first_order_banner_text = (banner_text or "").strip()[:1000] or None
    db.session.commit()
    return api_ok({"vip_description": club.vip_description, "first_order_banner_enabled": club.first_order_banner_enabled, "first_order_banner_text": club.first_order_banner_text})


# --- Список гостей / карточка гостя (запрос пользователя 2026-09: сортировка
# VIP/Простой/Без стола, переход в карточку, блокировка, снятие со стола,
# статистика по вечеру/неделе/месяцу, избранные песни видны). guest_id —
# BigInteger, приходит строкой в URL (JS теряет точность на больших int,
# тот же принцип, что и у TableGroup.to_dict()/guest_id в токене), поэтому
# путь принимает его как строку и парсит вручную, а не через <int:...>.

def _parse_guest_id(raw: str):
    try:
        return int(raw)
    except (TypeError, ValueError):
        return None


@bp.get("/guests/<int:club_id>")
@require_kj
def list_guests(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    guest_type = request.args.get("type")
    if guest_type is not None and guest_type not in GUEST_TYPES:
        return api_error(400, "VALIDATION_ERROR", f"type должен быть одним из: {', '.join(GUEST_TYPES)}")
    return api_ok(guest_directory_service.list_guests(club_id, guest_type))


@bp.post("/guests/<int:club_id>/cleanup-no-table")
@require_kj
def cleanup_no_table_guests(club_id):
    """KJ: удалить гостей без стола без заказов, баланса и VIP (запрос 2026-10)."""
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    removed = guest_directory_service.delete_no_table_guests(club_id)
    return api_ok({"removed": removed})


@bp.put("/guests/<int:club_id>/<guest_id>/kj-name")
@require_kj
def set_guest_kj_name(club_id, guest_id):
    """KJ: имя гостя от ведущего — работает и без входа через Google."""
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    parsed_id = _parse_guest_id(guest_id)
    if parsed_id is None:
        return api_error(400, "VALIDATION_ERROR", "guest_id должен быть числом")
    payload = request.get_json(silent=True) or {}
    raw_name = payload.get("kj_name")
    name = raw_name.strip()[:64] if isinstance(raw_name, str) else ""
    saved = guest_directory_service.set_kj_name(club_id, parsed_id, name or None)
    return api_ok({"guest_id": str(parsed_id), "kj_name": saved})


@bp.get("/guests/<int:club_id>/<guest_id>")
@require_kj
def get_guest(club_id, guest_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    parsed_id = _parse_guest_id(guest_id)
    if parsed_id is None:
        return api_error(400, "VALIDATION_ERROR", "guest_id должен быть числом")
    try:
        return api_ok(guest_directory_service.get_guest_detail(club_id, parsed_id))
    except GuestDirectoryError as exc:
        return api_error(exc.status_code, exc.code, exc.message)


@bp.get("/guests/<int:club_id>/<guest_id>/history")
@require_kj
def get_guest_history(club_id, guest_id):
    """
    История спетых песен гостя по дням, с выбором периода (запрос
    пользователя 2026-10) — см. docstring guest_directory_service.py::
    get_guest_song_history. from/to — YYYY-MM-DD, оба необязательны
    (без них — вся история целиком).
    """
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    parsed_id = _parse_guest_id(guest_id)
    if parsed_id is None:
        return api_error(400, "VALIDATION_ERROR", "guest_id должен быть числом")

    def _parse_date(raw):
        if not raw:
            return None, None
        try:
            return date.fromisoformat(raw), None
        except ValueError:
            return None, api_error(400, "VALIDATION_ERROR", "Дата должна быть в формате YYYY-MM-DD")

    date_from, err = _parse_date(request.args.get("from"))
    if err:
        return err
    date_to, err = _parse_date(request.args.get("to"))
    if err:
        return err

    return api_ok(guest_directory_service.get_guest_song_history(club_id, parsed_id, date_from, date_to))


@bp.post("/guests/<guest_id>/favorites-to-queue")
@require_kj
def guest_favorites_to_queue(guest_id):
    parsed_id = _parse_guest_id(guest_id)
    if parsed_id is None:
        return api_error(400, "VALIDATION_ERROR", "guest_id должен быть числом")
    payload = request.get_json(silent=True) or {}
    favorite_ids = payload.get("favorite_ids")
    if (
        not isinstance(favorite_ids, list)
        or not favorite_ids
        or not all(isinstance(x, int) and not isinstance(x, bool) for x in favorite_ids)
    ):
        return api_error(400, "VALIDATION_ERROR", "favorite_ids должен быть непустым списком номеров избранных песен")
    created, outcome = vdj_service.queue_favorites_for_guest(g.kj, parsed_id, favorite_ids)
    if outcome == "no_table":
        return api_error(409, "NO_TABLE", "У гостя нет стола — сначала посадите его за стол")
    return api_ok({"added": len(created), "requested": len(favorite_ids), "stopped_by": None if outcome == "ok" else outcome, "orders": [o.to_dict() for o in created]})


@bp.post("/guests/<guest_id>/block")
@require_kj
def block_guest(guest_id):
    parsed_id = _parse_guest_id(guest_id)
    if parsed_id is None:
        return api_error(400, "VALIDATION_ERROR", "guest_id должен быть числом")
    status = guest_status_service.block(g.club_id, parsed_id, g.kj)
    return api_ok(status.to_dict())


@bp.put("/guests/<guest_id>/photo")
@require_kj
def set_guest_photo(guest_id):
    """
    Фото VIP-клиента в карточке/списке (запрос пользователя 2026-10-01,
    вкладка "VIP-клиенты": "давай сделаем возможным загрузить фото клиента.
    по желанию можно и не загружать. но возможность должна быть") —
    необязательное поле GuestAccount.photo_data_url (см. его докстринг в
    models.py). photo_data_url: null — убрать фото; иначе строка вида
    "data:image/...;base64,..." — фронтенд должен прислать уже уменьшенную
    картинку, здесь только защитный предел на размер самой строки.
    """
    parsed_id = _parse_guest_id(guest_id)
    if parsed_id is None:
        return api_error(400, "VALIDATION_ERROR", "guest_id должен быть числом")
    data = request.get_json(silent=True) or {}
    photo_data_url = data.get("photo_data_url")
    if photo_data_url is not None:
        if not isinstance(photo_data_url, str) or not photo_data_url.startswith("data:image/"):
            return api_error(400, "VALIDATION_ERROR", "photo_data_url должен быть изображением")
        if len(photo_data_url) > 2_000_000:
            return api_error(400, "VALIDATION_ERROR", "Фото слишком большое")
    account = GuestAccount.query.filter_by(club_id=g.club_id, telegram_user_id=parsed_id).first()
    if account is None:
        return api_error(404, "GUEST_ACCOUNT_NOT_FOUND", "Профиль гостя не найден")
    account.photo_data_url = photo_data_url
    db.session.commit()
    return api_ok(account.to_dict())


@bp.put("/orders/<int:order_id>/skip-round")
@require_kj
def set_order_skip_round(order_id):
    """Галочка «Следующий круг» у песни в очереди (запрос пользователя 2026-10-20).
    Тело запроса: {"skip_round": true} или {"skip_round": false}."""
    data = request.get_json(silent=True) or {}
    skip = data.get("skip_round")
    if not isinstance(skip, bool):
        return api_error(400, "VALIDATION_ERROR", "skip_round должен быть true или false")
    order = Order.query.filter_by(id=order_id, club_id=g.kj.club_id).first()
    if order is None:
        return api_error(404, "ORDER_NOT_FOUND", "Заказ не найден")
    order.skip_round = skip
    db.session.commit()
    return api_ok(order.to_dict())


@bp.post("/guests/<guest_id>/make-vip")
@require_kj
def make_guest_vip(guest_id):
    """KJ сам переводит гостя в VIP из вкладки "Гости", без заявки от гостя
    (запрос пользователя 2026-10) — см. vip_service.make_vip_directly."""
    parsed_id = _parse_guest_id(guest_id)
    if parsed_id is None:
        return api_error(400, "VALIDATION_ERROR", "guest_id должен быть числом")
    vip_client, outcome = vip_service.make_vip_directly(g.club_id, parsed_id, g.kj)
    if outcome == "guest_account_missing":
        return api_error(
            409, "GUEST_ACCOUNT_MISSING",
            "У гостя ещё нет постоянного профиля — он ни разу не входил через Google",
        )
    if outcome == "already_vip":
        return api_error(409, "ALREADY_VIP", "Этот гость уже VIP")
    return api_ok(vip_client.to_dict(), status_code=201)


@bp.put("/guests/<guest_id>/name")
@require_kj
def rename_guest(guest_id):
    """
    KJ переименовывает гостя из своей панели (запрос пользователя 2026-10:
    "Kj должен иметь возможность сам переименовать гостя") — то же самое
    поле GuestAccount.display_name, которое гость обычно меняет себе сам
    (routes/guest.py::set_display_name) — здесь делает роль 2, той же
    функцией сервиса и тем же ограничением длины.
    """
    parsed_id = _parse_guest_id(guest_id)
    if parsed_id is None:
        return api_error(400, "VALIDATION_ERROR", "guest_id должен быть числом")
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
    account = guest_account_service.set_display_name(g.club_id, parsed_id, name)
    if account is None:
        return api_error(
            404, "GUEST_ACCOUNT_NOT_FOUND",
            "У гостя ещё нет постоянного профиля — он ни разу не входил через Google",
        )
    return api_ok(account.to_dict())


@bp.post("/guests/<guest_id>/unblock")
@require_kj
def unblock_guest(guest_id):
    parsed_id = _parse_guest_id(guest_id)
    if parsed_id is None:
        return api_error(400, "VALIDATION_ERROR", "guest_id должен быть числом")
    status = guest_status_service.unblock(g.club_id, parsed_id)
    return api_ok(status.to_dict() if status else {"guest_id": guest_id, "is_blocked": False})


@bp.post("/guests/<guest_id>/remove-table")
@require_kj
def remove_guest_from_table(guest_id):
    parsed_id = _parse_guest_id(guest_id)
    if parsed_id is None:
        return api_error(400, "VALIDATION_ERROR", "guest_id должен быть числом")
    status = guest_status_service.set_table(g.club_id, parsed_id, None)
    # ДОБАВЛЕНО (2026-10): сняли со стола — его неспетые песни убираются.
    from services import vdj_service as _vdj_service
    _vdj_service.close_guest_orders(g.club_id, parsed_id)
    return api_ok(status.to_dict())


@bp.post("/guests/<guest_id>/close-table")
@require_kj
def close_guest_table(guest_id):
    """
    "Закрыть стол" (запрос пользователя 2026-09-19, из карточки гостя):
    снимает гостя со стола, блокирует его и отклоняет всё ещё непроигранное
    с этого стола одним действием — см. докстринг guest_status_service.
    close_table для полной мотивации.
    """
    parsed_id = _parse_guest_id(guest_id)
    if parsed_id is None:
        return api_error(400, "VALIDATION_ERROR", "guest_id должен быть числом")
    try:
        result = guest_status_service.close_table(g.club_id, parsed_id, g.kj)
    except GuestDirectoryError as exc:
        return api_error(exc.status_code, exc.code, exc.message)
    return api_ok({
        "status": result["status"].to_dict(),
        "closed_order_ids": [order.id for order in result["closed_orders"]],
    })


# --- Запросы гостей на закрытие группового стола (запрос пользователя
# 2026-09-27, см. докстринг models.TableCloseRequest) — инициатива у
# гостя-админа стола, а не у KJ (в отличие от close_guest_table выше).
# Подтверждение освобождает TableGroup для следующей компании и считает
# чек за эту сессию стола.

@bp.get("/table-close-requests/<int:club_id>")
@require_kj
def list_table_close_requests(club_id):
    """Неразобранные (pending) заявки клуба — тот же паттерн, что и
    list_order_change_requests выше: только pending, без экрана истории."""
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    return api_ok([r.to_dict() for r in table_close_service.list_pending(club_id)])


@bp.put("/table-close-requests/<int:request_id>/approve")
@require_kj
def approve_table_close_request_route(request_id):
    """
    Подтверждение закрытия стола. hide_receipt (тело запроса, необязательно,
    по умолчанию False) — чекбокс "Не показывать чек" на экране
    подтверждения: чек всё равно считается и сохраняется, просто не
    раздаётся гостям через поллинг /api/guest/me.
    """
    payload = request.get_json(silent=True) or {}
    hide_receipt = bool(payload.get("hide_receipt", False))

    result = table_close_service.approve_request(request_id, g.kj, hide_receipt)
    if result.outcome == "not_found":
        return api_error(404, "REQUEST_NOT_FOUND", "Заявка не найдена")
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Нет доступа к этой заявке")
    if result.outcome == "already_decided":
        return api_error(409, "ALREADY_DECIDED", "Заявка уже обработана")
    return api_ok({
        "request": result.request.to_dict(),
        "closed_order_ids": [order.id for order in result.closed_orders],
    })


@bp.put("/table-close-requests/<int:request_id>/reject")
@require_kj
def reject_table_close_request_route(request_id):
    """KJ отклоняет заявку — стол остаётся как есть, ничего не закрывается."""
    result = table_close_service.reject_request(request_id, g.kj)
    if result.outcome == "not_found":
        return api_error(404, "REQUEST_NOT_FOUND", "Заявка не найдена")
    if result.outcome == "forbidden":
        return api_error(403, "FORBIDDEN", "Нет доступа к этой заявке")
    if result.outcome == "already_decided":
        return api_error(409, "ALREADY_DECIDED", "Заявка уже обработана")
    return api_ok(result.request.to_dict())


# --- Карточка стола в KJ Panel (запрос пользователя 2026-09-28): полный
# состав компании за столом (не только те, у кого сейчас активный заказ, как
# на доске "Заказы по столам", см. table_board_service), закрытие стола сразу
# действием KJ без ожидания заявки гостя (table_close_service.
# close_table_directly) и перенос стола на новый номер целиком (table_group_
# service.move_table).

@bp.get("/table-groups/<int:club_id>")
@require_kj
def list_table_groups(club_id):
    """
    Номера сейчас занятых столов + Club.table_count — KJ Panel считает по
    ним, какие номера свободны, чтобы предложить их для переноса стола
    (см. карточку стола ниже). Сам перенос (move_table) список из
    интерфейса не использует и перепроверяет занятость по БД заново —
    это чисто подсказка для выпадающего списка, а не источник истины.
    """
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    club = db.session.get(Club, club_id)
    return api_ok({
        "table_count": club.table_count if club else None,
        "occupied_table_nos": sorted(table_group_service.list_occupied_table_nos(club_id)),
        # Доп. столы (2026-10-13) — тоже можно выбрать для переноса.
        "extra_tables": [e.to_dict() for e in extra_table_service.list_extra(club_id)],
    })


# ДОБАВЛЕНО (2026-10-13, запрос пользователя): пречек — каким будет чек
# стола, если закрыть его прямо сейчас. Ничего не закрывает и не меняет.
@bp.put("/table-groups/<int:club_id>/<int:table_no>/orders/<int:order_id>/category")
@require_kj
def update_table_order_category_route(club_id, table_no, order_id):
    """ДОБАВЛЕНО (2026-10-13): смена категории песни из пречека стола."""
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}
    service_id = payload.get("service_id")
    if service_id is not None and (isinstance(service_id, bool) or not isinstance(service_id, int)):
        return api_error(400, "VALIDATION_ERROR", "service_id должен быть числом, либо null (без категории)")
    skip_consent = payload.get("skip_consent") is True
    order, outcome = table_close_service.update_table_order_category(club_id, table_no, order_id, g.kj, service_id, skip_consent=skip_consent)
    if outcome == "updated":
        return api_ok(order.to_dict())
    messages = {
        "not_found": (404, "ORDER_NOT_FOUND", "Песня не найдена"),
        "forbidden": (403, "FORBIDDEN", "Нет доступа к этой песне"),
        "wrong_table": (400, "WRONG_TABLE", "Песня не за этим столом"),
        "bad_status": (409, "BAD_STATUS", "Песню с таким статусом уже нельзя переназначить"),
        "already_paid": (409, "ALREADY_PAID", "Песня уже оплачена с VIP-счёта — категорию поменять нельзя"),
        "service_not_found": (404, "SERVICE_NOT_FOUND", "Категория не найдена"),
    }
    status_code, error_code, message = messages.get(outcome, (500, "INTERNAL_ERROR", "Неизвестный результат"))
    return api_error(status_code, error_code, message)


@bp.get("/table-receipts/<int:club_id>/<int:table_no>")
@require_kj
def list_table_receipts(club_id, table_no):
    """ДОБАВЛЕНО (2026-10-13): чеки стола за текущий вечер (от последнего
    "Закрыть все столы" или за последние сутки) — видны даже если стол уже
    свободен."""
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    from services import cashback_service
    club = db.session.get(Club, club_id)
    since = cashback_service.evening_start(club, datetime.now(timezone.utc))
    rows = table_close_service.list_table_receipts(club_id, table_no, since)
    return api_ok([r.to_dict() for r in rows])


@bp.get("/evening-receipts/<int:club_id>")
@require_kj
def list_evening_receipts_route(club_id):
    """ДОБАВЛЕНО (2026-10-13): все чеки клуба за текущие сутки клуба
    (с 08:00 до 08:00 местного времени, как в статистике) + итоги по
    категориям. Кешбэк сюда не отдаём: он считается и виден только в
    админке (см. services/cashback_service.py)."""
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    from services import club_stats_service
    try:
        tz_offset = int(request.args.get("tz", "0"))
    except ValueError:
        return api_error(400, "VALIDATION_ERROR", "tz должен быть числом")
    if not -840 <= tz_offset <= 840:
        return api_error(400, "VALIDATION_ERROR", "tz вне допустимого диапазона")
    today = club_stats_service.today_club_day(tz_offset)
    since, _end = club_stats_service._window(today, today, tz_offset)
    rows = table_close_service.list_evening_receipts(club_id, since)
    by_cat = {}
    total = 0.0
    payable = 0.0
    vip_total = 0.0
    songs = 0
    for r in rows:
        rc = r.receipt_json if isinstance(r.receipt_json, dict) else {}
        total += float(rc.get("total") or 0)
        payable += float(rc.get("payable_total") or 0)
        songs += int(rc.get("song_count") or 0)
        for g in rc.get("guests") or []:
            if g.get("guest_type") == "vip":
                vip_total += float(g.get("sum") or 0)
        for c in rc.get("categories") or []:
            name = c.get("category") or "Без категории"
            bucket = by_cat.setdefault(name, {"category": name, "count": 0, "sum": 0.0})
            bucket["count"] += int(c.get("count") or 0)
            bucket["sum"] += float(c.get("sum") or 0)
    categories = sorted(by_cat.values(), key=lambda x: -x["sum"])
    for c in categories:
        c["sum"] = round(c["sum"], 2)
    return api_ok({
        "day": today.isoformat(),
        "receipts": [r.to_dict() for r in rows],
        "categories": categories,
        "song_count": songs,
        "total": round(total, 2),
        "payable_total": round(payable, 2),
        "vip_total": round(vip_total, 2),
    })


@bp.get("/table-groups/<int:club_id>/<int:table_no>/precheck")
@require_kj
def table_precheck(club_id, table_no):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    receipt = table_close_service.preview_receipt(club_id, table_no)
    if receipt is None:
        return api_error(404, "TABLE_EMPTY", "За этим столом сейчас никого нет и песен нет")
    return api_ok(receipt)


@bp.get("/table-groups/<int:club_id>/<int:table_no>")
@require_kj
def get_table_group(club_id, table_no):
    """
    Карточка стола — полный список гостей за столом (TableGroupMember), в
    отличие от доски "Заказы по столам", которая показывает только места с
    активными заказами. Каждый участник — тем же форматом, что и в самой
    карточке гостя (guest_directory_service.get_guest_detail), без списка
    избранного — он не нужен на этом экране, только когда KJ провалится в
    карточку конкретного гостя кликом.
    """
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    group = table_group_service.get_group(club_id, table_no)
    if group is None:
        return api_error(404, "TABLE_EMPTY", "За этим столом сейчас никого нет")

    members = (
        TableGroupMember.query
        .filter_by(club_id=club_id, table_no=table_no)
        .order_by(TableGroupMember.joined_at.asc())
        .all()
    )
    roster = []
    for member in members:
        try:
            detail = guest_directory_service.get_guest_detail(club_id, member.guest_id)
        except GuestDirectoryError:
            # Строка членства есть, а собрать карточку гостя не вышло —
            # не должно происходить в штатной работе (членство появляется
            # вместе с первым выбором стола, см. docstring table_group_
            # service.ensure_session_group_state), но карточку стола из-за
            # одного гостя всё равно не роняем.
            detail = {
                "guest_id": str(member.guest_id), "display_name": None, "email": None,
                "guest_type": "client", "table_no": table_no, "is_blocked": False,
                "orders_evening": 0, "orders_week": 0, "orders_month": 0,
                "vip_balance": None, "vip_cashback_percent": None,
                "last_song_title": None, "last_artist": None, "last_activity_at": None,
            }
        detail.pop("favorites", None)
        detail["is_admin"] = member.guest_id == group.admin_guest_id
        # Вход без Google (2026-10): отметка "без входа" в карточке стола и
        # подпись "Гость стол N" вместо пустого имени.
        no_login = table_group_service.is_no_login(club_id, member.guest_id)
        detail["no_login"] = no_login
        if no_login and not detail.get("display_name"):
            detail["display_name"] = f"Гость стол {table_no}"
        roster.append(detail)

    # ДОБАВЛЕНО (запрос пользователя 2026-09-30, кнопка "Вернуть" на
    # карточке стола): песни этой сессии стола, уже отмеченные сыгранными
    # (mark_played(), вручную или в будущем автоматически по истории
    # VirtualDJ), но ещё не списанные — списание происходит только одной
    # суммой при закрытии стола (table_close_service.complete_table_orders).
    # KJ видит их здесь и может передумать по любой из них ДО закрытия —
    # см. PUT /order/<id>/reject выше, он теперь принимает и STATUS_PLAYING.
    played_orders = (
        Order.query
        .filter(
            Order.club_id == club_id,
            Order.table_no == table_no,
            Order.status == STATUS_PLAYING,
            Order.created_at >= group.created_at,
        )
        .order_by(Order.playing_at.asc())
        .all()
    )

    return api_ok({
        "table_no": table_no,
        "created_at": group.created_at.isoformat() if group.created_at else None,
        "admin_guest_id": str(group.admin_guest_id),
        "admin_no_login": table_group_service.is_no_login(club_id, group.admin_guest_id),
        "members": roster,
        # Вся очередь стола по порядку (с приоритетами), не только та часть,
        # которую видно на доске — KJ видит все песни стола.
        "table_orders": [o.to_dict() for o in table_board_service.table_queue_orders(club_id, table_no)],
        "played_orders": [o.to_dict() for o in played_orders],
    })


@bp.put("/table-groups/<int:club_id>/<int:table_no>/close")
@require_kj
def close_table_group_route(club_id, table_no):
    """Закрыть стол сразу с его карточки, без заявки гостя — см. docstring
    table_close_service.close_table_directly. Тело как и у approve заявки:
    {"hide_receipt": bool}, необязательно, по умолчанию False."""
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}
    hide_receipt = bool(payload.get("hide_receipt", False))

    result = table_close_service.close_table_directly(club_id, table_no, g.kj, hide_receipt)
    if result.outcome == "not_found":
        return api_error(404, "TABLE_EMPTY", "За этим столом сейчас никого нет")
    return api_ok({
        "request": result.request.to_dict(),
        "closed_order_ids": [order.id for order in result.closed_orders],
    })


@bp.post("/table-groups/<int:club_id>/<int:table_no>/close-sung")
@require_kj
def close_sung_table_orders_route(club_id, table_no):
    """Частичное закрытие: рассчитать только сыгранные песни стола, стол и
    неспетые песни остаются открытыми (см. table_close_service.close_sung_orders)."""
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    result = table_close_service.close_sung_orders(club_id, table_no, g.kj)
    if result.outcome == "not_found":
        return api_error(404, "TABLE_EMPTY", "За этим столом сейчас никого нет")
    if result.outcome == "nothing":
        return api_error(409, "NOTHING_TO_CLOSE", "Нет сыгранных песен, которые ещё не рассчитаны")
    return api_ok({
        "request": result.request.to_dict(),
        "closed_order_ids": [order.id for order in result.closed_orders],
    })


# ДОБАВЛЕНО (2026-12-07): настройка "не закрывать вечер, пока есть песни без категории".
@bp.get("/close-guard/<int:club_id>")
@require_kj
def get_close_guard(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    club = db.session.get(Club, club_id)
    return api_ok({"block_uncategorized": not (club is not None and club.block_close_uncategorized is False)})


@bp.put("/close-guard/<int:club_id>")
@require_kj
def set_close_guard(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}
    value = payload.get("block_uncategorized")
    if not isinstance(value, bool):
        return api_error(400, "VALIDATION_ERROR", "block_uncategorized должен быть true или false")
    club = db.session.get(Club, club_id)
    if club is None:
        return api_error(404, "NOT_FOUND", "Клуб не найден")
    club.block_close_uncategorized = value
    db.session.commit()
    return api_ok({"block_uncategorized": value})


@bp.put("/table-groups/<int:club_id>/close-all")
@require_kj
def close_all_table_groups_route(club_id):
    """"Закрыть все столы" (запрос пользователя 2026-09-29: "просто закрывает
    вечер, когда все ушли с караоке") — см. docstring table_close_service.
    close_all_tables. Без тела и без чека (уточнение пользователя: "столы,
    на которые требуются чеки, я закрываю отдельно. Потом отдельной кнопкой
    я закрываю столы") — в отличие от закрытия одного стола, здесь нет
    выбора "показать чек или нет", чек не показывается никогда."""
    denied = _ensure_own_club(club_id)
    if denied:
        return denied

    # ДОБАВЛЕНО (2026-12-07): песни без категории не дают закрыть вечер, если KJ включил проверку.
    blocked = table_close_service.uncategorized_block_message(club_id)
    if blocked:
        resp = jsonify({
            "success": False,
            "error": "UNCATEGORIZED_SONGS",
            "message": blocked,
            "table_nos": table_close_service.uncategorized_table_nos(club_id),
        })
        resp.status_code = 409
        return resp
    result = table_close_service.close_all_tables(club_id, g.kj)
    return api_ok({
        "closed_table_nos": result.closed_table_nos,
    })


@bp.put("/table-groups/<int:club_id>/<int:table_no>/move")
@require_kj
def move_table_group_route(club_id, table_no):
    """
    Перенести стол на новый номер целиком — см. docstring table_group_
    service.move_table. Тело: {"new_table_no": int}. KJ Panel сама не даёт
    выбрать занятый стол назначения (см. list_table_groups выше), поэтому
    "занято" здесь — по сути только защита от гонки, а не ожидаемый путь.
    """
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}
    new_table_no = payload.get("new_table_no")
    if not isinstance(new_table_no, int) or isinstance(new_table_no, bool) or new_table_no < 1:
        return api_error(400, "VALIDATION_ERROR", "new_table_no должен быть положительным числом")

    club = db.session.get(Club, club_id)
    if club and not extra_table_service.is_valid_table(club, new_table_no):
        return api_error(400, "VALIDATION_ERROR", extra_table_service.out_of_range_message(club))

    result = table_group_service.move_table(club_id, table_no, new_table_no)
    if result.outcome == "not_found":
        return api_error(404, "TABLE_EMPTY", "За этим столом сейчас никого нет")
    if result.outcome == "same_table":
        return api_error(400, "VALIDATION_ERROR", "Новый номер совпадает с текущим")
    if result.outcome == "destination_occupied":
        return api_error(409, "TABLE_OCCUPIED", "Стол назначения уже занят другой компанией")

    emit_table_group_moved(club_id, table_no, new_table_no)
    return api_ok({
        "table_no": new_table_no,
        "member_guest_ids": [str(guest_id) for guest_id in result.member_guest_ids],
    })


@bp.put("/table-groups/<int:club_id>/<int:table_no>/members/<int:guest_id>/move")
@require_kj
def move_table_member_route(club_id, table_no, guest_id):
    """
    Переместить одного гостя за другой стол (запрос 2026-10-28: ошибся столом,
    сел за 5-й, а записан за 2-й). Тело: {"new_table_no": int}. Стол назначения
    должен уже существовать (с админом). Песни гостя, ещё не сыгранные,
    переезжают вместе с ним — см. table_group_service.move_member.
    """
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    payload = request.get_json(silent=True) or {}
    new_table_no = payload.get("new_table_no")
    if not isinstance(new_table_no, int) or isinstance(new_table_no, bool) or new_table_no < 1:
        return api_error(400, "VALIDATION_ERROR", "new_table_no должен быть положительным числом")

    club = db.session.get(Club, club_id)
    if club and not extra_table_service.is_valid_table(club, new_table_no):
        return api_error(400, "VALIDATION_ERROR", extra_table_service.out_of_range_message(club))

    result = table_group_service.move_member(
        club_id, table_no, new_table_no, guest_id, current_app.config["MAX_GROUP_SIZE"],
    )
    if result.outcome == "not_a_member":
        return api_error(404, "NOT_A_MEMBER", "Этот гость не сидит за данным столом")
    if result.outcome == "same_table":
        return api_error(400, "VALIDATION_ERROR", "Новый номер совпадает с текущим")
    if result.outcome == "destination_not_found":
        return api_error(404, "TABLE_EMPTY", "За столом назначения сейчас никого нет")
    if result.outcome == "destination_full":
        return api_error(409, "TABLE_FULL", "За столом назначения уже максимум гостей")

    emit_table_group_moved(club_id, table_no, new_table_no)
    return api_ok({
        "table_no": new_table_no,
        "guest_id": str(guest_id),
        "moved_order_ids": result.moved_order_ids,
    })


# --- Статус моста VirtualDJ (запрос пользователя 2026-09: "переключатель"
# для контроля — светофор в KJ Panel, подключён ли сейчас мост). Живое
# состояние, не БД — см. докстринг vdj/bridge_status.py. Здесь REST-эндпоинт
# только для первого запроса при открытии KJ Panel (пока WebSocket ещё не
# успел получить ни одного события bridge_status, см. sockets.py) —
# дальнейшие изменения статуса приходят уже сокетом, без поллинга.

@bp.get("/bridge/status/<int:club_id>")
@require_kj
def get_bridge_status(club_id):
    denied = _ensure_own_club(club_id)
    if denied:
        return denied
    since = bridge_status.connected_since(club_id)
    return api_ok({
        "connected": bridge_status.is_connected(club_id),
        "connected_since": since.isoformat() if since else None,
        # 2026-09-17 (панель обзора KJ, индикатор "Мост↔VirtualDJ"): True/
        # False — мост проверял VirtualDJ и получил/не получил ответ; None —
        # мост либо не подключён вовсе (connected=False), либо подключён,
        # но ещё не успел ни разу проверить (первые секунды после connect).
        "vdj_reachable": bridge_status.vdj_reachable(club_id),
    })


@bp.post("/guests/<guest_id>/trusted")
@require_kj
def set_guest_trusted(guest_id): parsed_id = _parse_guest_id(guest_id); body = request.get_json(silent=True) or {}; return api_error(400, "VALIDATION_ERROR", "guest_id должен быть числом") if parsed_id is None else api_ok({"guest_id": str(parsed_id), "trusted": guest_status_service.set_trusted(g.club_id, parsed_id, bool(body.get("trusted"))).trusted})


# ДОБАВЛЕНО (2026-11, запрос пользователя): Telegram-канал клуба из панели KJ —
# проверка бота и публикация описания / закреплённого сообщения (только по кнопке).
@bp.get("/telegram-channel/check")
@require_kj
def telegram_channel_check():
    from services import telegram_channel_service as tcs
    try:
        return api_ok(tcs.check_bot())
    except tcs.TelegramChannelError as exc:
        return api_error(502, "TELEGRAM_ERROR", str(exc))


@bp.put("/telegram-channel/description")
@require_kj
def telegram_channel_description():
    from services import telegram_channel_service as tcs
    payload = request.get_json(silent=True) or {}
    try:
        tcs.set_channel_description(payload.get("text"))
    except tcs.TelegramChannelError as exc:
        return api_error(400, "TELEGRAM_ERROR", str(exc))
    return api_ok({"ok": True})


@bp.post("/telegram-channel/pinned-message")
@require_kj
def telegram_channel_pinned_message():
    from services import telegram_channel_service as tcs
    payload = request.get_json(silent=True) or {}
    try:
        message_id = tcs.publish_pinned_message(payload.get("text"))
    except tcs.TelegramChannelError as exc:
        return api_error(400, "TELEGRAM_ERROR", str(exc))
    return api_ok({"message_id": message_id})


# ДОБАВЛЕНО (2026-11): агент клуба в Telegram-группе. Telegram присылает сюда сообщения;
# секрет проверяем, чтобы чужие не могли слать сюда запросы.
@bp.post("/telegram-webhook")
def telegram_webhook():
    from hmac import compare_digest
    from services.telegram_channel_service import TelegramChannelError
    from services import chat_agent_service as cas
    try:
        expected = cas.webhook_secret()
    except TelegramChannelError:
        return api_error(500, "TELEGRAM_ERROR", "Токен бота не задан на сервере")
    if not compare_digest(request.headers.get("X-Telegram-Bot-Api-Secret-Token", ""), expected):
        return api_error(403, "FORBIDDEN", "Неверный секрет")
    update = request.get_json(silent=True) or {}
    try:
        cas.handle_update(update)
    except Exception:
        current_app.logger.exception("club agent failed")
    return api_ok({"ok": True})


@bp.post("/telegram-channel/webhook")
@require_kj
def telegram_channel_connect_webhook():
    from services import chat_agent_service as cas
    from services.telegram_channel_service import TelegramChannelError
    try:
        return api_ok(cas.connect_webhook(request.url_root))
    except TelegramChannelError as exc:
        return api_error(502, "TELEGRAM_ERROR", str(exc))
