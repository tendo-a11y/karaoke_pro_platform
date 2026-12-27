from datetime import datetime, timezone

from extensions import db

# --- Статусы заказа (ТЗ п.10) ---
STATUS_PENDING = "pending"
STATUS_PROCESSING = "processing"
STATUS_QUEUED = "queued"
STATUS_PLAYING = "playing"
STATUS_COMPLETED = "completed"
STATUS_REJECTED = "rejected"
STATUS_ERROR = "error"

ALL_STATUSES = (
    STATUS_PENDING,
    STATUS_PROCESSING,
    STATUS_QUEUED,
    STATUS_PLAYING,
    STATUS_COMPLETED,
    STATUS_REJECTED,
    STATUS_ERROR,
)


def utcnow():
    return datetime.now(timezone.utc)


class Club(db.Model):
    """
    Клуб. club_id намеренно совпадает с venue_id существующей SQLite базы
    karaoke_pro — так новый Backend может ссылаться на тот же клуб без
    отдельной синхронизации на первом этапе (ТЗ п.8, п.25).
    """

    __tablename__ = "clubs"

    club_id = db.Column(db.Integer, primary_key=True, autoincrement=False)
    name = db.Column(db.String(255), nullable=False)
    is_active = db.Column(db.Boolean, nullable=False, default=True)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)

    # 1:1 перенос venues.chat_enabled из старой SQLite БД — чат гость↔KJ
    # (ТЗ §20, §49) включается/выключается на уровне клуба, как и раньше.
    chat_enabled = db.Column(db.Boolean, nullable=False, default=False)

    # ДОБАВЛЕНО (2026-10, запрос пользователя): автозакрытие столов в
    # заданное время по часам компьютера KJ — см.
    # services/auto_close_service.py.
    auto_close_enabled = db.Column(db.Boolean, nullable=True)
    auto_close_time = db.Column(db.String(5), nullable=True)        # "07:00"
    auto_close_tz_offset = db.Column(db.Integer, nullable=True)     # минуты от UTC
    auto_close_last_date = db.Column(db.Date, nullable=True)        # когда уже сработало
    # Когда в последний раз закрыли вечер ("Закрыть все столы" вручную или
    # автоматически). Всё, что до этого, — прошлый вечер.
    evening_closed_at = db.Column(db.DateTime(timezone=True), nullable=True)

    # День, за который уже выключены дополнительные категории (в новый день выключаем заново).
    extra_categories_reset_day = db.Column(db.Date, nullable=True)

    # Перенос полей старой Venue (handlers/admin.py: venue_add_*/venue_show_details/
    # venue_contacts_list) — контактные данные клуба и число столов. В старой
    # SQLite были NOT NULL (заполнялись при создании venue пошаговой формой),
    # здесь — nullable, т.к. уже существующие клубы (созданы через CLI
    # manage.py add-club ещё до Admin App) этих данных не имеют, а бэкфилл
    # не входит в задачу блока "Управление клубами" (аудит Admin App, Block #1).
    city = db.Column(db.String(255), nullable=True)
    phone = db.Column(db.String(64), nullable=True)
    email = db.Column(db.String(255), nullable=True)

    # Кол-во столов клуба — в старой Venue было table_count, читалось только
    # для подписи к QR ("QR для N столов"), диапазон table_no нигде не
    # проверялся (см. комментарий в routes/guest.py::create_session). Здесь
    # то же самое: table_count используется ТОЛЬКО для генерации QR-кодов
    # по столам (Admin App), а не как ограничение на create_session — это
    # сознательно не переносимое сейчас поведение, см. план блока.
    table_count = db.Column(db.Integer, nullable=True)

    # 2026-09-17, запрос пользователя: сколько песен от одного стола может
    # одновременно стоять "в работе" (раньше это было единое для всех
    # клубов зашитое число MAX_ACTIVE_SONGS_PER_GUEST=2 в config.py,
    # проверяется в routes/guest.py при создании заказа — но оно СЧИТАЕТСЯ
    # НА ГОСТЯ, а не на стол, и его нельзя было поменять иначе как через
    # переменную окружения на сервере, без доступа к ней у самого клуба).
    # Здесь пока только поле для хранения — KJ теперь может задать своё
    # число прямо в настройках стола (см. routes/kj.py::table_settings),
    # рядом с table_count выше. Само переключение проверки лимита заказа
    # (routes/guest.py) с общего MAX_ACTIVE_SONGS_PER_GUEST на это поле,
    # да ещё и с пересчётом на весь стол (несколько гостей одного стола
    # вместе, см. TableGroup) — отдельный следующий шаг, сюда не входит.
    # None — значение ещё не задано явно, старое поведение (общий лимit)
    # продолжает действовать, пока KJ не сохранит здесь число.
    songs_per_table = db.Column(db.Integer, nullable=True)

    # ДОБАВЛЕНО (2026-09-24, запрос пользователя "нужно добавить варианты
    # очереди" — быстрый тумблер на вкладке "Столы" KJ Panel): режим
    # построения очереди для отображения на карточках KJ и номера очереди
    # у гостя — "manual" (как сейчас, порядок ведёт сам KJ) или
    # "sequential" (круговой обход столов по номерам, см. докстринг
    # services/table_board_service.py::QUEUE_MODE_SEQUENTIAL). Меняет
    # только отображение, не саму механику постановки песни в VirtualDJ.
    # server_default — чтобы у уже существующих клубов после миграции сразу
    # стояло "manual", то есть их поведение не менялось само по себе.
    queue_mode = db.Column(db.String(16), nullable=False, default="manual", server_default="manual")

    # ДОБАВЛЕНО (2026-09-25, баг: заказ со стола 3 обогнал в очереди уже
    # стоявшие заказы стола 16, т.к. круговой обход QUEUE_MODE_SEQUENTIAL
    # всегда стартовал с 1-го стола независимо от того, откуда реально
    # начался вечер) — "Начало очереди" на вкладке "Столы": номер стола, с
    # которого начинается круговой обход (см. докстринг
    # services/table_board_service.py::QUEUE_MODE_SEQUENTIAL). Задаётся
    # вручную KJ (Role 2), не выводится автоматически из данных заказов —
    # решение пользователя. None/не задано — обход по-прежнему начинается с
    # 1-го стола (то же поведение, что было до этой настройки).
    queue_start_table = db.Column(db.Integer, nullable=True)
    # ДОБАВЛЕНО (2026-10-13, баг "стол спел 2 песни — его следующие заказы
    # сразу встают в очередь, а должны после круга"): когда KJ последний раз
    # задал "Начало очереди". Спетые до этого момента песни на положение
    # круга не влияют (см. table_board_service._round_cursor).
    queue_round_since = db.Column(db.DateTime(timezone=True), nullable=True)
    # ДОБАВЛЕНО (2026-10-15, запрос пользователя "Показывать очередь гостям",
    # Вкл/Выкл): False — гости не видят живую очередь клуба (отдаётся пустой
    # список). Переключается KJ справа от "Активная очередь VirtualDJ".
    guest_queue_visible = db.Column(db.Boolean, nullable=False, default=True, server_default=db.true())
    group_approval_required = db.Column(db.Boolean, nullable=False, default=False, server_default=db.false())
    # Автовключение общего чата, когда 5 столов сделали по 2 заказа за вечер (настраивает KJ, по умолчанию выключено).
    chat_auto_enabled = db.Column(db.Boolean, nullable=False, default=False, server_default=db.false())
    # Сколько столов с 2 заказами за вечер нужно, чтобы чат включился сам (задаёт KJ, по умолчанию 5).
    chat_auto_tables = db.Column(db.Integer, nullable=False, default=5, server_default="5")
    # Плашка на экране входа (стол + Google), меняется в KJ (запрос 2026-10-27). None — текст по умолчанию.
    entry_notice = db.Column(db.Text, nullable=True)
    # Крейзи-предложение (запрос 2026-10-30): после скольких песен в очереди клуба гостям предлагают песню вне очереди. None — выключено.
    crazy_after_queue = db.Column(db.Integer, nullable=True)
    # Дежурные сообщения KJ гостям: JSON-список фраз.
    standard_messages = db.Column(db.Text, nullable=True)
    # ДОБАВЛЕНО (2026-12-02, запрос пользователя): какие блоки статистики показывать клубу (JSON-список ключей).
    stats_blocks = db.Column(db.Text, nullable=True)
    # ДОБАВЛЕНО (2026-12-07): не закрывать вечер, пока есть песни без категории (None = включено).
    block_close_uncategorized = db.Column(db.Boolean, nullable=True)

    # ДОБАВЛЕНО (2026-10-04, запрос пользователя "бот и приложение — два
    # отдельных инструмента, что в боте то и в приложении"): перенос
    # venues.vip_description из старой SQLite базы бота (handlers/kj.py::
    # vip_description_edit, кнопка "📝 Описание VIP (RU)") — свой текст
    # клуба про преимущества VIP-статуса. Показывается гостю на вкладке
    # VIP в Guest App поверх трёх фиксированных пунктов
    # (пополнение/кешбек/повтор песен), см. routes/guest.py::me и
    # guest-app App.jsx::VipPanel. Редактируется KJ в KJ Panel, вкладка
    # VIP (routes/kj.py::get_vip_settings/update_vip_settings). None —
    # ничего не добавлено клубом, гость видит только фиксированный текст.
    vip_description = db.Column(db.Text, nullable=True)
    # ДОБАВЛЕНО (2026-10-18): плашка "Внимание" перед первым заказом гостя — текст и вкл/выкл в панели KJ.
    first_order_banner_enabled = db.Column(db.Boolean, nullable=False, default=True, server_default=db.text("true"))
    first_order_banner_text = db.Column(db.Text, nullable=True)

    # Секрет для локального VDJ-моста (см. vdj/bridge_client.py). Backend
    # централизован (обычно в облаке), а VirtualDJ стоит локально на
    # компьютере KJ без доступа из интернета — мостик сам подключается
    # НАРУЖУ к Backend с этим токеном, поэтому не нужен проброс портов на
    # роутере клуба. Токен — не JWT, а простой статический секрет для
    # доверенного процесса (не для людей), генерируется через manage.py.
    bridge_token = db.Column(db.String(64), nullable=True, unique=True)

    # ДОБАВЛЕНО (2026-10-09, запрос пользователя): "Кешбек от клуба" — процент
    # с выручки каждого вечера, который клуб должен супер-админу. Вводит и
    # меняет только супер-админ. cashback_vip_only — считать только с VIP или
    # со всей выручки. Намеренно НЕ в to_dict() (его видят и гости/KJ).
    cashback_percent = db.Column(db.Numeric(5, 2), nullable=True)
    cashback_vip_only = db.Column(db.Boolean, nullable=False, default=False, server_default=db.false())

    kj_operators = db.relationship("KJOperator", back_populates="club")
    admin_users = db.relationship("AdminUser", back_populates="club")
    orders = db.relationship("Order", back_populates="club")
    transactions = db.relationship("Transaction", back_populates="club")

    def to_dict(self):
        return {
            "club_id": self.club_id,
            "name": self.name,
            "is_active": self.is_active,
            "chat_enabled": self.chat_enabled,
            "city": self.city,
            "phone": self.phone,
            "email": self.email,
            "table_count": self.table_count,
            "songs_per_table": self.songs_per_table,
            "queue_mode": self.queue_mode,
            "queue_start_table": self.queue_start_table,
            "vip_description": self.vip_description,
        }


class KJOperator(db.Model):
    """
    KJ, которому разрешён доступ к KJ Panel. Привязка telegram_user_id -> club_id
    — источник истины для авторизации (ТЗ п.24): Backend никогда не доверяет
    club_id, присланному от React, а всегда берёт его отсюда по идентификатору
    из подписанного токена.

    2026-09, запрос пользователя "доступ KJ Pro определяется Google-аккаунтом
    клуба": KJ физически меняются и переезжают между клубами/городами, а
    Telegram-привязка к конкретному человеку для этого неудобна — решение
    принято явно: один постоянный Google-аккаунт на клуб (не на человека)
    становится основным способом входа, Telegram (/kjpanel) остаётся
    запасным. Поэтому telegram_user_id стал nullable — запись может быть
    только с google_email, только с telegram_user_id, или с обоими сразу
    (см. services/kj_admin_service.assign_kj). google_sub — стабильный
    идентификатор Google-аккаунта, заполняется САМ при первом успешном входе
    (см. routes/kj.py::kj_google_login), сверяясь по email, который сюда
    заранее вписывает администратор клуба (Admin App) — в отличие от
    guest_accounts.google_sub, здесь привязку нельзя создать самим фактом
    входа с любой почты: ей должен предшествовать явный шаг администратора,
    иначе Google-вход давал бы доступ к управлению клубом кому попало.
    """

    __tablename__ = "kj_operators"

    id = db.Column(db.Integer, primary_key=True)
    telegram_user_id = db.Column(db.BigInteger, unique=True, nullable=True, index=True)
    google_sub = db.Column(db.String(255), unique=True, nullable=True, index=True)
    google_email = db.Column(db.String(255), unique=True, nullable=True, index=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False)
    display_name = db.Column(db.String(255))
    is_active = db.Column(db.Boolean, nullable=False, default=True)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)

    club = db.relationship("Club", back_populates="kj_operators")

    def to_dict(self):
        return {
            "id": self.id,
            "telegram_user_id": self.telegram_user_id,
            "google_email": self.google_email,
            "google_linked": self.google_sub is not None,
            "club_id": self.club_id,
            "display_name": self.display_name,
            "is_active": self.is_active,
        }


class AdminUser(db.Model):
    """
    Администратор клуба — новый Backend-эквивалент роли 1 (config.ROLE_ADMIN)
    из исходного бота. Там роль хранилась как users.role, привязка к клубу —
    users.venue_id (см. handlers/admin.py, bot.py:331-332). Здесь — отдельная
    таблица по образцу KJOperator: club_id — источник истины для авторизации,
    Backend никогда не доверяет club_id, присланному от Admin App (ТЗ п.24).

    is_super_admin соответствует единственному config.ADMIN_ID из исходной
    системы — это был не признак в БД, а жёстко заданный в переменных
    окружения Telegram ID с расширенными правами (например, только он мог
    назначать других администраторов — handlers/admin.py, гейт
    `from_user.id == config.ADMIN_ID`). Обычный администратор
    (is_super_admin=False) администрирует только свой клуб; супер-админ —
    не привязан областью действия к club_id (конкретные привилегии
    супер-админа реализуются по мере появления соответствующих эндпоинтов,
    здесь только сам признак).

    2026-09, запрос пользователя "нормальный вход через Google в админку":
    до этого единственным способом входа в Admin App была временная ссылка
    с токеном, которую нужно было каждый раз заново выпускать через
    manage.py admin-link (неудобно и требует доступа к серверу). По
    образцу KJOperator (см. его докстринг про "доступ KJ Pro определяется
    Google-аккаунтом клуба") добавлены google_sub/google_email и
    telegram_user_id стал nullable — запись может быть с любым из трёх
    идентификаторов или несколькими сразу. google_sub заполняется сам при
    первом успешном входе (routes/admin.py::admin_google_login), сверяясь
    по email, который заранее вписывается в google_email (сейчас — только
    через manage.py, т.к. управление другими админами из самого Admin App
    пока не реализовано, в отличие от google_email у KJ). Ссылка
    manage.py admin-link остаётся резервным способом входа, как и /kjpanel
    у KJ.
    """

    __tablename__ = "admin_users"

    id = db.Column(db.Integer, primary_key=True)
    telegram_user_id = db.Column(db.BigInteger, unique=True, nullable=True, index=True)
    google_sub = db.Column(db.String(255), unique=True, nullable=True, index=True)
    google_email = db.Column(db.String(255), unique=True, nullable=True, index=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False)
    display_name = db.Column(db.String(255))
    is_super_admin = db.Column(db.Boolean, nullable=False, default=False)
    is_active = db.Column(db.Boolean, nullable=False, default=True)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)

    club = db.relationship("Club", back_populates="admin_users")

    def to_dict(self):
        return {
            "id": self.id,
            "telegram_user_id": self.telegram_user_id,
            "google_email": self.google_email,
            "google_linked": self.google_sub is not None,
            "club_id": self.club_id,
            "display_name": self.display_name,
            "is_super_admin": self.is_super_admin,
            "is_active": self.is_active,
        }


class Order(db.Model):
    """
    Заказ песни в новом централизованном процессе (ТЗ п.31-32).
    Существует параллельно с таблицей orders в существующей SQLite БД —
    удаление/замена старой таблицы не производится (ТЗ п.8).
    """

    __tablename__ = "orders"

    id = db.Column(db.Integer, primary_key=True)

    # ВНИМАНИЕ: имя поля унаследовано от Telegram-этапа проекта. С Phase 4
    # (Guest App, routes/guest.py) сюда пишутся ДВА разных вида значений:
    # настоящий Telegram user_id (путь старого бота, /api/client/order) и
    # случайный guest_id анонимной веб-сессии (/api/guest/*, см.
    # routes/guest.py::_new_guest_id) — оба одинаково уникальны и
    # используются везде только как непрозрачный "чей это заказ", так что
    # делить колонку безопасно. Само переименование в guest_id и решение
    # по VIP-идентификации в Guest App (нужна персистентная кросс-девайсная
    # личность, не просто случайная сессия) — открытый вопрос, ТЗ §54,
    # сознательно не решается в этом шаге (см. отчёт по Phase 4, шаг 1).
    telegram_user_id = db.Column(db.BigInteger, nullable=False, index=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    table_no = db.Column(db.Integer, nullable=True)  # null = клиент без стола (ТЗ п.27)
    guest_type = db.Column(db.String(20), nullable=True)  # роль гостя на момент заказа: vip/client/no_table (новое ТЗ §10)

    song_title = db.Column(db.String(500), nullable=False)
    artist = db.Column(db.String(500), nullable=True)
    key = db.Column(db.SmallInteger, nullable=False, default=0)     # -2..+2, новое ТЗ §10
    tempo = db.Column(db.SmallInteger, nullable=False, default=0)   # -2..+2, новое ТЗ §10

    # Какая услуга/тариф выбрана при заказе (старая таблица services, 1:1
    # перенос — см. PHASE1_AUDIT_NOVAYA_ARKHITEKTURA.md). Нужна на completion,
    # чтобы знать актуальную цену для charge-at-completion (ТЗ §12) —
    # намеренно nullable=True на этом шаге: ни один HTTP-эндпоинт заказа пока
    # не принимает service_id (Guest App с выбором тарифа ещё не сделан),
    # колонка добавлена как подготовка данных, не как готовая интеграция.
    service_id = db.Column(db.Integer, db.ForeignKey("services.id"), nullable=True)

    status = db.Column(db.String(20), nullable=False, default=STATUS_PENDING, index=True)

    # Откуда взялся заказ — НЕ показывается в UI ни одного из приложений
    # (новое ТЗ §22, §35), нужно только для reconciliation и внутренней
    # диагностики (§34, §36).
    source = db.Column(db.String(20), nullable=False, default="guest")  # guest | manual | virtualdj

    # Через какой канал гость сделал заказ — telegram (настоящий Telegram-бот,
    # /api/client/order) | webapp (Guest App, /api/guest/order). Не путать с
    # source выше (это про "кто нажал" — гость/KJ вручную/сама VirtualDJ, а
    # channel — про "через какой интерфейс"). Нужен, чтобы отличать заказы, у
    # которых telegram_user_id — настоящий Telegram chat_id, от заказов, где
    # это поле хранит случайный guest_id анонимной веб-сессии (см. комментарий
    # у telegram_user_id выше, ТЗ §54) — иначе уведомление гостю через
    # Telegram Bot API молча уходит в никуда для веб-гостей. Раньше такого
    # различия не было вообще, оба пути было невозможно отличить друг от
    # друга по данным заказа.
    channel = db.Column(db.String(20), nullable=False, default="telegram")  # telegram | webapp

    vdj_item_id = db.Column(db.String(255), nullable=True)
    vdj_filepath = db.Column(db.Text, nullable=True)  # результат get_browsed_filepath — нужен для сопоставления с VirtualDJ History (новое ТЗ §37)
    error_message = db.Column(db.Text, nullable=True)
    # ДОБАВЛЕНО (2026-10): то, что гость написал при заказе, до того как KJ
    # исправил название на точное из VirtualDJ (см. vdj_service.rename_order /
    # link_order_to_vdj_item). NULL — название не менялось.
    guest_song_text = db.Column(db.String(1000), nullable=True)
    # ДОБАВЛЕНО (2026-10, приоритет песни за столом): 1 или 2 — занятое место
    # приоритета (песня встаёт первой или второй в очереди стола); NULL — нет.
    priority_slot = db.Column(db.SmallInteger, nullable=True)
    # Гость попросил приоритет и ждёт подтверждения KJ.
    priority_requested = db.Column(db.Boolean, nullable=False, default=False, server_default=db.false())
    # ДОБАВЛЕНО (2026-10, запрос пользователя): тональность, которую гость
    # выбрал при заказе (от -6 до +6, без нуля). NULL — тон не выбран.
    tone = db.Column(db.Integer, nullable=True)
    # ДОБАВЛЕНО (2026-10-09, запрос пользователя): ссылка YouTube, по которой
    # гость нашёл песню ("🔗 Ссылка"). KJ после "Принять" сразу её открывает.
    song_url = db.Column(db.String(500), nullable=True)
    # ДОБАВЛЕНО (2026-11): галочка «Караоке» при заказе по ссылке YouTube (по умолчанию выкл).
    is_karaoke = db.Column(db.Boolean, nullable=False, default=False, server_default=db.false())
    confirmed_by = db.Column(db.Integer, db.ForeignKey("kj_operators.id"), nullable=True)

    # automatic (по VirtualDJ History) | manual (KJ нажал вручную, fallback) — новое ТЗ §14
    completion_source = db.Column(db.String(20), nullable=True)

    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)
    confirmed_at = db.Column(db.DateTime(timezone=True), nullable=True)
    queued_at = db.Column(db.DateTime(timezone=True), nullable=True)
    playing_at = db.Column(db.DateTime(timezone=True), nullable=True)
    completed_at = db.Column(db.DateTime(timezone=True), nullable=True)
    rejected_at = db.Column(db.DateTime(timezone=True), nullable=True)

    # Смена категории, ожидающая ответа гостя (2026-10-18): KJ предложил другую
    # категорию, а гость ещё не нажал «Да». Пока pending_category_at не пуст,
    # старая категория (service_id) остаётся в силе.
    pending_service_id = db.Column(db.Integer, nullable=True)
    pending_category_at = db.Column(db.DateTime(timezone=True), nullable=True)
    # Песня уже рассчитана частичным закрытием стола (чек выписан, стол остался открыт).
    # Такие песни не попадают в следующий чек — см. table_close_service.close_sung_orders.
    settled_at = db.Column(db.DateTime(timezone=True), nullable=True)
    skip_round = db.Column(db.Boolean, nullable=False, default=False, server_default="false")

    club = db.relationship("Club", back_populates="orders")
    transactions = db.relationship("Transaction", back_populates="order")
    service = db.relationship("Service")

    __table_args__ = (
        db.Index("ix_orders_club_status", "club_id", "status"),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "telegram_user_id": self.telegram_user_id,
            "club_id": self.club_id,
            "table_no": self.table_no,
            "guest_type": self.guest_type,
            "song_title": self.song_title,
            "artist": self.artist,
            "key": self.key,
            "tempo": self.tempo,
            "service_id": self.service_id,
            "status": self.status,
            "source": self.source,
            "channel": self.channel,
            "vdj_item_id": self.vdj_item_id,
            "vdj_filepath": self.vdj_filepath,
            "error_message": self.error_message,
            "guest_song_text": self.guest_song_text,
            "priority_slot": self.priority_slot,
            "priority_requested": bool(self.priority_requested),
            "tone": self.tone,
            "song_url": self.song_url, "is_karaoke": bool(self.is_karaoke),
            "completion_source": self.completion_source,
            "created_at": self.created_at.isoformat() if self.created_at else None,
            "confirmed_at": self.confirmed_at.isoformat() if self.confirmed_at else None,
            "queued_at": self.queued_at.isoformat() if self.queued_at else None,
            "playing_at": self.playing_at.isoformat() if self.playing_at else None,
            "completed_at": self.completed_at.isoformat() if self.completed_at else None,
            "rejected_at": self.rejected_at.isoformat() if self.rejected_at else None,
            "pending_service_id": self.pending_service_id,
            "pending_category_at": self.pending_category_at.isoformat() if self.pending_category_at else None,
        }


class Service(db.Model):
    """
    Услуга/тариф, который гость выбирает при заказе (обычная песня,
    приоритет и т.п. — конкретный набор зависит от клуба). 1:1 перенос
    таблицы services из старой SQLite БД (venue_id -> club_id, остальные
    поля без изменений) — см. PHASE1_AUDIT_NOVAYA_ARKHITEKTURA.md.

    Пока не подключена ни к одному HTTP-эндпоинту (нет CRUD-роутов, Order.
    service_id nullable) — это подготовка данных под charge-at-completion
    (services/billing_service.py), а не готовая интеграция с Guest App.
    """

    __tablename__ = "services"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    name = db.Column(db.String(255), nullable=False)
    description = db.Column(db.Text, nullable=True)
    price = db.Column(db.Numeric(10, 2), nullable=False, default=0)
    is_free = db.Column(db.Boolean, nullable=False, default=False)
    # ДОБАВЛЕНО (2026-09-29, решение пользователя: категория "Bonus" должна
    # быть доступна только роли 2 (KJ) — гости не должны её видеть в списке
    # категорий и не должны иметь возможность заказать с ней песню, даже
    # напрямую указав её id в запросе). Общий флаг, а не привязка по имени
    # "BONUS": один раз выставленный на категории, он не слетает, даже если
    # KJ потом переименует эту категорию (см. миграцию
    # a47725a2b8ae_add_services_kj_only.py — она проставляет его на уже
    # существующих категориях с именем "BONUS" задним числом). KJ по-прежнему
    # может назначить такую категорию заказу сам (routes/kj.py — там
    # ограничений нет и не было) — под запрет попадает только выбор категории
    # самим гостем.
    kj_only = db.Column(db.Boolean, nullable=False, default=False)
    # KJ: "Временно убрать" — категория не показывается гостям (GET /api/guest/services),
    # пока галочка стоит. Сбрасывается сама при закрытии вечера (см. table_close_service.close_all_tables).
    temp_hidden = db.Column(db.Boolean, nullable=False, default=False)
    # ДОБАВЛЕНО (2026-11-04, запрос KJ): категория включена (гости её видят) или выключена (гости не видят).
    is_enabled = db.Column(db.Boolean, nullable=False, default=True, server_default=db.true())
    # Цвет текста категории в очереди и у гостя (например, "#2563eb"); пусто — цвет по умолчанию.
    color = db.Column(db.String(16), nullable=True)
    # Отсек в списке категорий: "main" — Основные, "extra" — Дополнительные.
    # Не зависит от названия: переименование категории не переносит её в другой отсек.
    section = db.Column(db.String(16), nullable=False, default="main", server_default="main")
    # Категория, которая подставляется при заказе по ссылке (только одна на клуб).
    link_default = db.Column(db.Boolean, nullable=False, default=False, server_default=db.text("false"))

    club = db.relationship("Club")

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "name": self.name,
            "description": self.description,
            "price": float(self.price) if self.price is not None else None,
            "is_free": self.is_free,
            "kj_only": self.kj_only,
            "temp_hidden": self.temp_hidden,
            "is_enabled": self.is_enabled,
            "color": self.color,
            "section": self.section,
            "link_default": self.link_default,
            "display_color": self.display_color(),
        }

    def display_color(self):
        # Цвет текста категории: свой (если KJ выбрал), иначе стандартный по названию, иначе из набора.
        if self.color:
            return self.color
        defaults = {"Караоке 35": "#2563eb", "Интернет 100": "#16a34a", "Крези": "#dc2626"}
        if self.name in defaults:
            return defaults[self.name]
        palette = ["#f59e0b", "#a855f7", "#0891b2", "#db2777", "#65a30d", "#ea580c"]
        return palette[(self.id or 0) % len(palette)]



class Song(db.Model):
    """
    Каталог песен клуба — 1:1 перенос таблицы songs из старой SQLite БД
    (venue_id -> club_id, поля без изменений). Наполняется ТОЛЬКО через CSV,
    загружаемый KJ/Admin (см. services/song_service.py::parse_csv_songs) —
    как и в старом коде, синхронизации с библиотекой VirtualDJ нет и не
    предполагается (аудит Role 3/4/5, п.1: старая система тоже не читала
    каталог из VDJ, только из ручного CSV).
    """

    __tablename__ = "songs"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    artist = db.Column(db.String(255), nullable=False, default="")
    title = db.Column(db.String(255), nullable=False)
    code = db.Column(db.String(64), nullable=True)

    club = db.relationship("Club")

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "artist": self.artist,
            "title": self.title,
            "code": self.code,
        }


class GuestAccount(db.Model):
    """
    Постоянный профиль гостя Guest App (ТЗ п.45, аудит "Постоянная
    идентификация гостя"). До этого шага у Guest App не было ничего
    постоянного для обычного (не-VIP) гостя — guest_id (см. комментарий у
    Order.telegram_user_id) был случайным номером сессии, живущим только в
    localStorage одного браузера максимум GUEST_JWT_TTL_SECONDS. Утверждённое
    решение: постоянная личность появляется, когда гость добровольно
    привязывает Google-аккаунт — см. routes/guest.py::link_google.

    Здесь НЕ создаётся новый guest_id — telegram_user_id этой записи ВСЕГДА
    равен guest_id той сессии, в которой произошла привязка (если для этого
    google_sub ещё нет записи в этом клубе). Поэтому все заказы/избранное/
    транзакции, уже накопленные гостем до привязки под этим guest_id,
    остаются доступны без единой миграции строк — они и так уже на нём
    записаны, см. docstring link_google.

    club_id — своя запись на каждый клуб, как и у VipClient (один и тот же
    Google-аккаунт в разных клубах — разные постоянные номера, по аналогии
    с уже принятым в проекте club-scoping для VIP).
    """

    __tablename__ = "guest_accounts"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    telegram_user_id = db.Column(db.BigInteger, nullable=False, index=True)
    google_sub = db.Column(db.String(255), nullable=False, index=True)
    email = db.Column(db.String(255), nullable=True)

    # Имя, которое гость сам себе задаёт (запрос пользователя 2026-09,
    # "самопереименование гостя") — видно KJ в списке гостей и в карточке
    # гостя (см. services/guest_directory_service.py), задаётся/меняется
    # через PUT /api/guest/profile/name (routes/guest.py::set_display_name).
    # Живёт на постоянном профиле, а не в токене/сессии — доступно только
    # ПОСЛЕ входа через Google, как и email выше; можно менять сколько
    # угодно раз, это не разовая настройка при активации.
    display_name = db.Column(db.String(60), nullable=True)

    # Фото гостя (запрос пользователя 2026-10-01, "не видно имя... давай
    # сделаем возможным загрузить фото клиента", вкладка VIP-клиенты KJ
    # Panel) — необязательное, KJ может не загружать. Хранится прямо строкой
    # data:image/...;base64,... (см. routes/kj.py::upload_guest_photo) —
    # для масштаба одного караоке-клуба (десятки VIP, не тысячи) отдельное
    # файловое хранилище было бы лишней инфраструктурой; фронтенд уменьшает
    # фото перед отправкой, сервер дополнительно ограничивает размер строки.
    photo_data_url = db.Column(db.Text, nullable=True)
    trusted = db.Column(db.Boolean, nullable=False, default=False, server_default=db.false())

    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)

    club = db.relationship("Club")

    __table_args__ = (
        db.UniqueConstraint("club_id", "telegram_user_id", name="uq_guest_accounts_club_user"),
        db.UniqueConstraint("club_id", "google_sub", name="uq_guest_accounts_club_google_sub"),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "telegram_user_id": self.telegram_user_id,
            "email": self.email,
            "display_name": self.display_name,
            "photo_data_url": self.photo_data_url,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class VipClient(db.Model):
    """
    VIP-счёт гостя в конкретном клубе (баланс + процент кэшбэка). 1:1
    перенос vip_clients из старой SQLite БД. Там был композитный
    PRIMARY KEY (user_id, venue_id) — здесь суррогатный id + обычный
    unique-констрейнт на (club_id, telegram_user_id), чтобы не тащить
    составные внешние ключи в Transaction и другие таблицы.

    Списание/кэшбэк НЕ производятся напрямую через update — см.
    services/billing_service.py::charge_at_completion, которая делает это
    вместе с записью Transaction с idempotency_key в одной транзакции БД.

    ТЗ п.45: VIP — не отдельная личность, а надстройка над уже существующим
    постоянным профилем гостя (см. GuestAccount выше). telegram_user_id
    здесь ВСЕГДА должен совпадать с telegram_user_id какой-то существующей
    записи GuestAccount этого же клуба — это не проверяется на уровне БД
    (составные внешние ключи по (club_id, telegram_user_id) сюда не
    заводились нигде в проекте и раньше), а гарантируется на уровне
    services/vip_service.py: VIP выдаётся только через одобрение заявки, а
    заявку можно подать только уже имея GuestAccount (см.
    routes/guest.py::request_vip). Прежний механизм — секретный
    access_code, который гость "гасил" на новом устройстве вместо входа
    через Google — удалён по решению п.45: постоянная личность теперь
    всегда обеспечивается GuestAccount, отдельный код избыточен и создавал
    свою собственную (более слабую) поверхность для атаки.
    """

    __tablename__ = "vip_clients"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    telegram_user_id = db.Column(db.BigInteger, nullable=False, index=True)
    balance = db.Column(db.Numeric(10, 2), nullable=False, default=0)
    cashback_percent = db.Column(db.Numeric(5, 2), nullable=False, default=0)
    added_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)

    club = db.relationship("Club")

    __table_args__ = (
        db.UniqueConstraint("club_id", "telegram_user_id", name="uq_vip_clients_club_user"),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "telegram_user_id": self.telegram_user_id,
            "balance": float(self.balance) if self.balance is not None else None,
            "cashback_percent": float(self.cashback_percent) if self.cashback_percent is not None else None,
            "added_at": self.added_at.isoformat() if self.added_at else None,
        }


STATUS_VIP_REQUEST_PENDING = "pending"
STATUS_VIP_REQUEST_APPROVED = "approved"
STATUS_VIP_REQUEST_REJECTED = "rejected"


class VipRequest(db.Model):
    """
    Заявка гостя на VIP-статус (1:1 перенос requests/request_type='vip' из
    старой SQLite БД, см. отчёт по Role 3/4/5, п.8А). Одобряет KJ клуба —
    как и в старом боте, здесь нет отдельного механизма для Admin
    (Admin App пока не трогаем на этом шаге).
    """

    __tablename__ = "vip_requests"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    telegram_user_id = db.Column(db.BigInteger, nullable=False, index=True)
    table_no = db.Column(db.Integer, nullable=True)
    status = db.Column(db.String(20), nullable=False, default=STATUS_VIP_REQUEST_PENDING, index=True)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)
    decided_at = db.Column(db.DateTime(timezone=True), nullable=True)
    decided_by = db.Column(db.Integer, db.ForeignKey("kj_operators.id"), nullable=True)

    club = db.relationship("Club")

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "telegram_user_id": self.telegram_user_id,
            "table_no": self.table_no,
            "status": self.status,
            "created_at": self.created_at.isoformat() if self.created_at else None,
            "decided_at": self.decided_at.isoformat() if self.decided_at else None,
        }


class Favorite(db.Model):
    """
    Избранная песня гостя (1:1 перенос favorites из старой SQLite БД, см.
    отчёт по Role 3/4/5, п.3) — с одним сознательным упрощением: старая
    таблица ссылалась на локальный каталог songs(song_id), которого в
    новой архитектуре пока нет (поиск по каталогу — отдельный, ещё не
    сделанный шаг, см. отчёт). Поэтому здесь песня хранится как есть
    (song_title/artist), без FK на каталог — функционально то же самое
    избранное, без внешней зависимости от ещё не реализованного поиска.
    """

    __tablename__ = "favorites"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    telegram_user_id = db.Column(db.BigInteger, nullable=False, index=True)
    song_title = db.Column(db.String(500), nullable=False)
    artist = db.Column(db.String(500), nullable=True)
    service_id = db.Column(db.Integer, db.ForeignKey("services.id"), nullable=True)
    added_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)

    club = db.relationship("Club")
    service = db.relationship("Service")

    __table_args__ = (
        db.Index("ix_favorites_club_user", "club_id", "telegram_user_id"),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "telegram_user_id": self.telegram_user_id,
            "song_title": self.song_title,
            "artist": self.artist,
            "service_id": self.service_id,
            "added_at": self.added_at.isoformat() if self.added_at else None,
        }


# --- Типы финансовых операций (новое ТЗ §12) ---
TX_TYPE_ORDER_PAYMENT = "order_payment"  # списание VIP-баланса при завершении песни
TX_TYPE_CASHBACK = "cashback"            # начисление кэшбэка после списания
TX_TYPE_TOPUP = "topup"                  # пополнение VIP-баланса (KJ/админ)
TX_TYPE_REFUND = "order_refund"          # возврат при отмене/замене песни

# Ручная корректировка баланса VIP-клиента со стороны KJ (старое: кнопки
# "➕ Начислить"/"➖ Списать"/"🔄 Установить" в карточке клиента,
# handlers/kj.py:2133-2227 — гость просит пополнение УСТНО, в баре, это не
# цифровой диалог гость↔KJ через приложение). В старом коде это действие НЕ
# писало вообще ничего в transactions/event_log (см. аудит-отчёт по
# VIP-пополнению, найденный баг №7) — здесь это исправлено: каждое ручное
# начисление/списание обязательно создаёт строку Transaction. Начисление
# использует уже существующий TX_TYPE_TOPUP; списание — отдельный тип, чтобы
# в отчётности не путать "KJ списал вручную" с "оплата заказа"/"возврат".
TX_TYPE_MANUAL_DEBIT = "manual_debit"    # ручное списание VIP-баланса (KJ)

ALL_TX_TYPES = (
    TX_TYPE_ORDER_PAYMENT,
    TX_TYPE_CASHBACK,
    TX_TYPE_TOPUP,
    TX_TYPE_REFUND,
    TX_TYPE_MANUAL_DEBIT,
)


class Transaction(db.Model):
    """
    Финансовая операция по VIP-счёту. Аналог таблицы transactions в старой
    SQLite БД (venue_id/user_id/order_id/amount/type/description), но с
    добавленной колонкой idempotency_key.

    Причина добавления: новое мастер-ТЗ переносит списание с "при создании
    заказа" на "при завершении песни" (ТЗ §12), а завершение определяется
    в первую очередь по VirtualDJ History (ТЗ §37-38) — источнику, который
    может прислать одно и то же событие повторно (переподключение моста,
    повторный опрос истории). Старый бот защищался от двойного возврата
    запросом "уже есть строка transactions с order_id+type=order_refund?"
    перед вставкой (см. database.py::refund_vip_for_order) — рабочий, но
    гоняющий состояние гонки (read-then-write) способ. idempotency_key с
    уникальным индексом в БД делает то же самое атомарно на уровне
    констрейнта: вызывающий код формирует ключ детерминированно от события
    (например, f"completion:{order_id}" для списания или
    f"cashback:{order_id}" для кэшбэка), и вторая попытка вставить ту же
    операцию упадёт на уникальном индексе, а не проскочит из-за гонки.
    """

    __tablename__ = "transactions"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)

    # См. комментарий у Order.telegram_user_id — идентификация гостя будет
    # пересмотрена отдельным шагом (Guest App, ТЗ §54); здесь то же поле по
    # той же причине, без переименования сейчас.
    telegram_user_id = db.Column(db.BigInteger, nullable=False, index=True)

    order_id = db.Column(db.Integer, db.ForeignKey("orders.id"), nullable=True, index=True)

    # NUMERIC, а не REAL/FLOAT (как было в старой SQLite-таблице) — деньги не
    # должны накапливать ошибку двоичного округления при повторных
    # списаниях/кэшбэках. Инженерное решение в рамках уже данного разрешения
    # принимать такие решения самостоятельно; при необходимости можно
    # свернуть обратно к REAL для точного паритета со старой схемой.
    amount = db.Column(db.Numeric(10, 2), nullable=False)

    type = db.Column(db.String(20), nullable=False, index=True)
    description = db.Column(db.Text, nullable=True)

    idempotency_key = db.Column(db.String(255), nullable=False, unique=True)

    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False, index=True)

    club = db.relationship("Club", back_populates="transactions")
    order = db.relationship("Order", back_populates="transactions")

    __table_args__ = (
        db.Index("ix_transactions_club_user", "club_id", "telegram_user_id"),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "telegram_user_id": self.telegram_user_id,
            "order_id": self.order_id,
            "amount": float(self.amount) if self.amount is not None else None,
            "type": self.type,
            "description": self.description,
            "idempotency_key": self.idempotency_key,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class ChatMessage(db.Model):
    """
    Сообщение в чате гость↔KJ (ТЗ §20, §49; включается флагом
    Club.chat_enabled). Смысловой аналог старой chat_messages
    (venue_id/from_user_id/to_user_id/message_text/table_number/is_read),
    но без строгого to_user_id: направление хранится явно (from_guest),
    а адресат подразумевается — "любой KJ клуба" при from_guest=True (в
    старом боте отвечал тот KJ, кто первым нажал «Ответить», а не заранее
    назначенный), и конкретный гость по telegram_user_id при
    from_guest=False. telegram_user_id здесь всегда обозначает ГОСТЯ,
    независимо от того, кто автор сообщения — так переписка одного гостя
    достаётся одним запросом с обеих сторон.
    """

    __tablename__ = "chat_messages"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    telegram_user_id = db.Column(db.BigInteger, nullable=False, index=True)
    table_no = db.Column(db.Integer, nullable=True)
    from_guest = db.Column(db.Boolean, nullable=False)
    message_text = db.Column(db.Text, nullable=False)
    image_data_url = db.Column(db.Text, nullable=True)
    # ДОБАВЛЕНО (запрос пользователя 2026-10-01, "в заказе через скриншот
    # тоже нужен выбор категории") — тот же тариф (Service), что гость
    # выбирает в обычной форме заказа; нужен, чтобы KJ видел, на какую
    # категорию рассчитывать заказ, даже когда заказ пока только в виде
    # скриншота в переписке, а не настоящего Order.
    service_id = db.Column(db.Integer, db.ForeignKey("services.id"), nullable=True)
    is_read = db.Column(db.Boolean, nullable=False, default=False)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)

    club = db.relationship("Club")
    service = db.relationship("Service")

    __table_args__ = (
        db.Index("ix_chat_messages_club_user", "club_id", "telegram_user_id"),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "telegram_user_id": self.telegram_user_id,
            # ДОБАВЛЕНО (2026-10): тот же номер гостя строкой. Номера гостей
            # Guest App — до 62 бит (routes/guest.py::_new_guest_id), а
            # JavaScript в браузере точно хранит числа только до 2^53, так что
            # числовое поле выше в KJ Panel округлялось и ответ KJ уходил
            # "не тому" гостю. Фронтенд должен пользоваться этим полем.
            "guest_id": str(self.telegram_user_id),
            "table_no": self.table_no,
            "from_guest": self.from_guest,
            "message_text": self.message_text,
            "image_data_url": self.image_data_url,
            "service_id": self.service_id,
            "service_name": self.service.name if self.service else None,
            "is_read": self.is_read,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }

class AdminKjMessage(db.Model):
    """
    Переписка администрации с диджеем клуба (запрос пользователя 2026-10-03:
    "в админке есть панель управления KJ... надо добавить возможность
    отправки сообщения KJ... сообщения приходят KJ в его панель сообщений,
    но по умолчанию сверху и в приоритете" + "режим переписки — да, висит
    пока не откроет — да"). Отдельная от ChatMessage (гость↔KJ) переписка —
    здесь нет конкретного гостя, только один общий тред клуба: "администрация"
    (любой админ, видящий этот клуб, см. club_service._resolve_visible_club)
    ↔ "любой активный KJ этого клуба" — тот же принцип "общего ящика клуба",
    что и у ChatMessage (см. её докстринг про ответ "первого, кто взял
    трубку"), а не отдельный тред на каждого KJ-оператора.

    is_read_by_kj/is_read_by_admin — отдельные флаги прочтения для каждой
    стороны (а не общий is_read, как у ChatMessage, где читатель всегда
    однозначен по from_guest): обе стороны могут прочитать входящие в разное
    время, и KJ Panel должна подсвечивать именно "непрочитанные ОТ
    администрации" (from_admin=True, is_read_by_kj=False) сверху экрана
    "Сообщения", как попросил пользователь.
    """

    __tablename__ = "admin_kj_messages"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    from_admin = db.Column(db.Boolean, nullable=False)
    message_text = db.Column(db.Text, nullable=False)
    is_read_by_kj = db.Column(db.Boolean, nullable=False, default=False)
    is_read_by_admin = db.Column(db.Boolean, nullable=False, default=False)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)

    club = db.relationship("Club")

    __table_args__ = (
        db.Index("ix_admin_kj_messages_club_created", "club_id", "created_at"),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "from_admin": self.from_admin,
            "message_text": self.message_text,
            "is_read_by_kj": self.is_read_by_kj,
            "is_read_by_admin": self.is_read_by_admin,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


# --- Групповой стол (старое: database.py::table_groups/table_join_requests,
# аудит "Групповой стол/Присоединение/Управление группой", утверждённая
# пользователем спецификация — вариант А, полноценный шлюз). Три отдельные
# таблицы вместо одного поля users.table_number из старой схемы: в новой
# архитектуре нет постоянной таблицы "пользователь", поэтому членство нужно
# хранить явно, а не выводить из побочного поля аккаунта. ---

STATUS_TABLE_JOIN_PENDING = "pending"
STATUS_TABLE_JOIN_APPROVED = "approved"
STATUS_TABLE_JOIN_REJECTED = "rejected"


class TableGroup(db.Model):
    """
    Групповой стол — старое: table_groups (database.py:191-200,
    venue_id/table_number/admin_user_id, PK по venue_id+table_number).
    Существование строки означает "стол занят, у него есть админ" — ровно
    как в старом коде (get_table_admin_user_id возвращал NULL <=> стола нет).
    """

    __tablename__ = "table_groups"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    table_no = db.Column(db.Integer, nullable=False)
    admin_guest_id = db.Column(db.BigInteger, nullable=False)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)

    club = db.relationship("Club")

    __table_args__ = (
        db.UniqueConstraint("club_id", "table_no", name="uq_table_groups_club_table"),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "table_no": self.table_no,
            # Строкой, а не числом: guest_id — случайные 62-битные значения
            # (см. routes/guest.py::_new_guest_id), которые превышают
            # Number.MAX_SAFE_INTEGER (2^53-1) в JS. JSON.parse в браузере
            # молча округляет такие числа, из-за чего именно ЭТОТ id,
            # отправленный обратно на сервер (например, в URL кика/передачи
            # прав), переставал совпадать с настоящим значением в БД — живой
            # баг, найденный в Playwright UI-тесте (404 NOT_A_MEMBER при
            # кике). Гость видит просто "Гость <id>" в UI, арифметика над
            # значением нигде не нужна — строка ничего не ломает.
            "admin_guest_id": str(self.admin_guest_id),
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class TableGroupMember(db.Model):
    """
    Членство в групповом столе — старое: неявно, users.table_number ==
    table_number (database.py:37-49, 515-523 get_table_users). Здесь
    отдельная таблица, потому что у Guest App нет постоянного аккаунта, из
    поля которого можно было бы вывести членство — присутствие строки here
    и есть единственный источник истины "этот guest_id сейчас в этой
    группе". Удаление строки = уход/кик, не флаг is_active.
    """

    __tablename__ = "table_group_members"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    table_no = db.Column(db.Integer, nullable=False)
    guest_id = db.Column(db.BigInteger, nullable=False)
    joined_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)

    club = db.relationship("Club")

    __table_args__ = (
        db.UniqueConstraint("club_id", "table_no", "guest_id", name="uq_table_group_members_unique"),
        db.Index("ix_table_group_members_lookup", "club_id", "table_no"),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "table_no": self.table_no,
            # Строкой — см. комментарий у TableGroup.to_dict() выше (потеря
            # точности больших int в JS JSON.parse).
            "guest_id": str(self.guest_id),
            "joined_at": self.joined_at.isoformat() if self.joined_at else None,
        }


class TableJoinRequest(db.Model):
    """
    Заявка на присоединение к занятому групповому столу — старое:
    table_join_requests (database.py:203-213). Тот же паттерн статусов, что
    и у VipRequest выше (STATUS_VIP_REQUEST_*), с тем же смыслом pending/
    approved/rejected.
    """

    __tablename__ = "table_join_requests"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    table_no = db.Column(db.Integer, nullable=False)
    guest_id = db.Column(db.BigInteger, nullable=False)
    status = db.Column(db.String(20), nullable=False, default=STATUS_TABLE_JOIN_PENDING, index=True)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)
    decided_at = db.Column(db.DateTime(timezone=True), nullable=True)

    club = db.relationship("Club")

    __table_args__ = (
        db.Index("ix_table_join_requests_lookup", "club_id", "table_no", "status"),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "table_no": self.table_no,
            # Строкой — см. комментарий у TableGroup.to_dict() выше (потеря
            # точности больших int в JS JSON.parse).
            "guest_id": str(self.guest_id),
            "status": self.status,
            "created_at": self.created_at.isoformat() if self.created_at else None,
            "decided_at": self.decided_at.isoformat() if self.decided_at else None,
        }


STATUS_ORDER_CHANGE_PENDING = "pending"
STATUS_ORDER_CHANGE_APPROVED = "approved"
STATUS_ORDER_CHANGE_REJECTED = "rejected"

ORDER_CHANGE_KIND_CANCEL = "cancel"
ORDER_CHANGE_KIND_REPLACE = "replace"


class OrderChangeRequest(db.Model):
    """
    ДОБАВЛЕНО 2026-09-20 — решение пользователя по итогам жалобы "нет
    возможности удалить / заменить / сменить категорию" в "Мои заказы":
    самостоятельная отмена гостем заказа (services/vdj_service.py::
    cancel_order_by_guest) и замена песни (::replace_order), которые до
    этого шага применялись НЕМЕДЛЕННО и безусловно, потребовали одобрения
    KJ — точная формулировка решения: "Гость Удалить или заменить может
    только с согласия роли 2 — об этом роли 2 должно прийти уведомление о
    замене или удалении... песни" (Нужно одобрение KJ: запрос →
    Одобрить/Отклонить).

    С этого шага действие гостя (кнопки "❌ Отменить заказ"/"🔁 Заменить
    песню" в Guest App) создаёт только строку в этой таблице — реальное
    изменение самого Order происходит только когда KJ нажимает "Одобрить"
    (services/vdj_service.py::approve_order_change_request). При
    "Отклонить" (или если KJ проигнорировал заявку) заказ остаётся как был.

    Тот же паттерн pending/approved/rejected + decided_by, что и у
    VipRequest/TableJoinRequest выше в этом файле — разница только в том,
    что заявка здесь привязана к конкретному Order, а не к гостю вообще.

    kind:
        "cancel"  — new_song_title/new_artist/new_service_id не используются
                    (остаются NULL), одобрение просто переводит заказ в
                    STATUS_REJECTED (как раньше делала immediate-версия).
        "replace" — new_song_title обязателен, new_artist/new_service_id
                    опциональны (та же форма данных, что раньше принимал
                    сразу сам replace_order) — одобрение переносит их на сам
                    Order без изменения его статуса.

    Намеренно НЕ ограничиваем одной активной заявкой на заказ через UNIQUE-
    индекс на уровне БД (в отличие от, например, vip_clients выше) — эта же
    проверка ("уже есть необработанная заявка по этому заказу") сделана в
    сервисном слое (get_pending_change_request), потому что там же нужно
    вернуть гостю понятный код ответа ("already_pending"), а не голую
    ошибку целостности БД.
    """

    __tablename__ = "order_change_requests"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    order_id = db.Column(db.Integer, db.ForeignKey("orders.id"), nullable=False, index=True)
    guest_id = db.Column(db.BigInteger, nullable=False, index=True)

    kind = db.Column(db.String(20), nullable=False)  # cancel | replace

    # Только для kind == "replace" — предложенные новые значения,
    # применяются к заказу только при одобрении (см. докстринг выше).
    new_song_title = db.Column(db.String(500), nullable=True)
    new_artist = db.Column(db.String(500), nullable=True)
    new_service_id = db.Column(db.Integer, db.ForeignKey("services.id"), nullable=True)
    # Песня, которая была в заказе в момент заявки (для уведомления гостя «было → стало»).
    old_song_title = db.Column(db.String(500), nullable=True)
    old_artist = db.Column(db.String(500), nullable=True)

    status = db.Column(db.String(20), nullable=False, default=STATUS_ORDER_CHANGE_PENDING, index=True)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)
    decided_at = db.Column(db.DateTime(timezone=True), nullable=True)
    decided_by = db.Column(db.Integer, db.ForeignKey("kj_operators.id"), nullable=True)

    club = db.relationship("Club")
    order = db.relationship("Order")

    __table_args__ = (
        db.Index("ix_order_change_requests_lookup", "club_id", "status"),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "order_id": self.order_id,
            # Строкой — см. комментарий у TableGroup.to_dict() выше.
            "guest_id": str(self.guest_id),
            "kind": self.kind,
            "new_song_title": self.new_song_title,
            "new_artist": self.new_artist,
            "new_service_id": self.new_service_id,
            "status": self.status,
            "created_at": self.created_at.isoformat() if self.created_at else None,
            "decided_at": self.decided_at.isoformat() if self.decided_at else None,
        }


STATUS_TABLE_CLOSE_PENDING = "pending"
STATUS_TABLE_CLOSE_APPROVED = "approved"
STATUS_TABLE_CLOSE_REJECTED = "rejected"


class TableCloseRequest(db.Model):
    """
    Запрос гостя-админа группового стола на закрытие стола (запрос
    пользователя 2026-09-27) — инициатива у гостя (кнопка в Guest App),
    подтверждение у KJ (роль 2) в KJ Panel. Это НЕ то же самое, что уже
    существующий guest_status_service.close_table (KJ вручную снимает со
    стола ОДНОГО гостя из его карточки и намеренно не трогает TableGroup,
    см. докстринг там, — рассчитан на случай "гость сбежал/заблокирован",
    а не на штатное завершение сессии всей компанией).

    Подтверждение здесь (services/table_close_service.py::approve_request)
    ОБЯЗАТЕЛЬНО удаляет TableGroup/TableGroupMember/TableJoinRequest этого
    стола — именно это и чинит фактическое зависание "первый гость навсегда
    админ стола": TableGroup не имеет самостоятельного истечения (см. его
    докстринг), единственный официальный путь освободить стол — теперь этот
    запрос, а не ручная правка базы.

    receipt_json/member_guest_ids замораживаются в момент approve — после
    него сами Order (частично)/TableGroup/TableGroupMember уже
    изменены/удалены следующей компанией, поэтому это единственное место,
    где потом взять "кому показать чек" и "что в чеке" (см. routes/
    guest.py::me — оттуда чек и раздаётся поллингом: у Guest App нет
    WebSocket-подключения, см. докстринг sockets.py::emit_chat_message).
    hide_receipt — чекбокс KJ на экране подтверждения ("Не показывать
    чек"): чек всё равно считается и сохраняется для истории, просто не
    отдаётся гостям.
    """

    __tablename__ = "table_close_requests"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    table_no = db.Column(db.Integer, nullable=False)
    requested_by_guest_id = db.Column(db.BigInteger, nullable=False)
    status = db.Column(db.String(20), nullable=False, default=STATUS_TABLE_CLOSE_PENDING, index=True)
    hide_receipt = db.Column(db.Boolean, nullable=False, default=False)
    # Снимок guest_id всех участников на момент approve — строками (см.
    # комментарий у TableGroup.to_dict() про потерю точности больших int в
    # JSON/JS), иначе после удаления TableGroupMember некому будет сказать,
    # кому раздавать чек.
    member_guest_ids = db.Column(db.JSON, nullable=True)
    receipt_json = db.Column(db.JSON, nullable=True)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)
    decided_at = db.Column(db.DateTime(timezone=True), nullable=True)
    decided_by = db.Column(db.Integer, db.ForeignKey("kj_operators.id"), nullable=True)

    club = db.relationship("Club")

    __table_args__ = (
        db.Index("ix_table_close_requests_lookup", "club_id", "status"),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "table_no": self.table_no,
            "requested_by_guest_id": str(self.requested_by_guest_id),
            "status": self.status,
            "hide_receipt": self.hide_receipt,
            "receipt": self.receipt_json,
            "created_at": self.created_at.isoformat() if self.created_at else None,
            "decided_at": self.decided_at.isoformat() if self.decided_at else None,
        }


class GuestStatus(db.Model):
    """
    Живой статус гостя, который KJ управляет из карточки гостя в KJ Panel
    (запрос пользователя 2026-09: список гостей VIP/Простой/Без стола,
    карточка гостя, блокировка, снятие со стола). Одна строка на (club_id,
    telegram_user_id) — создаётся лениво, при первом действии KJ над этим
    гостем (block/unblock/remove-table) или при первом выборе стола этим
    гостем (см. guest_account_service.link_google), до этого гость просто
    не имеет строки, и это эквивалентно "не заблокирован, стол — как в
    токене".

    Это ЕДИНСТВЕННЫЙ источник истины про текущий стол и блокировку —
    именно то "ОБЯЗАТЕЛЬНО нужно добавить" из комментария в auth.py::
    require_guest про появление функции "закрыть стол": require_guest
    теперь на каждый запрос живьём проверяет эту таблицу и, если строка
    есть, ПОДМЕНЯЕТ table_no из JWT на актуальный (или отказывает вовсе,
    если is_blocked) — так что "снять со стола"/"заблокировать" из KJ
    Panel действуют сразу на следующем же запросе гостя, а не только после
    истечения токена.

    table_no здесь МОЖЕТ быть null при is_blocked=False — это просто
    означает "гость выбрал стол №N, потом ушёл/выбрал другой" в обычном
    ходе дел; отдельного отличия от "KJ принудительно снял со стола" не
    делается, потому что для гостя (и для require_guest) результат
    одинаковый в обоих случаях — стола сейчас нет.
    """

    __tablename__ = "guest_statuses"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    telegram_user_id = db.Column(db.BigInteger, nullable=False, index=True)
    table_no = db.Column(db.Integer, nullable=True)
    is_blocked = db.Column(db.Boolean, nullable=False, default=False)
    trusted = db.Column(db.Boolean, nullable=False, default=False, server_default=db.false())
    blocked_at = db.Column(db.DateTime(timezone=True), nullable=True)
    blocked_by = db.Column(db.Integer, db.ForeignKey("kj_operators.id"), nullable=True)
    # Когда админ стола снял гостя со стола (кнопка "Снять со стола"). Нужно,
    # чтобы при следующем входе гость увидел плашку "Вы сняты со стола".
    # Сбрасывается, как только гость снова выбрал стол.
    table_removed_at = db.Column(db.DateTime(timezone=True), nullable=True)
    updated_at = db.Column(db.DateTime(timezone=True), default=utcnow, onupdate=utcnow, nullable=False)

    club = db.relationship("Club")

    __table_args__ = (
        db.UniqueConstraint("club_id", "telegram_user_id", name="uq_guest_statuses_club_user"),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "guest_id": str(self.telegram_user_id),
            "table_no": self.table_no,
            "is_blocked": self.is_blocked,
            "blocked_at": self.blocked_at.isoformat() if self.blocked_at else None,
            "updated_at": self.updated_at.isoformat() if self.updated_at else None,
        }


STATUS_VIP_TOPUP_PENDING = "pending"
STATUS_VIP_TOPUP_RESOLVED = "resolved"


class VipTopupRequest(db.Model):
    """
    Запрос VIP-гостя к KJ "хочу пополнить баланс" (запрос пользователя
    2026-09-30) — сам перевод денег этот запрос не делает: KJ, получив его,
    берёт у гостя наличные/карту лично и вводит сумму через уже
    существующие кнопки VIP-клиента в KJ Panel (см. routes/kj.py::
    topup_vip_balance, services/vip_service.py::topup_balance — тот же
    самый способ, каким KJ и раньше пополнял баланс "гость попросил устно
    в баре"). Эта заявка — только уведомление, чтобы гостю не приходилось
    подходить/кричать через зал: одна незакрытая заявка на гостя в клубе
    (повторное нажатие, пока прошлая не обработана, возвращает ту же самую,
    без дублей — тот же паттерн, что и TableCloseRequest.request_close).
    """

    __tablename__ = "vip_topup_requests"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    telegram_user_id = db.Column(db.BigInteger, nullable=False, index=True)
    status = db.Column(db.String(20), nullable=False, default=STATUS_VIP_TOPUP_PENDING, index=True)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)
    decided_at = db.Column(db.DateTime(timezone=True), nullable=True)
    decided_by = db.Column(db.Integer, db.ForeignKey("kj_operators.id"), nullable=True)

    club = db.relationship("Club")

    __table_args__ = (
        db.Index("ix_vip_topup_requests_lookup", "club_id", "status"),
    )

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "guest_id": str(self.telegram_user_id),
            "status": self.status,
            "created_at": self.created_at.isoformat() if self.created_at else None,
            "decided_at": self.decided_at.isoformat() if self.decided_at else None,
        }


class NewSong(db.Model):
    """
    ДОБАВЛЕНО (2026-10, запрос пользователя): "Новинки" — песни, которые KJ
    отметил галочкой в живой очереди. Показываются гостю списком над живой
    очередью. Одна песня (исполнитель + название без учёта регистра и
    лишних пробелов) в клубе может быть в списке только один раз.
    """
    __tablename__ = "new_songs"
    __table_args__ = (db.UniqueConstraint("club_id", "norm_key", name="uq_new_songs_club_key"),)

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    song_title = db.Column(db.String(500), nullable=False)
    artist = db.Column(db.String(500), nullable=True)
    norm_key = db.Column(db.String(1100), nullable=False)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)
    # ДОБАВЛЕНО (2026-11-04, запрос пользователя): в каком списке песня: "new" — Новинки (до 30), "duet" — Дуэты (без лимита, постоянный).
    kind = db.Column(db.String(16), nullable=False, default="new", server_default="new")

    def to_dict(self):
        return {
            "id": self.id,
            "song_title": self.song_title,
            "artist": self.artist,
            "kind": self.kind,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class SongListHidden(db.Model):
    """
    ДОБАВЛЕНО (2026-10, запрос пользователя): KJ скрывает песню из списков
    гостя над живой очередью. kind="popular" — песня (по исполнителю и
    названию) не показывается в "Популярных", пока KJ её не вернёт;
    kind="history" — конкретная спетая песня (order_id) не показывается в
    "Истории за час". В чеках и статистике ничего не меняется.
    """
    __tablename__ = "song_list_hidden"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    kind = db.Column(db.String(20), nullable=False)
    norm_key = db.Column(db.String(1100), nullable=True)
    order_id = db.Column(db.Integer, nullable=True)
    song_title = db.Column(db.String(500), nullable=True)
    artist = db.Column(db.String(500), nullable=True)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)

    def to_dict(self):
        return {
            "id": self.id,
            "kind": self.kind,
            "song_title": self.song_title,
            "artist": self.artist,
            "order_id": self.order_id,
        }


class KjSuggestion(db.Model):
    """
    ДОБАВЛЕНО (2026-10-09, запрос пользователя): предложения KJ по улучшению
    приложения для администрации. Отдельно от переписки (AdminKjMessage):
    администрация читает их в своём разделе, ответа нет — KJ сразу получает
    автоответ в "Сообщениях от администрации".
    """
    __tablename__ = "kj_suggestions"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    kj_name = db.Column(db.String(255), nullable=True)
    message_text = db.Column(db.Text, nullable=False)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "kj_name": self.kj_name,
            "message_text": self.message_text,
            "created_at": self.created_at.isoformat() if self.created_at else None,
        }


class StatsClear(db.Model):
    """
    ДОБАВЛЕНО (2026-10-09, запрос пользователя): "очистка статистики" за
    день/неделю/месяц/год — у каждого только в его панели (KJ — статистика
    клуба, гость — история и финансы, админ — отчёты). Сами заказы и деньги
    не удаляются: панель просто не показывает данные за очищенный отрезок.
    scope: kj | guest_history | guest_finance | admin; owner — чей это отрезок.
    """
    __tablename__ = "stats_clears"

    id = db.Column(db.Integer, primary_key=True)
    scope = db.Column(db.String(20), nullable=False)
    owner = db.Column(db.String(64), nullable=False)
    start_at = db.Column(db.DateTime(timezone=True), nullable=False)
    end_at = db.Column(db.DateTime(timezone=True), nullable=False)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)

    __table_args__ = (db.Index("ix_stats_clears_scope_owner", "scope", "owner"),)


class ClubCashback(db.Model):
    """
    ДОБАВЛЕНО (2026-10-09, запрос пользователя): начисление кешбека клуба
    супер-админу за один вечер. Запись создаётся в момент конца вечера —
    автозакрытие или "Закрыть все столы" (table_close_service.close_all_tables).
    Деньги никуда не переводятся: это учёт "к выплате"; когда клуб заплатил,
    супер-админ ставит отметку paid_at.
    """
    __tablename__ = "club_cashbacks"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    start_at = db.Column(db.DateTime(timezone=True), nullable=False)
    end_at = db.Column(db.DateTime(timezone=True), nullable=False)
    revenue_total = db.Column(db.Numeric(10, 2), nullable=False, default=0)
    revenue_vip = db.Column(db.Numeric(10, 2), nullable=False, default=0)
    revenue_regular = db.Column(db.Numeric(10, 2), nullable=False, default=0)
    guests_vip = db.Column(db.Integer, nullable=False, default=0)
    guests_regular = db.Column(db.Integer, nullable=False, default=0)
    percent = db.Column(db.Numeric(5, 2), nullable=False, default=0)
    vip_only = db.Column(db.Boolean, nullable=False, default=False)
    amount = db.Column(db.Numeric(10, 2), nullable=False, default=0)
    paid_at = db.Column(db.DateTime(timezone=True), nullable=True)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)
    # ДОБАВЛЕНО (2026-10-10): kind — "evening" (вечер) или "subscription"
    # (абонплата за месяц period="ГГГГ-ММ", currency="EUR"); mode — способ
    # оплаты клуба на момент записи.
    kind = db.Column(db.String(16), nullable=False, default="evening", server_default="evening")
    mode = db.Column(db.String(16), nullable=False, default="percent", server_default="percent")
    currency = db.Column(db.String(3), nullable=False, default="MDL", server_default="MDL")
    period = db.Column(db.String(7), nullable=True)

    __table_args__ = (db.UniqueConstraint("club_id", "kind", "period", name="uq_club_cashbacks_period"),)

    def to_dict(self):
        return {
            "id": self.id,
            "club_id": self.club_id,
            "kind": self.kind,
            "mode": self.mode,
            "currency": self.currency,
            "period": self.period,
            "start_at": self.start_at.isoformat() if self.start_at else None,
            "end_at": self.end_at.isoformat() if self.end_at else None,
            "revenue_total": float(self.revenue_total or 0),
            "revenue_vip": float(self.revenue_vip or 0),
            "revenue_regular": float(self.revenue_regular or 0),
            "guests_vip": self.guests_vip,
            "guests_regular": self.guests_regular,
            "percent": float(self.percent or 0),
            "vip_only": self.vip_only,
            "amount": float(self.amount or 0),
            "paid_at": self.paid_at.isoformat() if self.paid_at else None,
        }


class ExtraTable(db.Model):
    """
    ДОБАВЛЕНО (2026-10-13, запрос пользователя): дополнительный стол, который
    вынесли в зал при полной посадке и вставили МЕЖДУ обычными столами —
    например, "7/1 (Vip)" и "7/2 (Vip2)" между 7 и 8. Постоянный, пока KJ
    его не удалит.

    Внутренний номер стола (Order.table_no, TableGroup.table_no и т.д.) —
    after_table * 1000 + sub_index (7/1 -> 7001), чтобы вся остальная
    механика столов (заказы, групповой стол, чек, закрытие) работала с ним
    как с обычным числом. На экране показывается "7/1" (+ название).
    В круге очереди идёт сразу после стола after_table.
    """
    __tablename__ = "extra_tables"

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    table_no = db.Column(db.Integer, nullable=False)
    after_table = db.Column(db.Integer, nullable=False)
    sub_index = db.Column(db.Integer, nullable=False)
    name = db.Column(db.String(40), nullable=True)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)

    __table_args__ = (db.UniqueConstraint("club_id", "table_no", name="uq_extra_tables_club_table"),)

    @property
    def label(self) -> str:
        return f"{self.after_table}/{self.sub_index}"

    def to_dict(self):
        return {
            "table_no": self.table_no,
            "after_table": self.after_table,
            "sub_index": self.sub_index,
            "label": self.label,
            "name": self.name,
            "title": f"{self.label} ({self.name})" if self.name else self.label,
        }


class GuestKjName(db.Model):
    """Имя гостя, которое задал ведущий (работает и без входа через Google)."""

    __tablename__ = "guest_kj_names"
    __table_args__ = (db.UniqueConstraint("club_id", "telegram_user_id", name="uq_guest_kj_names_club_guest"),)

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    telegram_user_id = db.Column(db.BigInteger, nullable=False)
    kj_name = db.Column(db.String(64), nullable=False)


class TableCategoryBlock(db.Model):
    """Категория, которую ведущий запретил гостям конкретного стола на сегодняшний вечер.
    Сбрасывается при закрытии вечера (см. table_close_service.close_all_tables)."""
    __tablename__ = "table_category_blocks"
    __table_args__ = (db.UniqueConstraint("club_id", "table_no", "service_id", name="uq_table_category_block"),)

    id = db.Column(db.Integer, primary_key=True)
    club_id = db.Column(db.Integer, db.ForeignKey("clubs.club_id"), nullable=False, index=True)
    table_no = db.Column(db.Integer, nullable=False)
    service_id = db.Column(db.Integer, db.ForeignKey("services.id"), nullable=False)
    created_at = db.Column(db.DateTime(timezone=True), default=utcnow, nullable=False)
