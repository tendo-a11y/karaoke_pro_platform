import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError, GOOGLE_CLIENT_ID, api, loadStoredSession, storeSession } from "./api";
import "./App.css";
import { LANG, LANGS, setLang } from "./i18n.js";
import { LEGAL_HTML } from "./i18n_legal.js";

// ДОБАВЛЕНО (2026-10-13): доп. столы между обычными — внутренний номер 7001
// показывается как "7/1".
function tableLabel(n) {
  if (n == null || n === "") return "—";
  const v = Number(n);
  return Number.isInteger(v) && v >= 1000 ? `${Math.floor(v / 1000)}/${v % 1000}` : String(n);
}

// Флажки под кнопками языков (рисунком, чтобы были видны на любом телефоне).
const LANG_FLAGS = {
  ru: (
    <svg viewBox="0 0 9 6" aria-hidden="true">
      <rect width="9" height="2" fill="#fff" />
      <rect y="2" width="9" height="2" fill="#0039a6" />
      <rect y="4" width="9" height="2" fill="#d52b1e" />
    </svg>
  ),
  ro: (
    <svg viewBox="0 0 9 6" aria-hidden="true">
      <rect width="3" height="6" fill="#002b7f" />
      <rect x="3" width="3" height="6" fill="#fcd116" />
      <rect x="6" width="3" height="6" fill="#ce1126" />
    </svg>
  ),
  en: (
    <svg viewBox="0 0 60 30" aria-hidden="true">
      <clipPath id="lang-flag-gb">
        <path d="M30,15 h30 v15 z v15 h-30 z h-30 v-15 z v-15 h30 z" />
      </clipPath>
      <path d="M0,0 v30 h60 v-30 z" fill="#012169" />
      <path d="M0,0 L60,30 M60,0 L0,30" stroke="#fff" strokeWidth="6" />
      <path d="M0,0 L60,30 M60,0 L0,30" clipPath="url(#lang-flag-gb)" stroke="#c8102e" strokeWidth="4" />
      <path d="M30,0 v30 M0,15 h60" stroke="#fff" strokeWidth="10" />
      <path d="M30,0 v30 M0,15 h60" stroke="#c8102e" strokeWidth="6" />
    </svg>
  ),
  uk: (
    <svg viewBox="0 0 3 2" aria-hidden="true">
      <rect width="3" height="1" fill="#0057b7" />
      <rect y="1" width="3" height="1" fill="#ffd700" />
    </svg>
  ),
};

// Переключатель языка RU / RO / EN / UA (запрос пользователя 2026-10).
function LangSwitcher() {
  return (
    <div className="lang-switch">
      {LANGS.map((l) => (
        <button
          key={l.code}
          type="button"
          className={`lang-switch__btn${LANG === l.code ? " lang-switch__btn--active" : ""}`}
          onClick={() => {
            if (LANG !== l.code) setLang(l.code);
          }}
        >
          <span>{l.label}</span>
          <span className="lang-switch__flag">{LANG_FLAGS[l.code]}</span>
        </button>
      ))}
    </div>
  );
}

// ИЗМЕНЕНО (запрос пользователя 2026-09-28: "Мои заказы — это заказы,
// которые ждут своей очереди занять место в карточке стола. НЕ надо нигде
// никаких СПЕТО. Это тупость. Если гость песню не пел то не будет Спето. А
// если даже и пел он знает что он спел песню и ему не надо это писать").
// Раньше здесь был словарь текстовых статусов на каждый order.status (в т.ч.
// "✅ Спето" для уже сыгранных, "🎶 В очереди" и т.п.) — решение пользователя
// сейчас: никакого текстового статуса нигде не показывать, только номер
// места в очереди, когда он есть. Вкладка и так говорит гостю всё нужное
// ("Мои заказы" — ещё не сыграно, "История" — уже было), лишний текст не
// нужен; для уже сыгранных (completed) статус вообще не рендерится (см.
// OrderRow ниже) — гость и так знает, что сам спел свою песню.
//
// QUEUE_POSITION_STATUSES — 1:1 ACTIVE_TABLE_STATUSES на бэкенде
// (table_board_service.py), кроме "playing" — старое значение статуса из
// другого, более раннего пути заказов, у которого своего queue_position не
// считается.
const QUEUE_POSITION_STATUSES = ["pending", "processing", "queued", "error"];

function orderStatusLabel(order) {
  // ДОБАВЛЕНО (2026-10): заказ сверх вместимости стола ждёт своей очереди
  // невидимо для ведущего (order.waiting_position, см. routes/guest.py::
  // list_my_orders) — показываем это гостю явно, а не просто номером.
  if (order.waiting_position != null) {
    return order.queue_position != null
      ? `⏳ Ждёт очереди · #${order.queue_position}`
      : "⏳ Ждёт очереди";
  }
  if (QUEUE_POSITION_STATUSES.includes(order.status) && order.queue_position != null) {
    return `#${order.queue_position}`;
  }
  return null;
}

// Опрос вместо WebSocket — сознательное ограничение первого шага: у
// Backend пока нет WebSocket-подключения для Guest App (см.
// backend/sockets.py::handle_connect — принимает только KJ JWT, и
// комментарий у emit_chat_message о том, что гость видит сообщения через
// поллинг). Как только появится guest-подключение к сокету — эти интервалы
// заменяются на socket-события, сам API (api.js) не изменится.
const POLL_ORDERS_MS = 4000;
// Очередь спрашивает реальный VirtualDJ через мост (не просто базу) — при
// частом опросе несколько гостей одновременно создают очередь запросов к
// мосту на компьютере KJ и подвешивают вообще всё (2026-09-14, живой
// инцидент после включения VDJ_ADAPTER=bridge). Раз в 10с достаточно —
// пользователь заметит новую песню в очереди с задержкой максимум 10с.
const POLL_QUEUE_MS = 10000;
const POLL_CHAT_MS = 4000;
// Опрос новых сообщений ведущего для всплывающего уведомления (2026-10-13).
const POLL_CHAT_POPUP_MS = 2000;
const POLL_ME_MS = 5000;
const POLL_FAVORITES_MS = 5000;
const POLL_TABLE_GROUP_MS = 5000;
const POLL_VIP_TRANSACTIONS_MS = 8000;

// Пикер периода для вкладки "История" (см. ORDERS_TABS ниже) — старое:
// handlers/vip.py::vip_order_history (days_map = {"today":1,"week":7,
// "month":30}, только VIP). Здесь тот же набор периодов, но доступно всем
// ролям.
// ДОБАВЛЕНО (2026-10-09, запрос пользователя): очистка статистики за
// день/неделю/месяц/год с двойным подтверждением. Очищается только в этой
// панели — в других (и в чеках/балансах) всё остаётся.
const CLEAR_PERIODS = [
  { key: "day", label: "За день" },
  { key: "week", label: "За неделю" },
  { key: "month", label: "За месяц" },
  { key: "year", label: "За год" },
];

function ClearStatsControl({ onClear }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function choose(p) {
    if (!window.confirm(`Очистить статистику: ${p.label.toLowerCase()}? Она пропадёт только здесь.`)) return;
    if (!window.confirm("Точно очистить? Вернуть будет нельзя.")) return;
    setBusy(true);
    setError(null);
    try {
      await onClear(p.key);
      setOpen(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="clear-stats">
      {!open ? (
        <button type="button" className="link-btn clear-stats__toggle" onClick={() => setOpen(true)}>
          🗑 Очистить
        </button>
      ) : (
        <div className="order-history-periods clear-stats__row">
          {CLEAR_PERIODS.map((p) => (
            <button key={p.key} type="button" className="link-btn" disabled={busy} onClick={() => choose(p)}>
              {p.label}
            </button>
          ))}
          <button type="button" className="link-btn" disabled={busy} onClick={() => setOpen(false)}>
            Отмена
          </button>
        </div>
      )}
      {error && <div className="banner banner--error">{error}</div>}
    </div>
  );
}

const ORDER_HISTORY_PERIODS = [
  { label: "Сегодня", days: 1 },
  { label: "Неделя", days: 7 },
  { label: "Месяц", days: 30 },
  { label: "Все", days: null },
];

// ДОБАВЛЕНО (2026-09-24, запрос пользователя "правильно разделить на две
// вкладки история и мои заказы. Мои заказы это то что происходит в рамках
// одной сессии") — раньше был один список "Мои заказы" с кнопками периода
// (см. ORDER_HISTORY_PERIODS выше), по умолчанию "Сегодня" (фикс от
// 2026-09-22 на жалобу "вижу уже спетые песни из прошлых визитов"). Этого
// оказалось недостаточно: guest_id у вошедшего через Google гостя
// постоянный между визитами (см. docstring routes/guest.py::link_google), а
// "Сегодня" — календарный день, а не "с момента как я в этот раз открыл
// ссылку", так что гость, вернувшийся тем же вечером, снова видел
// вперемешку старое и новое. Теперь два раздельных экрана: "current" — то,
// что происходит в РАМКАХ ЭТОЙ СЕССИИ (?scope=session, см. докстринг
// routes/guest.py::list_my_orders), без кнопок периода вообще — там всегда
// показывается всё с момента выпуска текущего токена; "history" — прежний
// список с кнопками периода, для сознательного просмотра прошлого.
const ORDERS_TABS = [
  { key: "current", label: "Мои заказы" },
  { key: "history", label: "История" },
];

// Иконка+знак по типу операции для единой ленты "Финансы" — старое:
// handlers/vip.py::vip_finances показывал 4 отдельные Telegram-секции по
// типу с промежуточными итогами; здесь одна хронологическая лента (см.
// отчёт по Finance/cashback history), но подпись по типу сохраняем.
const TX_TYPE_META = {
  topup: { icon: "➕", label: "Начисление", sign: "+" },
  manual_debit: { icon: "➖", label: "Списание KJ", sign: "−" },
  order_payment: { icon: "🎵", label: "Оплата заказа", sign: "−" },
  cashback: { icon: "🎁", label: "Кэшбэк", sign: "+" },
  order_refund: { icon: "↩️", label: "Возврат", sign: "+" },
};

// ТЗ п.45 (финальная единая модель входа): QR-код больше никогда не
// приносит номер стола — сессия всегда создаётся без стола, независимо
// от того, что зашито в самой ссылке. Отсюда убран разбор table_no/table
// из URL (старая ветка "стол уже известен из QR" полностью убрана).
function parseLinkParams() {
  const url = new URL(window.location.href);
  const clubIdRaw = url.searchParams.get("club_id") ?? url.searchParams.get("club");
  const clubId = clubIdRaw != null ? Number(clubIdRaw) : null;
  return { clubId: Number.isFinite(clubId) ? clubId : null };
}

// Статичные документы (политика конфиденциальности / условия использования —
// запрос пользователя 2026-10-04, право на удаление данных + ссылки на эти
// документы в профиле). Раньше лежали отдельными файлами в public/, но
// раздающая статику программа на сервере отдаёт по этим адресам само же
// приложение (как и на любой другой неизвестный адрес) — поэтому текст
// документа показывается прямо здесь, в React, по пути /privacy и /terms
// (а также по старым /privacy.html и /terms.html — на случай, если где-то
// уже есть такая ссылка).
function getLegalPage() {
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  if (path === "/privacy" || path === "/privacy.html") return "privacy";
  if (path === "/terms" || path === "/terms.html") return "terms";
  return null;
}

const PRIVACY_PAGE_HTML = `
  <h1>Политика конфиденциальности</h1>
  <div class="updated">Проект KARAOKE PRO · обновлено: 4 октября 2026</div>

  <p>
    KARAOKE PRO — это сервис (сайт и приложения), который помогает гостям караоке-клубов
    заказывать песни, общаться с ведущим и пользоваться VIP-балансом. Этот документ
    объясняет простыми словами, какие данные мы собираем, зачем и что вы можете с ними сделать.
  </p>

  <div class="box">
    <strong>Коротко:</strong> мы не продаём ваши данные, не показываем рекламу, не передаём
    данные третьим лицам (кроме входа через Google, если вы сами его используете),
    и не принимаем через сервис никаких платежей — оплата в клубе происходит напрямую,
    наличными или картой, без участия приложения.
  </div>

  <h2>Какие данные мы собираем</h2>
  <ul>
    <li><strong>Технический номер гостя</strong> — случайный номер, который присваивается
    при открытии ссылки/QR-кода клуба. Сам по себе он никого не опознаёт.</li>
    <li><strong>Имя и почта из Google-аккаунта</strong> — только если вы сами решите войти
    через Google, чтобы сохранить историю заказов и не терять доступ при смене устройства.</li>
    <li><strong>Отображаемое имя</strong> — то, что вы сами вводите, чтобы ведущий видел не
    голый номер, а имя.</li>
    <li><strong>Фото</strong> — полностью необязательно, загружается только по вашему
    собственному желанию (или ведущим клуба, если вы его об этом попросили) для удобного
    опознания в VIP-списке.</li>
    <li><strong>Номер стола, заказы песен, сообщения в чате с ведущим, VIP-баланс</strong> —
    то, что нужно для работы самого сервиса в течение вечера.</li>
  </ul>

  <h2>Чего мы не собираем</h2>
  <ul>
    <li>Мы не обрабатываем банковские карты, не храним платёжные данные и не являемся
    платёжной системой — вся оплата происходит лично, между вами и клубом.</li>
    <li>Мы не используем рекламные и аналитические системы отслеживания (сервис не содержит
    счётчиков вроде Google Analytics и подобных).</li>
  </ul>

  <h2>Кто ещё видит ваши данные</h2>
  <p>
    Единственный внешний сервис, который мы используем — это вход через Google (Google
    Identity Services), и только если вы сами им воспользуетесь. Мы используем его лишь
    для подтверждения, что вы — это вы; дальше ваши данные Google мы никому не передаём.
    Данные хранятся на серверах в Евросоюзе (дата-центр в Амстердаме, провайдер Railway).
  </p>

  <h2>Сколько хранятся данные</h2>
  <p>
    Пока вы пользуетесь сервисом или пока сами не попросите их удалить. История заказов и
    VIP-баланс нужны клубу для внутреннего учёта — если вы удалите свой профиль (имя, фото,
    привязку к Google), эта история остаётся в системе клуба, но уже без какой-либо связи
    с вашим именем, фото или почтой — только обезличенный номер.
  </p>

  <h2>Ваши права</h2>
  <ul>
    <li><strong>Посмотреть и исправить</strong> — имя и фото можно менять прямо в приложении
    в любой момент.</li>
    <li><strong>Удалить</strong> — в приложении есть кнопка «Удалить мои данные»: имя, фото
    и привязка к Google стираются сразу и полностью. Также можно написать нам на
    <a href="mailto:nymfa.sv@gmail.com">nymfa.sv@gmail.com</a>.</li>
    <li><strong>Пожаловаться</strong> — если считаете, что с вашими данными обошлись
    неправильно, можно обратиться в Национальный центр по защите персональных данных
    Молдовы (Centrul Național pentru Protecția Datelor cu Caracter Personal).</li>
  </ul>

  <h2>Дети</h2>
  <p>
    Сервис не рассчитан специально на детей. Если выяснится, что данные ребёнка попали
    в систему без согласия родителя — напишите нам, мы удалим их по первому запросу.
  </p>

  <h2>Изменения в этом документе</h2>
  <p>
    Мы можем обновлять этот текст по мере развития сервиса. Дата последнего обновления
    указана вверху страницы.
  </p>

  <h2>Контакты</h2>
  <p>
    По любым вопросам о ваших данных пишите на
    <a href="mailto:nymfa.sv@gmail.com">nymfa.sv@gmail.com</a>.
  </p>

  <a class="back" href="javascript:window.close() || history.back()">← Назад</a>
`;

const TERMS_PAGE_HTML = `
  <h1>Условия использования</h1>
  <div class="updated">Проект KARAOKE PRO · обновлено: 4 октября 2026</div>

  <p>
    Используя KARAOKE PRO (сайт и приложения для гостей, ведущих и администраторов
    караоке-клубов), вы соглашаетесь с условиями ниже. Если что-то непонятно — пишите на
    <a href="mailto:nymfa.sv@gmail.com">nymfa.sv@gmail.com</a>.
  </p>

  <h2>Что такое KARAOKE PRO</h2>
  <p>
    Это вспомогательный цифровой инструмент для караоке-клубов: с его помощью гость
    заказывает песни, общается с ведущим, видит свой VIP-баланс и историю; ведущий
    управляет очередью и клиентами; администратор клуба управляет самим клубом.
    KARAOKE PRO — это программа-помощник, а не сам караоке-клуб: за качество музыки,
    звука, атмосферы и обслуживания в заведении отвечает само заведение, где вы находитесь.
  </p>

  <div class="box">
    <strong>Важно про деньги:</strong> KARAOKE PRO не принимает и не обрабатывает платежи.
    Всё, что связано с оплатой (вход, напитки, пополнение VIP-баланса и т.п.), происходит
    напрямую между вами и клубом — наличными или картой, на месте. Цифры «VIP-баланса» в
    приложении — это просто внутренний учёт клуба, а не платёжный счёт.
  </div>

  <h2>Профиль и вход через Google</h2>
  <p>
    Вход через Google — по желанию. Он нужен, чтобы сохранить ваше имя, фото и историю
    заказов между визитами. Без входа через Google можно пользоваться базовыми функциями
    (посмотреть очередь, предложить песню), но часть функций (VIP, избранное, имя) станет
    доступна только после входа. Вы сами отвечаете за сохранность доступа к своему
    Google-аккаунту.
  </p>

  <h2>Правила поведения</h2>
  <ul>
    <li>Не используйте оскорбительные, незаконные или вводящие в заблуждение имена,
    сообщения или фото.</li>
    <li>Не пытайтесь мешать работе сервиса (взламывать, перегружать запросами, обходить
    ограничения).</li>
    <li>Ведущий или администратор клуба может заблокировать доступ гостю, нарушающему
    эти правила — в своём клубе.</li>
  </ul>

  <h2>Доступность сервиса</h2>
  <p>
    Мы стараемся, чтобы сервис работал стабильно, но не гарантируем круглосуточную
    бесперебойную работу — возможны технические перерывы, обновления и временные сбои.
  </p>

  <h2>Ответственность</h2>
  <p>
    KARAOKE PRO предоставляется «как есть», в качестве вспомогательного инструмента.
    Мы не отвечаем за действия конкретного клуба, качество его обслуживания, доступность
    конкретных песен или соблюдение клубом лицензий на исполняемую музыку — это
    ответственность самого заведения. Мы не отвечаем за споры об оплате, которая прошла
    напрямую между вами и клубом, в обход сервиса.
  </p>

  <h2>Права на контент</h2>
  <p>
    Программное обеспечение и дизайн KARAOKE PRO принадлежат проекту. Контент, который
    вводите вы сами (имя, фото, текст сообщений), остаётся вашим — вы только разрешаете
    использовать его в рамках работы сервиса (например, показать ваше имя ведущему).
  </p>

  <h2>Удаление данных</h2>
  <p>
    Вы можете в любой момент удалить своё имя, фото и привязку к Google-аккаунту прямо в
    приложении («Удалить мои данные») — подробнее в
    <a href="/privacy">Политике конфиденциальности</a>.
  </p>

  <h2>Изменения условий</h2>
  <p>
    Мы можем обновлять эти условия по мере развития сервиса. Дата последнего обновления
    указана вверху страницы. Продолжая пользоваться сервисом после изменений, вы
    соглашаетесь с новой версией.
  </p>

  <h2>Контакты</h2>
  <p>
    По любым вопросам пишите на <a href="mailto:nymfa.sv@gmail.com">nymfa.sv@gmail.com</a>.
  </p>

  <a class="back" href="javascript:window.close() || history.back()">← Назад</a>
`;

function LegalPageScreen({ page }) {
  const html =
    (LEGAL_HTML[LANG] && LEGAL_HTML[LANG][page]) || (page === "privacy" ? PRIVACY_PAGE_HTML : TERMS_PAGE_HTML);
  return (
    <div className="legal-page">
      <div className="wrap" dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );
}

// ДОБАВЛЕНО (2026-10): общий выбор категории с кнопкой "❓" (описание
// категории) и подтверждением цены для Crazy — то же, что уже есть в
// главной форме заказа, теперь и в "Заказать снова", "Заменить песню" и
// "Заказ через скриншот", чтобы предупреждение о цене нельзя было обойти.
// Звук и вибрация при новом сообщении от KJ. Гость может отключить в шапке чата;
// настройка хранится в браузере (localStorage), по умолчанию включено.
const CHAT_ALERT_KEY = "kp_chat_alert_on";
function isChatAlertOn() {
  try { return window.localStorage.getItem(CHAT_ALERT_KEY) !== "0"; } catch { return true; }
}
function setChatAlertOn(on) {
  try { window.localStorage.setItem(CHAT_ALERT_KEY, on ? "1" : "0"); } catch {}
}
function playChatAlert() {
  if (!isChatAlertOn()) return;
  try { if (navigator.vibrate) navigator.vibrate([200, 100, 200]); } catch {}
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = 880;
    gain.gain.value = 0.2;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
    osc.onended = () => { ctx.close().catch(() => {}); };
  } catch {}
}

function ChatAlertToggle() {
  const [on, setOn] = useState(isChatAlertOn);
  return (
    <button
      type="button"
      className={`link-btn chat-alert-toggle${on ? "" : " chat-alert-toggle--off"}`}
      onClick={() => {
        const next = !on;
        setChatAlertOn(next);
        setOn(next);
      }}
    >
      {on ? "🔔 Звук и вибрация: вкл" : "🔕 Звук и вибрация: выкл"}
    </button>
  );
}

// Отсеки списка категорий: основные и дополнительные (поле section у категории).
const SECTION_KEYS = ["main", "extra"];
const SECTION_TITLES = { main: "Основные", extra: "Дополнительные" };

function ServiceSelect({ services, value, onChange, disabled, highlight = false, onOpen, onOpenChange, onCancel, onLinkSubmit, onManualPick, gate, quickPick = false }) {
  // Свой список выбора категории вместо системного (запрос пользователя
  // 2026-10): в раскрытом списке у каждой категории кнопка "❓", которая
  // открывает карточку категории поверх экрана (название, цена, описание,
  // "Выбрать"/"Закрыть"). CRAZY выбирается ТОЛЬКО через карточку — нажатие
  // на её название тоже открывает карточку, и подтверждение цены находится
  // внутри неё, рядом с описанием ("выбор должен быть осознанным").
  const [open, setOpen] = useState(false);
  useEffect(() => {
    onOpenChange?.(open);
  }, [open]);
  const [cardId, setCardId] = useState(null);
  // После выбора категории остальные прячутся (видна только выбранная); "Другая категория" возвращает список.
  const [listExpanded, setListExpanded] = useState(true);
  useEffect(() => { setListExpanded(!value); }, [value]);
  const selected = services.find((s) => String(s.id) === String(value));
  const card = services.find((s) => String(s.id) === String(cardId));
  const isCrazy = (s) => (s.name || "").trim().toUpperCase() === "CRAZY";
  // Избранное: KARAOKE и EXCLUSIVE показываются кнопками "Петь караоке" и "Слушать песню".
  const quickOf = (s) => quickPick && /^(KARAOKE|EX\w*CLUSIVE)$/i.test((s.name || "").trim());
  const labelOf = (s) => `${s.name}${s.is_free ? " (бесплатно)" : ` — ${s.price}`}`;

  // EXCLUSIVE (категория для заказов по ссылке): после нажатия не закрываем меню,
  // а открываем поле для ссылки прямо внутри него (запрос 2026-10-27).
  const [linkId, setLinkId] = useState(null);
  const [linkText, setLinkText] = useState("");
  const [linkError, setLinkError] = useState(null);
  // EXCLUSIVE (запрос 2026-10-28): сначала выбор "по ссылке" или "по названию и
  // исполнителю"; "choose" — экран выбора, "link" — поле для ссылки.
  const [linkMode, setLinkMode] = useState("choose");
  const linkService = services.find((s) => String(s.id) === String(linkId));
  // Палец 👆 у поля «Вставьте ссылку на песню с YouTube» — пока поле пустое (как у остальных полей).
  const linkFieldRef = useRef(null);
  const [linkFingerBox, setLinkFingerBox] = useState(null);
  const linkFingerOn = !!linkService && linkMode === "link" && !linkText.trim();
  useEffect(() => {
    if (!linkFingerOn) { setLinkFingerBox(null); return undefined; }
    // Следим за полем каждый кадр: меню открывается с анимацией и сдвигается, когда открывается клавиатура.
    let raf = 0;
    let lastKey = "";
    const tick = () => {
      const el = linkFieldRef.current;
      if (el) {
        const r = el.getBoundingClientRect();
        const key = `${r.left}|${r.bottom}`;
        if (key !== lastKey) {
          lastKey = key;
          setLinkFingerBox({ left: r.left + 10, top: r.bottom - 6 });
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [linkFingerOn]);

  function choose(service) {
    if (isCrazy(service)) {
      setCardId(service.id);
      return;
    }
    // Категория "Эксклюзив" (link_default) выбирается как обычная: дальше гость видит плашку с ценой (запрос 2026-10-29).
    setOpen(false);
    onChange(String(service.id));
  }

  // Ссылка уходит сразу, как только её вставили: без кнопки "Далее" (запрос 2026-10-29).
  const linkAutoTimer = useRef(null);
  function sendLink(url) {
    if (!/^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(url)) {
      setLinkError("Нужна ссылка с YouTube — откройте песню в YouTube, нажмите «Поделиться» и вставьте ссылку сюда.");
      return;
    }
    const service = linkService;
    clearTimeout(linkAutoTimer.current);
    setLinkId(null);
    setOpen(false);
    onLinkSubmit?.(url, service);
  }
  function submitLink(event) {
    event.preventDefault();
    sendLink(linkText.trim());
  }

  function confirmCard() {
    onChange(String(card.id));
    setCardId(null);
    setOpen(false);
  }

  return (
    <div className="service-picker">
      {/* Невидимое обязательное поле — чтобы форму по-прежнему нельзя было
      отправить без выбранной категории (раньше это делал required у select). */}
      <input
        className="service-picker__required"
        tabIndex={-1}
        aria-hidden="true"
        required
        value={value || ""}
        onChange={() => {}}
      />
      {(
        <div
          className="service-picker__list"
          style={{ position: "static", boxShadow: "none", border: "none", background: "transparent", maxHeight: "none", overflow: "visible", padding: 0, marginTop: 8 }}
        >
          {/* Пока открыто поле ссылки (EXCLUSIVE), список категорий скрыт; "Назад" возвращает его. */}
          {!linkService && SECTION_KEYS.map((sectionKey) => {
            const group = services
              .map((s, index) => ({ s, index }))
              .filter(({ s }) => (s.section || "main") === sectionKey && (listExpanded || (selected && selected.id === s.id)));
            if (group.length === 0) return null;
            return (
            <div className="service-picker__section" key={sectionKey}>
            <div className="service-picker__section-title">{SECTION_TITLES[sectionKey]}</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, width: "100%" }}>
              {group.map(({ s }) => (
                <button
                  key={s.id}
                  type="button"
                  className={`link-btn${selected && selected.id === s.id ? " finder-modes__active" : ""}`}
                  style={{ width: "100%", height: 56, boxSizing: "border-box", margin: 0, padding: "6px 8px", display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center", lineHeight: 1.2, whiteSpace: "normal", ...(s.display_color ? { color: s.display_color } : {}), ...(quickOf(s) ? { border: "2px solid #94a3b8", borderRadius: 12, fontWeight: 700, background: "transparent" } : {}) }}
                  onClick={() => choose(s)}
                >
                  {quickOf(s) ? (/karaoke/i.test(s.name || "") ? "Петь караоке" : "Слушать песню") : labelOf(s)}
                </button>
              ))}
            </div>
            </div>
            );
          })}
          {!listExpanded && selected && !linkService && (
            <button type="button" className="link-btn" style={{ width: "100%", marginTop: 8 }} onClick={() => setListExpanded(true)}>
              Другая категория
            </button>
          )}
          {linkService && linkMode === "choose" && (
            <div className="service-picker__linkbox">
              <div className="service-picker__linkhint">{linkService.name}: как хотите заказать?</div>
              <div className="service-picker__linkbuttons">
                <button type="button" className="service-picker__linkok" onClick={() => { setLinkMode("link"); setLinkError(null); }}>
                  🔗 По ссылке
                </button>
                <button
                  type="button"
                  className="service-picker__linkok"
                  onClick={() => {
                    const service = linkService;
                    setLinkId(null);
                    setOpen(false);
                    onManualPick?.();
                    onChange(String(service.id));
                  }}
                >
                  ✍ По названию и исполнителю
                </button>
              </div>
              <button type="button" className="service-picker__linkback" onClick={() => setLinkId(null)}>Назад</button>
            </div>
          )}
          {linkService && linkMode === "link" && (
            <form className="service-picker__linkbox" onSubmit={submitLink}>
              <div className="service-picker__linkhint">{linkService.name}: вставьте ссылку на песню с YouTube</div>
              <PasteFromYoutubeButton onPaste={(txt) => { setLinkText(txt); setLinkError(null); clearTimeout(linkAutoTimer.current); linkAutoTimer.current = setTimeout(() => sendLink(txt), 300); }} />
              <input
                ref={linkFieldRef}
                type="url"
                className="service-picker__linkinput"
                placeholder="Вставьте ссылку на песню с YouTube"
                value={linkText}
                onChange={(e) => {
                  const v = e.target.value;
                  setLinkText(v);
                  setLinkError(null);
                  clearTimeout(linkAutoTimer.current);
                  if (/^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\/\S+/i.test(v.trim())) {
                    linkAutoTimer.current = setTimeout(() => sendLink(v.trim()), 400);
                  }
                }}
                autoFocus
              />
              {linkError ? <div className="service-picker__linkerror">{linkError}</div> : null}
              <div className="service-picker__linkbuttons">
                <button type="button" className="service-picker__linkback" onClick={() => { setLinkMode("choose"); setLinkError(null); }}>Назад</button>
              </div>
            </form>
          )}
          <button type="button" className="service-picker__cancel" onClick={() => { setOpen(false); setLinkId(null); onCancel?.(); }}>
            Отмена
          </button>
        </div>
      )}
      {card && (
        <div className="service-card-overlay" onClick={() => setCardId(null)}>
          <div className="service-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3 className="service-card__title">{card.name}</h3>
            <p className="service-card__price">{card.is_free ? "Бесплатно" : `Цена: ${card.price}`}</p>
            <p className="service-card__desc">{card.description || "Описание пока не добавлено."}</p>
            {isCrazy(card) && (
              <p className="service-card__warning">
                ⚠️ Это самая дорогая категория: песня вне очереди стоит {card.price} лей.
                Подтвердите, что выбираете её осознанно.
              </p>
            )}
            <div className="service-card__buttons">
              <button type="button" disabled={disabled} onClick={confirmCard}>
                {isCrazy(card) ? `Да, выбираю за ${card.price} лей` : "Выбрать"}
              </button>
              <button type="button" className="service-card__close" onClick={() => setCardId(null)}>
                Закрыть
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ДОБАВЛЕНО (2026-10, запрос пользователя): небольшие кнопки над живой
// очередью — "История за час", "Популярные" (по 10 в блоке), "Новинки".
// Песню можно сразу заказать: категория -> "Заказать", с подсказками.
const SONG_LIST_TABS = [
  { key: "recent", label: "История за час", empty: "За последний час ещё ничего не спели." },
  { key: "popular", label: "Популярные", empty: "Пока нет данных." },
  { key: "new", label: "Новинки", empty: "Новинок пока нет." },
  { key: "duet", label: "Дуэты", empty: "Дуэтов пока нет." },
];
const SONG_LIST_PAGE = 10;
// ДОБАВЛЕНО (2026-10, запрос пользователя "сортировка по алфавиту и по частоте"):
// варианты сортировки для каждого блока. "По частоте" — порядок с сервера
// (сервер уже отдаёт популярные по числу воспроизведений).
const SONG_LIST_SORTS = {
  popular: [
    { key: "freq", label: "По частоте" },
    { key: "alpha", label: "А–Я" },
  ],
  new: [
    { key: "freq", label: "По частоте" },
    { key: "alpha", label: "А–Я" },
  ],
  duet: [
    { key: "freq", label: "По частоте" },
    { key: "alpha", label: "А–Я" },
  ],
};

// ДОБАВЛЕНО (2026-12-01): длинные названия в списках сокращаем на экране; в заказ уходит полное название.
function shortSongText(text, max = 40) {
  const s = String(text || "");
  return s.length > max ? s.slice(0, max).trimEnd() + "…" : s;
}

function SongListRow({ song, services, onChoose }) {
  // Строка песни как была; при нажатии «Заказать» (или на название) раскрываются кнопки
  // «Петь караоке» / «Слушать песню» в стиле «Избранного». Выбор сразу отправляет заказ (см. listOrder в App).
  const [open, setOpen] = useState(false);
  const quick = (services || []).filter((s) => /^(KARAOKE|EX\w*CLUSIVE)$/i.test((s.name || "").trim()));
  return (
    <li className="song-lists__row">
      <div className="song-lists__line">
        <span className="song-lists__title" role="button" tabIndex={0} onClick={() => setOpen((v) => !v)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen((v) => !v); } }}>
          {shortSongText(song.song_title + (song.artist ? " — " + song.artist : ""))}
        </span>
        {typeof song.count === "number" && (
          <span className="song-lists__count">{song.count}</span>
        )}
        <button type="button" className="link-btn" onClick={() => setOpen((v) => !v)}>
          Заказать
        </button>
      </div>
      {open && quick.length > 0 && (
        <div style={{ marginTop: 8 }}>
          <ServiceSelect
            quickPick
            services={quick}
            value=""
            onChange={(v) => {
              const svc = quick.find((x) => String(x.id) === String(v));
              if (!svc) return;
              setOpen(false);
              onChoose(song, svc);
            }}
            disabled={false}
          />
        </div>
      )}
    </li>
  );
}

function SongListsPanel({ token, onPick, onChoose, services, tab, onTab }) {
  // Три кнопки в стиле "ИИ-поиск / Ссылка / Скриншот": нажали — открылся
  // список, а активная очередь свернулась; нажали ещё раз — закрылся.
  const [lists, setLists] = useState(null);
  const [error, setError] = useState(null);
  const [page, setPage] = useState(0);
  const [sortBy, setSortBy] = useState(null);
  const [artistQuery, setArtistQuery] = useState("");
  // ДОБАВЛЕНО (2026-10, запрос пользователя "свернуть всю панель"): один
  // треугольник сворачивает весь блок; выбранная вкладка запоминается.
  const [collapsed, setCollapsed] = useState(false);
  const [lastTab, setLastTab] = useState(null);

  function toggleCollapsed() {
    if (!collapsed) {
      setLastTab(tab);
      setCollapsed(true);
      onTab(null);
    } else {
      setCollapsed(false);
      if (lastTab) onTab(lastTab);
    }
  }

  const load = useCallback(async () => {
    try {
      setLists(await api.getSongLists(token));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }, [token]);

  useEffect(() => {
    if (!tab) return undefined;
    load();
    const id = setInterval(load, 30000);
    return () => clearInterval(id);
  }, [tab, load]);

  if (collapsed) {
    return (
      <div className="song-lists">
        <div className="finder-modes song-lists__modes">
          <button type="button" className="link-btn song-lists__collapse" onClick={toggleCollapsed} aria-expanded="false">
            Списки песен ▼
          </button>
        </div>
      </div>
    );
  }

  const current = SONG_LIST_TABS.find((t) => t.key === tab);
  const rawItems = (lists && tab && lists[tab]) || [];
  const sortOptions = (tab && SONG_LIST_SORTS[tab]) || [];
  const activeSort = sortOptions.some((o) => o.key === sortBy) ? sortBy : sortOptions[0] && sortOptions[0].key;
  const sortedItems = activeSort === "alpha"
    ? [...rawItems].sort((a, b) => {
        const name = (x) => `${x.song_title || ""}${x.artist ? ` — ${x.artist}` : ""}`;
        return name(a).localeCompare(name(b), undefined, { sensitivity: "base" });
      })
    : activeSort === "freq"
      ? [...rawItems].sort((a, b) => (b.count || 0) - (a.count || 0))
      : rawItems;
  const items = artistQuery.trim()
    ? sortedItems.filter((s) => ((s.song_title || "") + " " + (s.artist || "")).toLowerCase().includes(artistQuery.trim().toLowerCase()))
    : sortedItems;
  const pages = tab === "popular" ? Math.ceil(items.length / SONG_LIST_PAGE) : 1;
  const shown = tab === "popular" ? items.slice(page * SONG_LIST_PAGE, (page + 1) * SONG_LIST_PAGE) : items;

  return (
    <div className="song-lists">
      <div className="finder-modes song-lists__modes">
        <div className="finder-group">
          {SONG_LIST_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              className={`link-btn${tab === t.key ? " finder-modes__active" : ""}`}
              onClick={() => {
                onTab(tab === t.key ? null : t.key);
                setPage(0);
              }}
            >
              {t.label}{" "}
              <span className={`collapsible-caret${tab === t.key ? " collapsible-caret--blink" : ""}`}>
                {tab === t.key ? "▲" : "▼"}
              </span>
            </button>
          ))}
          <button type="button" className="link-btn song-lists__collapse" onClick={toggleCollapsed} aria-expanded="true" aria-label="Свернуть списки">
            ▲
          </button>
        </div>
      </div>
      {current && sortOptions.length > 0 && (
        <div className="song-lists__sort">
          {sortOptions.map((o) => (
            <button
              key={o.key}
              type="button"
              className={`link-btn song-lists__sort-btn${activeSort === o.key ? " song-lists__sort-btn--active" : ""}`}
              onClick={() => {
                setSortBy(o.key);
                setPage(0);
              }}
            >
              {o.label}
            </button>
          ))}
        </div>
      )}
      {current && (
        <div className="song-lists__sort">
          <input
            type="text"
            value={artistQuery}
            onChange={(e) => { setArtistQuery(e.target.value); setPage(0); }}
            placeholder="Поиск, например: Лепс"
            style={{ width: "100%", boxSizing: "border-box", padding: "6px 8px" }}
          />
        </div>
      )}
      {current && (
        <div className="song-lists__body">
          {error && <div className="banner banner--error">{error}</div>}
          {!lists && !error && <p className="empty-hint">Загрузка…</p>}
          {lists && items.length === 0 && <p className="empty-hint">{artistQuery.trim() ? "Ничего не найдено." : current.empty}</p>}
          {shown.length > 0 && (
            <ol className="song-lists__list" start={tab === "popular" ? page * SONG_LIST_PAGE + 1 : 1}>
              {shown.map((song, i) => (
                <SongListRow key={`${tab}-${page}-${i}-${song.song_title}`} song={song} services={services} onChoose={onChoose} />
              ))}
            </ol>
          )}
          {pages > 1 && (
            <div className="song-lists__pages">
              {Array.from({ length: pages }, (_, i) => (
                <button
                  key={i}
                  type="button"
                  className={`song-lists__page${page === i ? " song-lists__page--active" : ""}`}
                  onClick={() => {
                    setPage(i);
                  }}
                >
                  {i * SONG_LIST_PAGE + 1}–{Math.min((i + 1) * SONG_LIST_PAGE, items.length)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// Приоритет песни за столом (2026-10): гость просит поднять свою песню.
// Заявка уходит KJ; песня встаёт первой или второй только после его подтверждения.
function PriorityRequestButton({ token, orderId }) {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState(null);
  async function handleRequest() {
    setBusy(true);
    setError(null);
    try {
      await api.requestOrderPriority(token, orderId);
      setSent(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  if (sent) return <span className="empty-hint"> · Запрос приоритета отправлен KJ</span>;
  return (
    <>
      {error && <span className="banner banner--error">{error}</span>}
      <button type="button" className="link-btn" disabled={busy} onClick={handleRequest}>
        {busy ? "Отправляем…" : "⭐ Поставить первой"}
      </button>
    </>
  );
}

// Уведомление о решении ведущего по замене песни: запоминаем, что гость уже нажал «ОК» (на этом устройстве).
function changeDecisionSeenIds() {
  try { return JSON.parse(localStorage.getItem("change_decision_seen") || "[]"); } catch { return []; }
}
function markChangeDecisionSeen(id) {
  try {
    const ids = changeDecisionSeenIds();
    if (!ids.includes(id)) ids.push(id);
    localStorage.setItem("change_decision_seen", JSON.stringify(ids.slice(-200)));
  } catch { /* браузер не даёт сохранить — уведомление просто покажется ещё раз */ }
}
function changeDecisionText(d) {
  const newText = `«${shortSongText(d.new_song_title || "")}»${d.new_artist ? ` — ${d.new_artist}` : ""}`;
  if (d.status === "approved") {
    if (!d.old_song_title) return `✅ Замена одобрена: теперь ${newText}`;
    const oldText = `«${shortSongText(d.old_song_title)}»${d.old_artist ? ` — ${d.old_artist}` : ""}`;
    return `✅ Замена одобрена: было ${oldText}, стало ${newText}`;
  }
  const oldText = d.old_song_title ? `«${shortSongText(d.old_song_title)}»${d.old_artist ? ` — ${d.old_artist}` : ""}` : "";
  return `❌ Замена отклонена${oldText ? `: песня осталась ${oldText}` : ""}`;
}

function OrderRow({
  order, onFavorite, favoriteBusy,
  token, services, isReplacing, onToggleReplace, onReplace, replaceBusy,
  onCancel, cancelBusy,
  reorder = false, onReordered,
  reorderPickedId = null, onReorderPick,
}) {
  // ДОБАВЛЕНО (2026-10, запрос пользователя): заказ песни прямо из истории —
  // выбор категории и "Заказать снова", с теми же подсказками-морганиями.
  const [reorderServiceId, setReorderServiceId] = useState("");
  const [reorderBusy, setReorderBusy] = useState(false);
  const [reorderError, setReorderError] = useState(null);
  const [reorderDone, setReorderDone] = useState(false);
  const [reorderQueuePos, setReorderQueuePos] = useState(0);
  // Выбор категории и есть заказ (запрос 2026-10): можно передать категорию явно.
  async function handleReorderFromHistory(overrideServiceId) {
    const sid = overrideServiceId !== undefined ? overrideServiceId : reorderServiceId;
    setReorderBusy(true);
    setReorderError(null);
    setReorderDone(false);
    try {
      const created = await createOrderMarked(token, order.song_title, order.artist || null, Number(sid));
      setReorderServiceId("");
      setReorderQueuePos(created?.queue_position ?? 0);
      setReorderDone(true);
      if (onReordered) await onReordered();
    } catch (err) {
      setReorderError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setReorderBusy(false);
    }
  }
  const label = orderStatusLabel(order);
  // ИЗМЕНЕНО (2026-09-20, решение пользователя "Нужно одобрение KJ (запрос
  // → Одобрить/Отклонить)"): "❌ Отменить заказ"/"🔁 Заменить песню" больше
  // не применяют изменение сразу — они создают заявку (OrderChangeRequest
  // на бэкенде), которую должен одобрить/отклонить KJ. Пока по заказу есть
  // неразобранная заявка (order.pending_change_request, см. routes/guest.py
  // ::list_my_orders), обе кнопки скрываются и вместо них показывается
  // статус ожидания — той же формулировкой, что и у заявки на VIP
  // (VipPanel ниже, "Заявка отправлена — ждите решения ведущего."), чтобы
  // не плодить разные фразы для одного и того же по смыслу состояния.
  const pendingRequest = order.pending_change_request;
  const [decisionNoticeHidden, setDecisionNoticeHidden] = useState(false);
  const decision = order.change_decision;
  const showDecision = !!decision && !decisionNoticeHidden && !changeDecisionSeenIds().includes(decision.id);
  return (
    <li className={`order-row status-${order.status}${reorder && reorderPickedId === order.id ? " row-pick-keep" : ""}`}>
      <div className="order-row__song">🎵 {shortSongText(order.song_title)}</div>
      {order.artist && <div className="order-row__artist">🎤 {order.artist}</div>}
      {order.guest_label && <div className="order-row__artist">👤 {order.guest_label}{order.is_mine ? " (вы)" : ""}</div>}
      {order.tone ? (
        <div>
          🎚 Тон <span className="tone-badge">{order.tone > 0 ? `+${order.tone}` : order.tone}</span>
        </div>
      ) : null}
      {label && <div className="order-row__status">{label}</div>}
      {order.error_message && <div className="order-row__error">{order.error_message}</div>}
      <div className="order-row__actions">
        {onFavorite && (
          <button
            type="button"
            className="link-btn"
            disabled={favoriteBusy}
            onClick={() => onFavorite(order)}
          >
            ➕ В избранное
          </button>
        )}
        {/* order.can_replace вычисляется на бэкенде по утверждённой матрице
        замены песни (см. vdj_service.can_replace_order) — это флаг "можно
        ли ВООБЩЕ подать заявку на замену", а не "заказ уже заменён"; сама
        замена происходит только после одобрения KJ (см. pendingRequest
        выше). Фронтенд не дублирует эту логику, только показывает/прячет
        кнопку по флагу. */}
        {!pendingRequest && order.can_replace && (
          <button type="button" className="link-btn" onClick={() => onToggleReplace(order.id)}>
            {isReplacing ? "Свернуть" : "🔁 Заменить песню"}
          </button>
        )}
        {/* ДОБАВЛЕНО (2026-09-20, жалоба "нет возможности удалить"): кнопка
        отмены заказа гостем — показываем по тому же флагу can_replace, что
        и "Заменить песню", потому что backend разрешает подать заявку на
        то и другое ровно для одного и того же набора статусов (PENDING/
        QUEUED, см. vdj_service.CANCELABLE_BY_GUEST_STATUSES == та же
        матрица, что и у can_replace_order) — заводить отдельный флаг
        can_cancel было бы дублированием одной и той же проверки на
        бэкенде. */}
        {order.priority_slot != null && (
          <span className="empty-hint"> · ⭐ приоритет, место {order.priority_slot}</span>
        )}
        {order.priority_requested && order.priority_slot == null && (
          <span className="empty-hint"> · ⭐ запрос приоритета ждёт KJ</span>
        )}
        {!pendingRequest && order.table_no != null && order.priority_slot == null && !order.priority_requested
          && ["pending", "processing", "queued", "error"].includes(order.status) && (
          <PriorityRequestButton token={token} orderId={order.id} />
        )}
        {!pendingRequest && order.can_replace && onCancel && (
          <button
            type="button"
            className="link-btn link-btn--danger"
            disabled={cancelBusy}
            onClick={() => onCancel(order.id)}
          >
            {cancelBusy ? "Отправляем…" : "❌ Отменить заказ"}
          </button>
        )}
      </div>
      {reorder && services.length > 0 && (
        <>
          <ServiceSelect
            services={services}
            value={reorderServiceId}
            onChange={(v) => {
              setReorderServiceId(v);
              setReorderDone(false);
              // Выбрали песню — остальные строки перестают моргать (2026-10-14).
              onReorderPick?.(order.id);
              // Выбор категории сразу отправляет заказ (запрос 2026-10).
              if (v && reorder && !reorderBusy) handleReorderFromHistory(v);
            }}
            disabled={reorderBusy}
            highlight={!reorderPickedId || reorderPickedId === order.id}
            onOpen={() => onReorderPick?.(order.id)}
            onOpenChange={(o) => { if (!o) onReorderPick?.(null); }}
          />
          <div className="favorite-actions">
            <button
              type="button"
              disabled={reorderBusy || !reorderServiceId}
              className={!reorderBusy && reorderServiceId ? "step-blink-fill" : undefined}
              onClick={handleReorderFromHistory}
            >
              {reorderBusy ? "Отправляем…" : "🔁 Заказать снова"}
            </button>
          </div>
          {reorderError && <div className="banner banner--error">{reorderError}</div>}
          {reorderDone && (
            <div className="banner banner--ok">
              {reorderQueuePos > 0
                ? `«${shortSongText(order.song_title)}» — заказ принят, ожидайте свою очередь.`
                : `«${shortSongText(order.song_title)}» — заказ отправлен ✅`}
            </div>
          )}
        </>
      )}
      {showDecision && (
        <div className="banner" style={{ margin: "6px 0" }}>
          {changeDecisionText(decision)}{" "}
          <button
            type="button"
            className="btn-link"
            onClick={() => { markChangeDecisionSeen(decision.id); setDecisionNoticeHidden(true); }}
          >
            ОК
          </button>
        </div>
      )}
      {pendingRequest && (
        <p className="empty-hint order-row__pending-request">
          {pendingRequest.kind === "cancel"
            ? "⏳ Заявка на отмену отправлена — ждите решения ведущего."
            : "⏳ Заявка на замену песни отправлена — ждите решения ведущего."}
        </p>
      )}
    </li>
  );
}

// VIP-панель (Role 3, аудит п.8-9-10-11): "стать VIP" — это заявка,
// которую одобряет KJ, ставя статус на постоянный профиль гостя (ТЗ
// п.45). Старый одноразовый access_code/redeem для входа под VIP на
// другом устройстве удалён целиком вместе с самим механизмом — постоянство
// личности теперь целиком держится на Google (см. GuestAccount), новый
// вход под тем же Google-аккаунтом сам восстанавливает VIP-статус, никакой
// код для этого предъявлять не нужно.
// ИЗМЕНЕНО (запрос пользователя 2026-10-01, "Сообщения" у гостя): раньше
// одна и та же панель показывала и баланс VIP, и кнопку "Стать VIP" для
// ещё не VIP-гостей. Баланс+пополнение переехали в экран "Сообщения" (см.
// VipBalancePanel ниже) — эта панель остаётся на главном экране и теперь
// только про "Стать VIP" (уже VIP-гостям ничего не показывает).
const CRAZY_HIDE_KEY = "crazyHideSungTotal";
function readCrazyHide() { try { const v = localStorage.getItem(CRAZY_HIDE_KEY); return v === null ? null : Number(v); } catch (e) { return null; } }
function writeCrazyHide(value) { try { localStorage.setItem(CRAZY_HIDE_KEY, String(value)); } catch (e) { return; } }
function crazyOfferAllowed(me) { const saved = readCrazyHide(); if (saved === null) return true; if (!me?.crazy_round_size) return false; return (me?.sung_total ?? 0) - saved >= me.crazy_round_size; }

function VipPanel({ token, meInfo, embedded = false }) {
  const [requesting, setRequesting] = useState(false);
  const [requestSent, setRequestSent] = useState(false);
  const [error, setError] = useState(null);

  async function handleRequestVip() {
    setRequesting(true);
    setError(null);
    try {
      await api.requestVip(token);
      setRequestSent(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setRequesting(false);
    }
  }

  if (meInfo.is_vip) return null;

  return (
    <section className={embedded ? "vip-panel profile-finance" : "panel vip-panel"}>
      <h2>⭐ VIP-статус</h2>
      {/* ДОБАВЛЕНО (2026-10-04, запрос пользователя "бот и приложение —
      два отдельных инструмента, что в боте то и в приложении, во вкладку
      VIP надо добавить то, что есть в боте") — перенос locales.py::
      become_vip_text старого бота: фиксированный список из трёх пунктов
      (как в боте — пополнение/кешбек/повтор песен) плюс, если KJ его
      заполнил, свой текст клуба сверху (см. backend/routes/guest.py::me,
      club.vip_description; KJ редактирует его в KJ Panel, вкладка VIP). */}
      {meInfo.vip_description && (
        <p className="empty-hint vip-panel__custom-desc">{meInfo.vip_description}</p>
      )}
      <ul className="vip-benefits-list">
        <li>Пополнение баланса через приложение</li>
        <li>Кешбек с заказов</li>
        <li>Повтор любимых песен</li>
      </ul>
      {error && <div className="banner banner--error">{error}</div>}
      {meInfo.vip_request_pending || requestSent ? (
        <p className="empty-hint">Заявка отправлена — ждите решения ведущего.</p>
      ) : (
        <button type="button" onClick={handleRequestVip} disabled={requesting}>
          {requesting ? "Отправляем…" : "🎟 Стать VIP"}
        </button>
      )}
    </section>
  );
}

// ДОБАВЛЕНО (запрос пользователя 2026-10-01, "Сообщения" у гостя): баланс
// VIP, кэшбэк и кнопка "Запросить пополнение" — раньше часть VipPanel выше,
// теперь отдельная панель, которая показывается только на экране
// "Сообщения" (см. App() ниже, view === "messages") и только VIP-гостям.
function VipBalancePanel({ token, meInfo }) {
  const [requestingTopup, setRequestingTopup] = useState(false);
  const [topupSent, setTopupSent] = useState(false);
  const [topupError, setTopupError] = useState(null);

  async function handleRequestTopup() {
    setRequestingTopup(true);
    setTopupError(null);
    try {
      await api.requestVipTopup(token);
      setTopupSent(true);
    } catch (err) {
      setTopupError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setRequestingTopup(false);
    }
  }

  if (!meInfo.is_vip) return null;

  return (
    <section className="panel vip-panel vip-panel--active">
      <h2>⭐ VIP-профиль</h2>
      <div className="vip-stat-row">
        <span>Баланс</span>
        <strong>{meInfo.vip.balance.toFixed(2)}</strong>
      </div>
      <div className="vip-stat-row">
        <span>Кэшбэк</span>
        <strong>{meInfo.vip.cashback_percent}%</strong>
      </div>
      {meInfo.vip_balance_blocked && (
        <>
          <div className="banner banner--error">Пополните баланс, чтобы заказывать новые песни.</div>
          {topupError && <div className="banner banner--error">{topupError}</div>}
          {meInfo.vip_topup_pending || topupSent ? (
            <p className="empty-hint">Запрос на пополнение отправлен — ведущий уже знает.</p>
          ) : (
            <button type="button" onClick={handleRequestTopup} disabled={requestingTopup}>
              {requestingTopup ? "Отправляем…" : "Запросить пополнение"}
            </button>
          )}
        </>
      )}
    </section>
  );
}

// Финансы/история транзакций (Role 3, старое: handlers/vip.py::vip_finances
// — там 4 отдельные секции по типу с промежуточными итогами каждая, здесь
// по принятому решению единая хронологическая лента, см. отчёт по
// Finance/cashback history). Показываем только VIP-гостям — у обычных
// гостей эта лента всегда пуста (транзакции существуют только у VIP).
function VipHistoryPanel({ token, embedded = false }) {
  const [transactions, setTransactions] = useState([]);
  const [error, setError] = useState(null);
  const [loaded, setLoaded] = useState(false);
  // ДОБАВЛЕНО (2026-09-26, запрос пользователя): раньше вся лента операций
  // сразу разворачивалась под заголовком — на экране гостя это занимало
  // много места без необходимости. Теперь список свёрнут по умолчанию и
  // раскрывается только по клику на сам заголовок "Финансы".
  const [open, setOpen] = useState(false);
  // ДОБАВЛЕНО (2026-10, запрос пользователя: "Финансы: Сегодня / Неделя /
  // Месяц / Год") — период, за который показываются операции.
  const [periodDays, setPeriodDays] = useState(7);

  const refresh = useCallback(async () => {
    try {
      const data = await api.listVipTransactions(token, periodDays);
      setTransactions(data);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setLoaded(true);
    }
  }, [token, periodDays]);

  // Поллинг, а не разовая загрузка — баланс/история меняются асинхронно
  // (ручная корректировка KJ, завершение песни с кэшбэком), у Guest App
  // нет WebSocket-подключения (см. комментарий у POLL_*_MS выше). Тот же
  // принятый oxlint "set-state-in-effect" случай, что и в остальных
  // поллинг-панелях этого файла.
  useEffect(() => {
    refresh();
    const id = setInterval(refresh, POLL_VIP_TRANSACTIONS_MS);
    return () => clearInterval(id);
  }, [refresh]);

  if (!loaded) return null;

  return (
    <section className={embedded ? "vip-history-panel profile-finance" : "panel vip-history-panel"}>
      <h2
        className="collapsible-header"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen((prev) => !prev);
          }
        }}
      >
        🧾 Финансы
        <span className="collapsible-caret">{open ? "Закрыть ▲" : "Открыть ▼"}</span>
      </h2>
      {open && (
        <>
          <ClearStatsControl
            onClear={async (period) => {
              await api.clearMyHistory(token, "finance", period);
              await refresh();
            }}
          />
          <div className="order-history-periods">
            {[
              { label: "Сегодня", days: 1 },
              { label: "Неделя", days: 7 },
              { label: "Месяц", days: 30 },
              { label: "Год", days: 365 },
            ].map((p) => (
              <button
                key={p.days}
                type="button"
                className={`link-btn${periodDays === p.days ? " order-history-periods__active" : ""}`}
                onClick={() => setPeriodDays(p.days)}
              >
                {p.label}
              </button>
            ))}
          </div>
          {error && <div className="banner banner--error">{error}</div>}
          {transactions.length === 0 ? (
            <p className="empty-hint">За этот период операций по счёту нет.</p>
          ) : (
            <ul className="order-list">
              {transactions.map((tx) => {
                const meta = TX_TYPE_META[tx.type] || { icon: "•", label: tx.type, sign: "" };
                return (
                  <li key={tx.id} className="order-row vip-tx-row">
                    <div className="vip-tx-row__main">
                      <span>{meta.icon} {meta.label}</span>
                      <strong className={meta.sign === "+" ? "vip-tx-amount--credit" : "vip-tx-amount--debit"}>
                        {meta.sign}{tx.amount.toFixed(2)}
                      </strong>
                    </div>
                    {tx.description && <div className="order-row__artist">{tx.description}</div>}
                    <div className="order-row__status">{new Date(tx.created_at).toLocaleString()}</div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function FavoritesPanel({ token, services, onOrdered, orderingDisabled, embedded = false, onPickingChange, onQuickPick, onClose }) {
  const [favorites, setFavorites] = useState([]);
  const [error, setError] = useState(null);
  const [orderMessage, setOrderMessage] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [serviceSelections, setServiceSelections] = useState({});
  // ДОБАВЛЕНО (2026-10): тон для каждой строки избранного — { [id]: { on, tone } }.
  const [toneSelections, setToneSelections] = useState({});
  // Избранное, где уже начали выбирать категорию — у остальных строк подсказка-мигание гаснет (2026-10-14).
  const [pickedFavoriteId, setPickedFavoriteId] = useState(null);
  // Строка избранного, у которой сейчас открыт выбор категории (на экране остаётся только она).
  const [pickingFavId, setPickingFavId] = useState(null);
  useEffect(() => {
    onPickingChange?.(pickingFavId != null);
  }, [pickingFavId]);
  useEffect(() => () => onPickingChange?.(false), []);
  // ДОБАВЛЕНО (2026-10, запрос пользователя "раздел избранное должен
  // открываться, там может быть много песен") — раздел свёрнут по
  // умолчанию и раскрывается по нажатию на заголовок (тот же приём, что и
  // у "Финансы" ниже, .collapsible-header).
  const [open, setOpen] = useState(false);
  // ДОБАВЛЕНО (2026-11): галочки для массового выбора и список песен, раскрытых кнопкой "Заказать".
  const [checkedFav, setCheckedFav] = useState({});
  const [openFavIds, setOpenFavIds] = useState([]);
  function toggleOpenFav(id) {
    if (openFavIds.includes(id)) {
      setOpenFavIds([]);
      return;
    }
    const checkedIds = favorites.filter((x) => checkedFav[x.id]).map((x) => x.id);
    setOpenFavIds(checkedIds.includes(id) && checkedIds.length > 0 ? checkedIds : [id]);
  }

  const refresh = useCallback(async () => {
    try {
      const data = await api.listFavorites(token);
      setFavorites(data);
    } catch {
      // Список избранного не критичен для основного потока заказа.
    }
  }, [token]);

  // Опрос, а не разовая загрузка: добавление в избранное происходит из
  // OrderRow в родительском App (кнопка "В избранное" под заказом), у
  // которого нет прямой ссылки на состояние этой панели — без периодического
  // опроса свежедобавленная песня не появилась бы в списке до перезагрузки
  // страницы. Тот же принятый oxlint "set-state-in-effect" случай, что и в
  // ChatPanel/опросе заказов/очереди/профиля выше (нет WebSocket у Guest App).
  useEffect(() => {
    refresh();
    const id = setInterval(refresh, POLL_FAVORITES_MS);
    return () => clearInterval(id);
  }, [refresh]);

  async function handleReorder(favoriteId, overrideServiceId) {
    const serviceId = overrideServiceId !== undefined ? overrideServiceId : serviceSelections[favoriteId];
    if (!serviceId) return;
    setBusyId(favoriteId);
    setError(null);
    setOrderMessage(null);
    try {
      const rowTone = toneSelections[favoriteId];
      const toneValue = rowTone && rowTone.on && rowTone.tone != null ? rowTone.tone : null;
      const created = await api.reorderFavorite(token, favoriteId, Number(serviceId), toneValue);
      const pos = created?.queue_position ?? 0;
      const title = favorites.find((x) => x.id === favoriteId)?.song_title || "Песня";
      setOrderMessage(`«${title}» — заказ принят, ожидайте свою очередь ✅`);
      setServiceSelections((prev) => {
        const next = { ...prev };
        delete next[favoriteId];
        return next;
      });
      setToneSelections((prev) => {
        const next = { ...prev };
        delete next[favoriteId];
        return next;
      });
      await onOrdered();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  function setRowTone(favoriteId, value) {
    setToneSelections((prev) => ({ ...prev, [favoriteId]: { on: true, tone: value } }));
  }

  async function handleDelete(favoriteId) {
    setBusyId(favoriteId);
    try {
      await api.deleteFavorite(token, favoriteId);
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className={`favorites-panel pick-scope ${embedded ? "profile-finance" : "panel"}${pickingFavId != null ? " favorites-panel--picking" : ""}`}>
      {embedded ? (
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <h2 style={{ margin: 0 }}>Избранное ({favorites.length})</h2>
          {onClose ? <button type="button" className="link-btn" onClick={onClose}>Закрыть</button> : null}
        </div>
      ) : (
      <h2
        className="collapsible-header"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen((prev) => !prev);
          }
        }}
      >
        Избранное ({favorites.length})
        <span className="collapsible-caret">{open ? "Закрыть ▲" : "Открыть ▼"}</span>
      </h2>
      )}
      {error && <div className="banner banner--error">{error}</div>}
      {orderMessage && <div className="banner banner--ok">{orderMessage}</div>}
      {!open && !embedded ? null : favorites.length === 0 ? (
        <p className="empty-hint">Пока пусто — добавляйте песни из "Моих заказов".</p>
      ) : (
        <ul className="order-list">
          {favorites.map((f) => (
            <li key={f.id} className={`order-row${pickingFavId === f.id ? " row-pick-keep" : ""}`}>
              <div className="order-row__song" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  type="checkbox"
                  checked={!!checkedFav[f.id]}
                  onChange={(e) => setCheckedFav((prev) => ({ ...prev, [f.id]: e.target.checked }))}
                />
                <span>🎵 {shortSongText(f.song_title)}</span>
                <button type="button" className="link-btn" style={{ marginLeft: "auto" }} onClick={() => toggleOpenFav(f.id)}>
                  {openFavIds.includes(f.id) ? "Свернуть" : "Заказать"}
                </button>
              </div>
              {f.artist && <div className="order-row__artist">🎤 {f.artist}</div>}
              {openFavIds.includes(f.id) && (
              <>
              {services.length > 0 && (
                <ServiceSelect
                  quickPick
                  services={services}
                  value={serviceSelections[f.id] || ""}
                  onChange={(v) => {
                    // Кнопки "Петь караоке" / "Слушать песню": песня и категория уходят в большую форму заказа, дальше стандартный путь.
                    const pickedSvc = services.find((x) => String(x.id) === String(v));
                    // ДОБАВЛЕНО (2026-11-27): отмеченную галочкой песню «Петь караоке» заказываем сразу, список не закрываем.
                    if (v && pickedSvc && onQuickPick && (/^EX\w*CLUSIVE$/i.test((pickedSvc.name || "").trim()) || (/^KARAOKE$/i.test((pickedSvc.name || "").trim()) && !checkedFav[f.id]))) {
                      onQuickPick(f, v);
                      return;
                    }
                    setServiceSelections((prev) => ({ ...prev, [f.id]: v }));
                    // Выбор категории сразу отправляет заказ (запрос 2026-10).
                    const tsel = toneSelections[f.id];
                    if (v && !orderingDisabled && busyId !== f.id && !(tsel && tsel.on && tsel.tone == null)) {
                      handleReorder(f.id, v);
                    }
                  }}
                  disabled={busyId === f.id || orderingDisabled}
                  highlight={!orderingDisabled && (!pickedFavoriteId || pickedFavoriteId === f.id)}
                  onOpen={() => setPickedFavoriteId(f.id)}
                  onOpenChange={(o) => setPickingFavId(o ? f.id : null)}
                  onCancel={() => setPickedFavoriteId(null)}
                />
              )}
              <div className="tone-picker">
                <label className="tone-picker__check">
                  <input
                    type="checkbox"
                    checked={!!(toneSelections[f.id] && toneSelections[f.id].on)}
                    disabled={busyId === f.id || orderingDisabled}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setToneSelections((prev) => ({
                        ...prev,
                        [f.id]: { on, tone: on ? (prev[f.id] && prev[f.id].tone) ?? null : null },
                      }));
                    }}
                  />
                  🎚 Тон
                  {toneSelections[f.id] && toneSelections[f.id].on && toneSelections[f.id].tone != null ? (
                    <span className="tone-badge">
                      {toneSelections[f.id].tone > 0 ? `+${toneSelections[f.id].tone}` : toneSelections[f.id].tone}
                    </span>
                  ) : null}
                  {toneSelections[f.id] && toneSelections[f.id].on && toneSelections[f.id].tone == null ? (
                    <span className="tone-picker__hint">выберите</span>
                  ) : null}
                </label>
                {toneSelections[f.id] && toneSelections[f.id].on && (
                  <div className="tone-picker__row">
                    <div className="tone-picker__side">
                      {[-6, -5, -4, -3, -2, -1].map((t) => (
                        <button key={t} type="button" className={`tone-picker__btn${toneSelections[f.id].tone === t ? " tone-picker__btn--active" : ""}`} disabled={busyId === f.id || orderingDisabled} onClick={() => setRowTone(f.id, t)}>
                          {t}
                        </button>
                      ))}
                    </div>
                    <div className="tone-picker__side">
                      {[1, 2, 3, 4, 5, 6].map((t) => (
                        <button key={t} type="button" className={`tone-picker__btn${toneSelections[f.id].tone === t ? " tone-picker__btn--active" : ""}`} disabled={busyId === f.id || orderingDisabled} onClick={() => setRowTone(f.id, t)}>
                          +{t}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
              <div className="favorite-actions">
                <button
                  type="button"
                  disabled={busyId === f.id || orderingDisabled || !serviceSelections[f.id]}
                  className={
                    busyId !== f.id && !orderingDisabled && serviceSelections[f.id] ? "step-blink-fill" : undefined
                  }
                  onClick={() => handleReorder(f.id)}
                  title={orderingDisabled ? "Недоступно, пока вы не одобренный участник группового стола" : undefined}
                >
                  🔁 Заказать снова
                </button>
                <button
                  type="button"
                  className="link-btn"
                  disabled={busyId === f.id}
                  onClick={() => handleDelete(f.id)}
                >
                  🗑 Удалить
                </button>
              </div>
              </>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

// Поиск по каталогу клуба (Role 3/4/5, аудит п.1). Каталог заполняется
// только через CSV-импорт KJ (POST /api/kj/songs/import) — как и в старом
// боте, синхронизации с VirtualDJ нет. Выбор результата не создаёт заказ
// сам по себе (в отличие от старого инлайн-поиска Telegram, где выбор
// вставлял текст в чат) — здесь это просто заполняет форму заказа ниже,
// потому что в Guest App нет аналога "отправить сообщение в чат боту": сам
// алгоритм поиска (подстрока/сортировка/лимит 50) перенесён 1:1, а способ
// передать выбор в форму — необходимая адаптация под веб-UI, не новая
// бизнес-логика поиска.
//
// РЕШЕНИЕ ПОЛЬЗОВАТЕЛЯ (2026-09): этот компонент больше НЕ показывается
// гостю нигде в интерфейсе — практика показала, что каталог клуба обычно
// пуст (пока KJ не загрузит CSV), из-за чего гость видит только "ничего не
// найдено" и путает это с поломкой. Убрано намеренно только само поле у
// гостя — сама возможность (поиск по каталогу, импорт CSV у KJ) оставлена
// в коде на будущее, ничего не удалялось из backend. Компонент оставлен
// неиспользуемым сознательно (см. предупреждение линтера "не используется"
// — это ожидаемо), а не забыт.
const SEARCH_DEBOUNCE_MS = 300;

function SongSearch({ token, onPick }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);

  // oxlint "set-state-in-effect" — принятый случай, как и у остальных
  // опросов выше: этот эффект синхронизирует результаты поиска с внешней
  // системой (backend), реагируя на изменение query, а не на прямое
  // событие ввода (нужен debounce через setTimeout, не в обработчике).
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setSearching(false);
      return undefined;
    }
    setSearching(true);
    let cancelled = false;
    const id = setTimeout(async () => {
      try {
        const data = await api.searchSongs(token, q);
        if (!cancelled) setResults(data);
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(id);
    };
  }, [query, token]);

  return (
    <div className="song-search">
      <input
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="🔍 Поиск по каталогу клуба"
      />
      {searching && <p className="empty-hint">Ищем…</p>}
      {!searching && query.trim() && results.length === 0 && (
        <p className="empty-hint">Ничего не найдено в каталоге клуба.</p>
      )}
      {results.length > 0 && (
        <ul className="song-search__results">
          {results.map((s) => (
            <li key={s.id} className={s.ordered_today ? "song-search__item--ordered" : undefined}>
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  onPick(s);
                  setQuery("");
                  setResults([]);
                }}
              >
                🎵 {s.artist ? `${s.title} — ${s.artist}` : s.title}
                {s.ordered_today && <span className="song-search__ordered-badge"> · уже заказана сегодня</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Поиск песни тремя способами (Role 3/4/5). Раньше это было одно окошко
// свободного текста (AiSearch) — гость мог вставить туда же ссылку, и
// backend сам определял, что это ссылка, а не описание (см.
// backend/services/ai_search_service.py::_looks_like_link/_resolve_link).
// По просьбе пользователя (2026-09) это теперь явные три кнопки-режима, а
// не спрятанное автоопределение: гость сам выбирает, чем ищет. "Ссылка" и
// "ИИ-поиск" отправляют текст в тот же самый эндпоинт api.aiSearchSongs —
// вся разница только в подсказке и плейсхолдере, backend не поменялся.
// "Скриншот" (2026-09) отправляет картинку в отдельный эндпоинт
// api.screenshotSearchSongs — Клод сам смотрит на картинку
// (backend/services/ai_search_service.py::_ask_claude_vision) и определяет
// название/исполнителя, дальше поиск в iTunes идёт так же, как у двух
// других режимов.
const FINDER_MODES = [
  { key: "text", label: "🤖 ИИ-поиск" },
  { key: "link", label: "🔗 Ссылка" },
  { key: "screenshot", label: "📷 Скриншот" },
];
// Временно скрыт ИИ-поиск (кнопка «🤖 ИИ-поиск» не показывается). Код не удалён: чтобы вернуть, поставить false.
const AI_SEARCH_HIDDEN = true;
// Временно убраны категории в форме «Заказ караоке»: заказ идёт в обычное караоке после подтверждения цены.
const CATEGORIES_HIDDEN = true;

// Категория для заказов вручную по ссылке (EXCLUSIVE): та же, что у заказа по ссылке — признак link_default в панели KJ.
function isExclusiveCategory(s) {
  return !!s?.link_default;
}

// Значок YouTube рядом с кнопкой "Ссылка" (запрос 2026-10-27): красная плашка с белым треугольником.
// Время, когда гость ушёл в YouTube: по возврату в приложение показываем кнопку вставки.
let youtubeOpenedAt = 0;
// После перехода в YouTube: когда гость вернулся в приложение, открываем короткое окно со вставкой ссылки.
let ytAwaitReturn = false;
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && ytAwaitReturn && Date.now() - youtubeOpenedAt > 1500) {
      ytAwaitReturn = false;
      window.dispatchEvent(new Event("kp-yt-return"));
    }
  });
}

// Большая кнопка "Вставить скопированную ссылку": появляется, когда гость вернулся из YouTube.
function PasteFromYoutubeButton({ onPaste }) {
  const [show, setShow] = useState(false);
  const [msg, setMsg] = useState(null);
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === "visible" && youtubeOpenedAt && Date.now() - youtubeOpenedAt > 1500) setShow(true);
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
  if (!show) return null;
  async function paste() {
    try {
      const txt = (await navigator.clipboard.readText()).trim();
      if (/^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\/\S+/i.test(txt)) {
        setShow(false);
        setMsg(null);
        onPaste(txt);
      } else {
        setMsg("В буфере пока нет ссылки с YouTube. Скопируйте адрес в браузере и нажмите кнопку снова.");
      }
    } catch {
      setMsg("Не удалось вставить. Вставьте ссылку вручную в поле ниже.");
    }
  }
  return (
    <div>
      <button type="button" onClick={paste} style={{ display: "block", width: "100%", padding: "16px", borderRadius: 12, border: "none", background: "#ffb020", color: "#1d1f25", fontWeight: 800, fontSize: 18, cursor: "pointer", margin: "8px 0" }}>
        📋 Вставить скопированную ссылку
      </button>
      {msg && <div style={{ fontSize: 14, color: "#ffb020", marginBottom: 8 }}>{msg}</div>}
    </div>
  );
}

function YoutubeBadge({ onLink = null, karaokeChecked = false, onKaraokeChange = null }) {
  // Плашка с подсказкой перед YouTube. Галочка "Больше не показывать" запоминается на телефоне:
  // тогда при следующем нажатии сразу открывается YouTube.
  const HIDE_KEY = "kp_youtube_hint_hide";
  const [plateOpen, setPlateOpen] = useState(false);
  // Сначала маленькое окно с двумя кнопками: «Найти в YouTube» и «Как найти».
  const [menuOpen, setMenuOpen] = useState(false);
  const [dontShow, setDontShow] = useState(false);
  // Ссылка, вставленная прямо в окно «Как найти»: уходит в поиск песни, как обычная вставка.
  const [linkDraft, setLinkDraft] = useState("");
  // Короткое окно после возврата из YouTube: только поле ссылки, галочка караоке и «Назад».
  const [shortOpen, setShortOpen] = useState(false);
  useEffect(() => {
    const onReturn = () => { setMenuOpen(false); setPlateOpen(false); setShortOpen(true); };
    window.addEventListener("kp-yt-return", onReturn);
    return () => window.removeEventListener("kp-yt-return", onReturn);
  }, []);
  const isAndroid = typeof navigator !== "undefined" && /android/i.test(navigator.userAgent || "");
  function isHidden() {
    try { return window.localStorage.getItem(HIDE_KEY) === "1"; } catch { return false; }
  }
  function openYoutube() {
    youtubeOpenedAt = Date.now();
    ytAwaitReturn = true;
    setPlateOpen(false);
    setMenuOpen(false);
    if (isAndroid) {
      window.location.href = "intent://www.youtube.com/results?search_query=#Intent;scheme=https;package=com.android.chrome;end";
    } else {
      window.open("https://www.youtube.com/results?search_query=", "_blank", "noopener,noreferrer");
    }
  }
  function onBadgeClick(e) {
    e.stopPropagation();
    e.preventDefault();
    if (isHidden()) openYoutube();
    else { setMenuOpen(true); }
  }
  function onFind() {
    if (dontShow) { try { window.localStorage.setItem(HIDE_KEY, "1"); } catch { /* браузер не дал сохранить */ } }
    openYoutube();
  }
  const menu = menuOpen ? createPortal(
    <div
      role="dialog"
      aria-modal="true"
      onClick={(e) => e.stopPropagation()}
      style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
    >
      <div style={{ background: "#1d1f25", color: "#fff", border: "2px solid #ffb020", borderRadius: 12, padding: 20, maxWidth: 420, width: "100%" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <button type="button" onClick={() => { setMenuOpen(false); openYoutube(); }} style={{ background: "#2e7d32", color: "#fff", border: "none", borderRadius: 8, padding: "12px 16px", fontWeight: 600, width: "100%", fontSize: 16, cursor: "pointer" }}>
            Найти в YouTube
          </button>
          <button type="button" onClick={() => { setMenuOpen(false); setDontShow(false); setPlateOpen(true); }} style={{ background: "#3a3f4b", color: "#fff", border: "1px solid #6b7280", borderRadius: 8, padding: "12px 16px", fontWeight: 600, width: "100%", fontSize: 16, cursor: "pointer" }}>
            Как найти
          </button>
          <button type="button" className="btn-link" onClick={() => setMenuOpen(false)} style={{ marginTop: 4 }}>
            Отмена
          </button>
        </div>
      </div>
    </div>,
    document.body
  ) : null;
  const plate = plateOpen ? createPortal(
    <div
      role="dialog"
      aria-modal="true"
      onClick={() => setPlateOpen(false)}
      style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
    >
      <div onClick={(e) => e.stopPropagation()} style={{ background: "#1d1f25", color: "#fff", border: "2px solid #ffb020", borderRadius: 12, padding: 20, maxWidth: 420, width: "100%", maxHeight: "calc(100dvh - 32px)", overflowY: "auto", WebkitOverflowScrolling: "touch", boxSizing: "border-box", position: "relative" }}>
        <button type="button" aria-label="Закрыть" onClick={() => setPlateOpen(false)} style={{ position: "absolute", top: 8, right: 10, background: "transparent", border: "none", color: "#9ca3af", fontSize: 22, cursor: "pointer", lineHeight: 1 }}>✕</button>
        <div style={{ fontSize: 16, marginBottom: 14, lineHeight: 1.45 }}>
          Откройте YouTube в браузере (не в приложении). Найдите песню, скопируйте адрес из строки браузера и вставьте его в поле «Вставьте ссылку на песню с YouTube».
        </div>
        {/* Три шага для «Как найти». */}
        <div style={{ marginBottom: 14 }}>
          <div style={{ fontSize: 14, color: "#e8eaed", marginBottom: 6 }}>1. Нажмите «Поделиться» под видео:</div>
          <img src="/yt/share.jpg" alt="Кнопка «Поделиться» под видео" style={{ width: "100%", borderRadius: 8, border: "2px solid #ffb020", marginBottom: 12 }} />
          <div style={{ fontSize: 14, color: "#e8eaed", marginBottom: 6 }}>2. Нажмите «Копировать»:</div>
          <img src="/yt/copy.jpg" alt="Окно «Поделиться» со ссылкой и кнопкой «Копировать»" style={{ width: "100%", borderRadius: 8, border: "2px solid #ffb020", marginBottom: 12 }} />
          <div style={{ fontSize: 14, color: "#e8eaed", marginBottom: 6 }}>3. Вставьте скопированную ссылку сюда, в поле:</div>
          <input
            type="url"
            value={linkDraft}
            placeholder="🔗 Вставьте ссылку на песню с YouTube"
            onChange={(e) => {
              const v = e.target.value;
              setLinkDraft(v);
              if (onLink && /^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\/\S+/i.test(v.trim())) {
                setPlateOpen(false);
                setLinkDraft("");
                onLink(v.trim());
              }
            }}
            style={{ width: "100%", boxSizing: "border-box", background: "#0f1115", borderRadius: 10, padding: "10px 12px", color: "#fff", fontSize: 14, border: "2px solid #ffb020", outline: "none" }}
          />
        </div>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 14, marginBottom: 14, cursor: "pointer" }}>
          <input type="checkbox" checked={dontShow} onChange={(e) => setDontShow(e.target.checked)} />
          Больше не показывать
        </label>
        <button type="button" onClick={onFind} style={{ background: "#2e7d32", color: "#fff", border: "none", borderRadius: 8, padding: "10px 16px", fontWeight: 600, width: "100%", fontSize: 16, cursor: "pointer" }}>
          Понял
        </button>
        <button type="button" onClick={() => setPlateOpen(false)} style={{ background: "transparent", color: "#9ca3af", border: "1px solid #4b5563", borderRadius: 8, padding: "10px 16px", width: "100%", fontSize: 15, marginTop: 10, cursor: "pointer" }}>
          Закрыть
        </button>
      </div>
    </div>,
    document.body
  ) : null;
  const shortPlate = shortOpen ? createPortal(
    <div role="dialog" aria-modal="true" onClick={() => setShortOpen(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: "#1d1f25", color: "#fff", border: "2px solid #ffb020", borderRadius: 12, padding: 20, maxWidth: 420, width: "100%", boxSizing: "border-box" }}>
        <div style={{ fontSize: 16, marginBottom: 12 }}>Вставьте ссылку на песню с YouTube:</div>
        <input
          type="url"
          autoFocus
          value={linkDraft}
          placeholder="🔗 Вставьте ссылку на песню с YouTube"
          onChange={(e) => {
            const v = e.target.value;
            setLinkDraft(v);
            if (onLink && /^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\/\S+/i.test(v.trim())) {
              setShortOpen(false);
              setLinkDraft("");
              onLink(v.trim());
            }
          }}
          style={{ width: "100%", boxSizing: "border-box", background: "#0f1115", borderRadius: 10, padding: "10px 12px", color: "#fff", fontSize: 14, border: "2px solid #ffb020", outline: "none" }}
        />
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 15, margin: "14px 0", cursor: "pointer" }}>
          <input type="checkbox" checked={karaokeChecked} onChange={(e) => { if (onKaraokeChange) onKaraokeChange(e.target.checked); }} />
          Отметьте, если хотите караоке вариант
        </label>
        <button type="button" onClick={() => setShortOpen(false)} style={{ background: "transparent", color: "#9ca3af", border: "1px solid #4b5563", borderRadius: 8, padding: "10px 16px", width: "100%", fontSize: 15, cursor: "pointer" }}>
          Назад
        </button>
      </div>
    </div>,
    document.body
  ) : null;
  return (
    <>
      <span
        role="link"
        tabIndex={0}
        aria-label="Открыть YouTube"
        onClick={onBadgeClick}
        style={{ display: "inline-flex", cursor: "pointer", verticalAlign: "middle", marginLeft: 6 }}
      >
        <svg className="youtube-badge" viewBox="0 0 24 17" width="26" height="18" aria-hidden="true">
          <rect width="24" height="17" rx="4" fill="#FF0000" />
          <path d="M9.5 4.6v7.8L16 8.5z" fill="#FFFFFF" />
        </svg>
      </span>
      {menu}
      {plate}
      {shortPlate}
    </>
  );
}

// Скриншот с телефона может весить несколько мегабайт — сжимаем через
// canvas перед отправкой (быстрее для гостя на мобильном интернете и не
// упирается в лимит размера картинки у Claude API). Результат — всегда
// JPEG, независимо от исходного формата (PNG со скриншота и так почти
// всегда без прозрачности, а на распознавание текста Клодом это не влияет).
const SCREENSHOT_MAX_DIM = 1280;
const SCREENSHOT_JPEG_QUALITY = 0.82;

function resizeImageToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Не удалось прочитать файл"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Не удалось открыть изображение"));
      img.onload = () => {
        let { width, height } = img;
        if (width > SCREENSHOT_MAX_DIM || height > SCREENSHOT_MAX_DIM) {
          if (width >= height) {
            height = Math.round((height * SCREENSHOT_MAX_DIM) / width);
            width = SCREENSHOT_MAX_DIM;
          } else {
            width = Math.round((width * SCREENSHOT_MAX_DIM) / height);
            height = SCREENSHOT_MAX_DIM;
          }
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        canvas.getContext("2d").drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL("image/jpeg", SCREENSHOT_JPEG_QUALITY);
        const base64 = dataUrl.split(",")[1];
        if (!base64) {
          reject(new Error("Не удалось обработать изображение"));
          return;
        }
        resolve({ base64, mediaType: "image/jpeg" });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

const TYPING_PHRASES = ["Рюмка водки", "Лепс", "Oriunde ai fi", "Balan"];
// Подсказки набора в поля "Простого поиска" (запрос 2026-10-28).
const SIMPLE_NAME_PHRASES = ["Рюмка водки", "Oriunde ai fi"];
const SIMPLE_ARTIST_PHRASES = ["Лепс", "Balan"];

function useTypingPlaceholder(phrases, enabled) {
  const [hint, setHint] = useState("");
  useEffect(() => {
    if (!enabled) { setHint(""); return; }
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setHint(phrases[0]);
      return;
    }
    let phraseIdx = 0, charIdx = 0, deleting = false, timer;
    const tick = () => {
      const phrase = phrases[phraseIdx];
      if (!deleting) {
        charIdx++;
        setHint(phrase.slice(0, charIdx));
        if (charIdx === phrase.length) { deleting = true; timer = setTimeout(tick, 1800); return; }
        timer = setTimeout(tick, 70);
      } else {
        charIdx--;
        setHint(phrase.slice(0, charIdx));
        if (charIdx === 0) { deleting = false; phraseIdx = (phraseIdx + 1) % phrases.length; timer = setTimeout(tick, 400); return; }
        timer = setTimeout(tick, 40);
      }
    };
    timer = setTimeout(tick, 400);
    return () => clearTimeout(timer);
  }, [enabled, phrases]);
  return hint;
}

function AiSearch({ token, onPick, onScreenshotHelp, extra = null, onExtra, onSuggestOther, onSearchStart, onAiStatus, onConfirmChange, active = false, showProfileTabs = true, showExtraRow = true, initialMode = "link", karaokeChecked = false, onKaraokeChange = null }) {
  // "Не эта" под найденной песней: подсказываем другие способы — моргают "Ссылка" и "Скриншот".
  const [suggestOther, setSuggestOther] = useState(false);
  const [karaokeBlink, setKaraokeBlink] = useState(false);
  const [fingerVisible, setFingerVisible] = useState(false);
  const [karaokeFinger, setKaraokeFinger] = useState(null);
  const karaokeInputRef = useRef(null);
  // Неудачный поиск — пусть ещё моргает поле "Название песни" (запрос пользователя 2026-10).
  useEffect(() => {
    if (onSuggestOther) onSuggestOther(suggestOther);
  }, [suggestOther, onSuggestOther]);
  // initialMode: EXCLUSIVE выбран вручную — поле для ссылки открывается сразу (запрос 2026-10-27).
  const [mode, setMode] = useState(initialMode);
  const [text, setText] = useState("");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searched, setSearched] = useState(false);
  // Палец 👆 у поля «Вставьте ссылку на песню с YouTube» — пока поле пустое (как у остальных полей).
  const linkInputRef = useRef(null);
  const [linkFingerBox, setLinkFingerBox] = useState(null);
  const linkFingerOn = mode === "link" && !text.trim() && !searching && !karaokeBlink;
  useEffect(() => {
    if (!linkFingerOn) { setLinkFingerBox(null); return undefined; }
    const place = () => {
      // Палец показывает на значок YouTube рядом с «Ссылка»; если его нет — на поле ввода.
      const badge = document.querySelector('[aria-label="Открыть YouTube"]');
      if (badge) {
        const r = badge.getBoundingClientRect();
        setLinkFingerBox({ left: r.left + r.width / 2, top: r.bottom + 2 });
        return;
      }
      const el = linkInputRef.current;
      if (!el) { setLinkFingerBox(null); return; }
      const r = el.getBoundingClientRect();
      setLinkFingerBox({ left: r.left + 10, top: r.bottom - 6 });
    };
    const t = setTimeout(place, 300);
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      clearTimeout(t);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [linkFingerOn]);
  const [error, setError] = useState(null);
  const screenshotInputRef = useRef(null);
  // Пока гость подтверждает найденную песню ("Эта? / Не эта"), на экране только она.
  useEffect(() => {
    if (onConfirmChange) onConfirmChange(results.length > 0);
  }, [results.length, onConfirmChange]);

  function switchMode(nextMode) {
    setMode(nextMode);
    setText("");
    setResults([]);
    setSearched(false);
    setError(null);
    if (screenshotInputRef.current) screenshotInputRef.current.value = "";
  }

  async function handleScreenshotChange(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    if (onSearchStart) onSearchStart();
    setSearching(true);
    setError(null);
    setSearched(false);
    setResults([]);
    try {
      const { base64, mediaType } = await resizeImageToBase64(file);
      const data = await api.screenshotSearchSongs(token, base64, mediaType);
      setResults(data);
      setSearched(true);
      // Не нашли — подсказываем другие способы (моргают "Ссылка" и "Скриншот").
      if (!data || data.length === 0) setSuggestOther(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
      setSuggestOther(true);
    } finally {
      setSearching(false);
      event.target.value = "";
    }
  }

  // Ссылка YouTube уходит прямо в карточку заказа: без кнопки "Найти" и без списка (запрос 2026-10-28).
  const linkTimer = useRef(null);
  async function sendLinkToCard(url) {
    setSearching(true);
    setError(null);
    try {
      const data = await api.aiSearchSongs(token, url);
      if (data && data.length > 0) {
        setText("");
        setKaraokeBlink(true);
        const kr = karaokeInputRef.current ? karaokeInputRef.current.getBoundingClientRect() : null;
        if (kr) setKaraokeFinger({ left: kr.left + 10, top: kr.bottom - 6 });
        for (let i = 0; i < 6; i++) {
          setFingerVisible(i % 2 === 0);
          await new Promise((r) => setTimeout(r, 500));
        }
        setFingerVisible(false);
        setKaraokeBlink(false);
        onPick({ ...data[0], link: url });
      } else {
        setError("По этой ссылке не удалось определить песню — проверьте, что это ссылка на конкретный трек.");
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setSearching(false);
    }
  }
  function onInputTyped(value) {
    setText(value);
    clearTimeout(linkTimer.current);
    if (mode === "link" && /^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\/\S+/i.test(value.trim())) {
      linkTimer.current = setTimeout(() => sendLinkToCard(value.trim()), 500);
    }
  }

  async function handleSearch(event) {
    event.preventDefault();
    if (!text.trim()) return;
    // Режим "Ссылка": принимаем только ссылку с YouTube (запрос пользователя 2026-10-09).
    if (mode === "link") {
      if (!/^https?:\/\/(www\.|m\.|music\.)?(youtube\.com|youtu\.be)\//i.test(text.trim())) {
        setError("Нужна ссылка с YouTube — откройте песню в YouTube, нажмите «Поделиться» и вставьте ссылку сюда.");
        setResults([]);
        setSearched(false);
        return;
      }
      clearTimeout(linkTimer.current);
      await sendLinkToCard(text.trim());
      return;
    }
    if (onSearchStart) onSearchStart();
    setSearching(true);
    setError(null);
    setSearched(false);
    try {
      const data = await api.aiSearchSongs(token, text.trim());
      setResults(data);
      setSearched(true);
      // ДОБАВЛЕНО (2026-10-18): ИИ-поиск отвечает — поля ввода песни остаются скрыты.
      if (onAiStatus) onAiStatus(true);
      // ДОБАВЛЕНО (2026-10, запрос пользователя): неудачный поиск — сразу
      // моргают "Ссылка" и "Скриншот", как после "Не эта".
      if (!data || data.length === 0) setSuggestOther(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
      setSuggestOther(true);
      // ДОБАВЛЕНО (2026-10-18): ИИ-поиск не ответил — открываем поля названия и исполнителя.
      if (onAiStatus) onAiStatus(false);
    } finally {
      setSearching(false);
    }
  }

  const typingHint = useTypingPlaceholder(TYPING_PHRASES, mode === "text" && !text);
  const placeholder = mode === "link"
    ? "🔗 Вставьте ссылку на песню с YouTube"
    : (typingHint || "🤖 Опишите песню своими словами");
  const emptyHint = mode === "link"
    ? "По этой ссылке не удалось определить песню — проверьте, что это ссылка на конкретный трек."
    : "Ничего не нашлось по описанию — попробуйте другой режим поиска.";

  return (
    <div className={`ai-search${searching || active ? " is-searching" : ""}`}>
      <div className="finder-modes">
        <div className="finder-group">
        {/* Распознавание скриншота отключено (2026-10-09): кнопка "Скриншот"
        есть только там, где она отправляет картинку ведущему. */}
        {FINDER_MODES.filter((m) => (m.key !== "screenshot" || onScreenshotHelp) && !(m.key === "text" && AI_SEARCH_HIDDEN)).map((m) => (
          <button
            key={m.key}
            type="button"
            className={`link-btn${mode === m.key && !extra ? " finder-modes__active" : ""}${suggestOther && (m.key === "link" || m.key === "screenshot") ? " step-blink" : ""}`}
            onClick={() => {
              setSuggestOther(false);
              if (extra && onExtra) onExtra(null);
              if (m.key === "screenshot" && onScreenshotHelp) onScreenshotHelp();
              else switchMode(m.key);
            }}
          >
            {m.label}
            {m.key === "link" ? <YoutubeBadge karaokeChecked={karaokeChecked} onKaraokeChange={onKaraokeChange} onLink={(url) => { setText(url); clearTimeout(linkTimer.current); sendLinkToCard(url); }} /> : null}
          </button>
        ))}
        </div>
        {onExtra && showExtraRow ? (
          <div className="finder-group finder-group--extra">
            {[
              { key: "orders", label: "Мои заказы" },
              { key: "fav", label: "Избранное" },
              { key: "history", label: "История" },
            ].filter((b) => showProfileTabs || b.key !== "fav").map((b) => (
              <button
                key={b.key}
                type="button"
                className={`link-btn finder-modes__fav${extra === b.key ? " finder-modes__active" : ""}`}
                onClick={() => onExtra(b.key)}
              >
                {b.label}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {extra ? null : mode === "screenshot" ? (
        <div className="screenshot-search">
          <p className="empty-hint">
            Загрузите скриншот из Shazam, Spotify, ВКонтакте или похожего приложения — определим песню по картинке.
          </p>
          <input
            ref={screenshotInputRef}
            type="file"
            accept="image/*"
            className="screenshot-search__input"
            onChange={handleScreenshotChange}
            disabled={searching}
          />
          {searching && <p className="empty-hint">Распознаём…</p>}
          {error && <div className="banner banner--error">{error}</div>}
          {searched && !searching && results.length === 0 && (
            <p className="empty-hint">Не удалось разобрать песню на скриншоте — попробуйте другой скриншот или другой режим поиска.</p>
          )}
          {results.length > 0 && (
            <ul className="song-search__results">
              {results.map((s, idx) => (
                <li key={idx} className={s.ordered_today ? "song-search__item--ordered" : undefined}>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => {
                      onPick(mode === "link" ? { ...s, link: text.trim() } : s);
                      setResults([]);
                      setSearched(false);
                      if (screenshotInputRef.current) screenshotInputRef.current.value = "";
                    }}
                  >
                    🎵 {s.artist ? `${s.title} — ${s.artist}` : s.title}
                    {s.ordered_today && <span className="song-search__ordered-badge"> · уже заказана сегодня</span>}
                  </button>
                  <div className="song-confirm-row">
                    <button
                      type="button"
                      className="song-confirm song-confirm--yes step-blink"
                      onClick={() => {
                        onPick(mode === "link" ? { ...s, link: text.trim() } : s);
                        setResults([]);
                        setSearched(false);
                        setSuggestOther(false);
                        if (screenshotInputRef.current) screenshotInputRef.current.value = "";
                      }}
                    >
                      ✅ Эта?
                    </button>
                    <button
                      type="button"
                      className="song-confirm song-confirm--no"
                      onClick={() => {
                        const next = results.filter((_, i) => i !== idx);
                        setResults(next);
                        if (next.length === 0) {
                          setSearched(false);
                          setSuggestOther(true);
                        }
                      }}
                    >
                      ✕ Не эта
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <>
          <form className="order-form" onSubmit={handleSearch}>
            <input
              ref={linkInputRef}
              type="text"
              value={text}
              onChange={(e) => onInputTyped(e.target.value)}
              placeholder={placeholder}
              maxLength={300}
            />
            {mode !== "link" && (
            <button type="submit" className={searching ? "is-searching" : undefined} disabled={searching || !text.trim()}>
              {searching ? "Ищем песню. Ждите..." : "Найти"}
            </button>
            )}
          </form>
          {mode === "link" && onKaraokeChange ? (
            <label style={{ display: "flex", alignItems: "center", gap: 8, margin: "6px 0" }}>
              <input ref={karaokeInputRef} type="checkbox" checked={karaokeChecked} onChange={(e) => onKaraokeChange(e.target.checked)} />
              Отметьте, если хотите караоке вариант
            </label>
          ) : null}
          {karaokeBlink && fingerVisible && karaokeFinger ? (
            <div className="guide-finger" style={{ left: karaokeFinger.left, top: karaokeFinger.top }} aria-hidden="true">👆</div>
          ) : null}
          {error && <div className="banner banner--error">{error}</div>}
          {searched && !searching && results.length === 0 && (
            <p className="empty-hint">{emptyHint}</p>
          )}
          {results.length > 0 && (
            <ul className="song-search__results">
              {results.map((s, idx) => (
                <li key={idx} className={s.ordered_today ? "song-search__item--ordered" : undefined}>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => {
                      onPick(mode === "link" ? { ...s, link: text.trim() } : s);
                      setText("");
                      setResults([]);
                      setSearched(false);
                    }}
                  >
                    🎵 {s.artist ? `${s.title} — ${s.artist}` : s.title}
                    {s.ordered_today && <span className="song-search__ordered-badge"> · уже заказана сегодня</span>}
                  </button>
                  <div className="song-confirm-row">
                    <button
                      type="button"
                      className="song-confirm song-confirm--yes step-blink"
                      onClick={() => {
                        onPick(mode === "link" ? { ...s, link: text.trim() } : s);
                        setResults([]);
                        setSearched(false);
                        setSuggestOther(false);
                        if (screenshotInputRef.current) screenshotInputRef.current.value = "";
                      }}
                    >
                      ✅ Эта?
                    </button>
                    <button
                      type="button"
                      className="song-confirm song-confirm--no"
                      onClick={() => {
                        const next = results.filter((_, i) => i !== idx);
                        setResults(next);
                        if (next.length === 0) {
                          setSearched(false);
                          setSuggestOther(true);
                        }
                      }}
                    >
                      ✕ Не эта
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

// Форма замены песни в уже существующем заказе (согласованная и утверждённая
// пользователем спецификация замены песни). Переиспользует SongSearch/
// AiSearch — тот же способ выбрать песню, что и в основной форме заказа
// выше, без дублирования логики поиска. Разрешённость самой замены (кнопка
// "Заменить песню" в OrderRow) решается на бэкенде по order.can_replace —
// эта форма ничего не решает сама, только собирает новые song_title/artist/
// service_id и вызывает POST /api/guest/order/<id>/replace.
function ReplaceForm({ order, token, services, busy, onSubmit, onCancel }) {
  const [songTitle, setSongTitle] = useState(order.song_title);
  const [artist, setArtist] = useState(order.artist || "");
  // ИЗМЕНЕНО (2026-09-23, запрос пользователя): категория раньше
  // подставлялась автоматически (см. историю — сначала первый тариф по id,
  // потом принудительно "KARAOKE — 35") — и оба раза гость не замечал сам
  // факт выбора категории, потому что его уже сделали за него. Явная
  // моргающая подсветка тоже не помогла (не отображалась на части
  // устройств — нативный <select> может игнорировать box-shadow/border).
  // Решение пользователя: категория выбирается КАЖДЫЙ раз заново — и при
  // новом заказе, и при замене песни (в отличие от входа через Google,
  // который остаётся один раз за сессию) — поэтому здесь всегда пустое
  // значение, никакого автоподставленного тарифа, даже если он уже был
  // указан у заменяемого заказа (order.service_id).
  const [serviceId, setServiceId] = useState("");
  const [error, setError] = useState(null);

  async function handleSubmit(event) {
    event.preventDefault();
    if (!songTitle.trim()) return;
    setError(null);
    try {
      await onSubmit(order.id, songTitle.trim(), artist.trim() || null, serviceId ? Number(serviceId) : null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }

  return (
    <div className="replace-form">
      <form className="order-form" onSubmit={handleSubmit}>
        <input
          type="text"
          value={songTitle}
          onChange={(e) => setSongTitle(e.target.value)}
          placeholder="Название песни"
          maxLength={200}
          required
        />
        <input
          type="text"
          value={artist}
          onChange={(e) => setArtist(e.target.value)}
          placeholder="Исполнитель (обязательно)"
          maxLength={200}
          required
        />
        <div className="replace-form__buttons">
          <button type="submit" disabled={busy || !songTitle.trim() || !artist.trim()}>
            {busy ? "Сохраняем…" : "✅ Сохранить замену"}
          </button>
          <button type="button" className="link-btn" onClick={onCancel} disabled={busy}>
            Отмена
          </button>
        </div>
      </form>
      {error && <div className="banner banner--error">{error}</div>}
    </div>
  );
}

// Групповой стол (Role 3/4/5) — утверждённая пользователем спецификация,
// вариант А: полноценный шлюз (backend/services/table_group_service.py).
// Компонент сам опрашивает своё состояние (тот же паттерн, что и
// FavoritesPanel/ChatPanel выше — нет WebSocket у Guest App), а не получает
// его через props — это позволяет ему обновляться независимо от остальной
// страницы, но onGroupChanged даёт родителю знать, когда стоит немедленно
// перечитать /me (одобрили/выгнали/приняты права), не дожидаясь общего опроса.
function TableGroupPanel({ token, guestId, hasTable, status, onGroupChanged, tableNo = null }) {
  // ДОБАВЛЕНО (2026-10, запрос пользователя): блок сворачивается, как "Профиль".
  const [groupOpen, setGroupOpen] = useState(false);
  const [view, setView] = useState(null);
  // ДОБАВЛЕНО (2026-10, запрос пользователя): права админа стола переходят
  // следующему гостю автоматически — новому админу показываем уведомление.
  const [adminNotice, setAdminNotice] = useState(null);
  const prevAdminRef = useRef(null);
  useEffect(() => {
    if (!view || !Array.isArray(view.members)) return;
    const admin = view.members.find((m) => m.is_admin);
    if (!admin) return;
    const prev = prevAdminRef.current;
    if (admin.guest_id === guestId && prev && prev.id !== guestId) {
      const stillHere = view.members.some((m) => m.guest_id === prev.id);
      const who = prev.name || "Админ стола";
      setAdminNotice(
        stillHere
          ? `${who} передал(а) вам права — теперь вы админ стола.`
          : `${who} ушёл(а) — теперь вы админ стола.`,
      );
      try {
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
      } catch {
        // вибрация недоступна — не страшно
      }
    }
    prevAdminRef.current = { id: admin.guest_id, name: admin.display_name || null };
  }, [view, guestId]);
  const [error, setError] = useState(null);
  const [busyKey, setBusyKey] = useState(null);
  const [requestingJoin, setRequestingJoin] = useState(false);
  // ДОБАВЛЕНО (2026-10, запрос пользователя): кнопка "❓" с пояснением
  // для админа стола — что значит быть админом.
  const [showAdminInfo, setShowAdminInfo] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const data = await api.getTableGroup(token);
      setView(data);
    } catch {
      // Временный сбой опроса группы — не критично, следующий тик подтянет.
    }
  }, [token]);

  // oxlint "set-state-in-effect" — тот же принятый случай опроса внешнего
  // состояния, что и у остальных польщиков в этом файле (нет WebSocket).
  useEffect(() => {
    if (!hasTable) return undefined;
    refresh();
    const id = setInterval(refresh, POLL_TABLE_GROUP_MS);
    return () => clearInterval(id);
  }, [hasTable, refresh]);

  async function runAction(key, action) {
    setBusyKey(key);
    setError(null);
    try {
      await action();
      await refresh();
      await onGroupChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  // Встал из-за стола — гость остаётся без стола, поэтому состав стола
  // заново не запрашиваем, только обновляем его собственный статус.
  async function handleLeave() {
    setBusyKey("leave");
    setError(null);
    try {
      await api.leaveTableGroup(token);
      await onGroupChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRequestJoin() {
    setRequestingJoin(true);
    setError(null);
    try {
      await api.requestTableGroupJoin(token);
      await refresh();
      await onGroupChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setRequestingJoin(false);
    }
  }

  // ДОБАВЛЕНО (запрос пользователя 2026-09-27, "закрыть стол по инициативе
  // гостя-админа") — только заявка (backend/services/table_close_service.py
  // ::request_close), реальное закрытие происходит после подтверждения KJ.
  // closeState живёт только в этом компоненте (нет отдельного эндпоинта
  // "статус моей заявки на закрытие" — не нужен: после approve группа
  // удаляется и status снаружи станет "not_joined", после reject админ
  // просто может нажать кнопку ещё раз), поэтому сбрасываем его всякий раз,
  // когда status реально меняется — иначе после approve/reject эта ветка
  // осталась бы навсегда висеть поверх новой (другой) ветки ниже.
  const [closeState, setCloseState] = useState(null); // null | "requesting" | "pending"

  useEffect(() => {
    setCloseState(null);
  }, [status]);

  async function handleRequestClose() {
    setCloseState("requesting");
    setError(null);
    try {
      await api.requestTableClose(token);
      setCloseState("pending");
    } catch (err) {
      setCloseState(null);
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }

  if (!hasTable) return null;

  // status приходит из /api/guest/me (см. routes/guest.py::me) — источник
  // истины для "могу ли я сейчас заказывать", а не наличие/отсутствие
  // group.id здесь: группа продолжает существовать даже когда ЭТОТ гость
  // из неё вышел/кикнут — get_table_group у неё же и спрашиваем, поэтому
  // ветвим именно по status, а не по view.group.
  const isMember = status === "admin" || status === "member";
  // Кто принимает на стол (запрос пользователя 2026-10): имя того, кто сел первым, если он его задал.
  const tableAdmin = view && Array.isArray(view.members) ? view.members.find((m) => m.is_admin) : null;
  // Раскрыт сам, когда от гостя что-то требуется: заявка не подана/ждёт
  // ответа, или к нему (админу стола) кто-то просится за стол.
  const needsAttention =
    status === "pending" ||
    status === "not_joined" ||
    Boolean(view && view.is_admin && view.pending_requests && view.pending_requests.length > 0);
  const open = needsAttention || groupOpen;
  // Надпись под "Групповой стол" для админа (запрос пользователя 2026-10):
  // с именем из профиля, если оно задано; без имени — просто "Вы".
  const myMember = view && Array.isArray(view.members) ? view.members.find((m) => m.guest_id === guestId) : null;
  const adminLine = status === "admin"
    ? (myMember && myMember.display_name
      ? `Вы «${myMember.display_name}» — админ стола. Только вы разрешаете, кому сесть за стол. Чужие сесть не могут.`
      : "Вы — админ стола. Только вы разрешаете, кому сесть за стол. Чужие сесть не могут.")
    : null;
  const acceptsText = tableAdmin && tableAdmin.display_name
    ? `Принимает на стол ${tableAdmin.display_name}.`
    : "Тот, кто первым сел за стол, должен подтвердить.";

  return (
    <section className="panel table-group-panel">
      {adminNotice ? (
        <button type="button" className="turn-toast" onClick={() => setAdminNotice(null)}>
          👑 {adminNotice} Только вы решаете, кому сесть за стол.
          <span className="turn-toast__close">Нажмите, чтобы закрыть</span>
        </button>
      ) : null}
      <h2
        className="collapsible-header"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setGroupOpen((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setGroupOpen((prev) => !prev);
          }
        }}
      >
        👥 Групповой стол{tableNo != null ? ` · ${tableLabel(tableNo)}` : ""}
        <span className={`collapsible-caret${open ? " collapsible-caret--blink" : ""}`}>{open ? "Закрыть ▲" : "Открыть ▼"}</span>
      </h2>
      {adminLine && <p className="table-admin-line">{adminLine}</p>}
      {open && (
      <>
      {error && <div className="banner banner--error">{error}</div>}

      {status === "not_joined" && (
        <>
          <p className="empty-hint">
            Вы присоединяетесь к столу{tableNo != null ? ` ${tableLabel(tableNo)}` : ""}. {acceptsText}
          </p>
          <button type="button" onClick={handleRequestJoin} disabled={requestingJoin}>
            {requestingJoin ? "Отправляем…" : `🙋 Присоединиться к столу${tableNo != null ? ` ${tableLabel(tableNo)}` : ""}`}
          </button>
        </>
      )}

      {!view ? (
        <p className="empty-hint">Загрузка…</p>
      ) : (
        <>
          {view.members.length > 0 && (
            <ul className="order-list table-group-members">
              {view.members.map((m) => (
                <li key={m.guest_id} className="order-row table-group-member">
                  <span className="table-group-who">
                    {m.photo_data_url ? <img src={m.photo_data_url} alt="" className="table-group-who__photo" /> : null}
                    {m.is_admin ? "👑 " : "🙂 "}
                    {m.guest_id === guestId
                      ? `Вы${m.display_name ? ` · ${m.display_name}` : ""}`
                      : m.display_name || `Гость ${m.guest_id}`}
                    {m.is_admin && m.guest_id === guestId && (
                      <button
                        type="button"
                        className="service-picker__info table-admin-info"
                        title="Что значит админ стола"
                        onClick={() => setShowAdminInfo(true)}
                      >
                        ❓
                      </button>
                    )}
                  </span>
                  {m.is_admin && m.guest_id === guestId && (
                    <p
                      style={{
                        flexBasis: "100%",
                        width: "100%",
                        margin: "6px 0 0",
                        padding: "8px 10px",
                        borderRadius: 8,
                        borderLeft: "3px solid var(--accent)",
                        background: "rgba(255, 176, 32, 0.12)",
                        color: "var(--text)",
                        fontSize: 14,
                        fontWeight: 600,
                        lineHeight: 1.35,
                      }}
                    >
                      Вы — админ стола. Только вы разрешаете, кому сесть за стол. Чужие сесть не могут.
                    </p>
                  )}
                  {/* Та же карточка поверх экрана, что и у "❓" в категориях. */}
                  {m.is_admin && m.guest_id === guestId && showAdminInfo && (
                    <div className="service-card-overlay" onClick={() => setShowAdminInfo(false)}>
                      <div className="service-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
                        <h3 className="service-card__title">👑 Админ стола</h3>
                        <p className="service-card__desc">
                          Вы — админ стола. Только вы разрешаете, кому сесть за стол. Чужие сесть не могут.
                        </p>
                        <div className="service-card__buttons">
                          <button type="button" className="service-card__close" onClick={() => setShowAdminInfo(false)}>
                            Закрыть
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                  {view.is_admin && !m.is_admin && (
                    <div className="favorite-actions">
                      <button
                        type="button"
                        className="link-btn"
                        disabled={busyKey === `kick-${m.guest_id}`}
                        onClick={() => runAction(`kick-${m.guest_id}`, () => api.kickTableGroupMember(token, m.guest_id))}
                      >
                        🚪 Снять со стола
                      </button>
                      <button
                        type="button"
                        className="link-btn"
                        disabled={busyKey === `transfer-${m.guest_id}`}
                        onClick={() => runAction(`transfer-${m.guest_id}`, () => api.transferTableGroupAdmin(token, m.guest_id))}
                      >
                        👑 Передать права
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}

          {view.is_admin && view.pending_requests.length > 0 && (
            <div className="table-group-requests">
              <h3>Заявки на присоединение</h3>
              <ul className="order-list">
                {view.pending_requests.map((r) => (
                  <li key={r.id} className="order-row table-group-member">
                    <span className="table-group-who">
                      {r.photo_data_url ? <img src={r.photo_data_url} alt="" className="table-group-who__photo" /> : null}
                      🙋 {r.display_name || `Гость ${r.guest_id}`}
                    </span>
                    <div className="favorite-actions">
                      <button
                        type="button"
                        disabled={busyKey === `approve-${r.id}`}
                        onClick={() => runAction(`approve-${r.id}`, () => api.approveJoinRequest(token, r.id))}
                      >
                        ✅ Принять
                      </button>
                      <button
                        type="button"
                        className="link-btn"
                        disabled={busyKey === `reject-${r.id}`}
                        onClick={() => runAction(`reject-${r.id}`, () => api.rejectJoinRequest(token, r.id))}
                      >
                        ❌ Отклонить
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {status === "pending" && (
            <button
              type="button"
              className="link-btn"
              disabled={busyKey === "leave"}
              onClick={handleLeave}
            >
              🚪 Передумал — встать из-за стола
            </button>
          )}

          {isMember && (
            <button
              type="button"
              className="link-btn"
              disabled={busyKey === "leave"}
              onClick={handleLeave}
            >
              🚪 Встать со стола
            </button>
          )}

          {status === "admin" && (
            <div className="table-group-close">
              {closeState === "pending" ? (
                <p className="empty-hint">⏳ Запрос на закрытие стола отправлен — ждите подтверждения KJ.</p>
              ) : (
                <button type="button" disabled={closeState === "requesting"} onClick={handleRequestClose}>
                  {closeState === "requesting" ? "Отправляем…" : "🔒 Закрыть стол"}
                </button>
              )}
            </div>
          )}
        </>
      )}
      </>
      )}
    </section>
  );
}

function ChatPanel({ token }) {
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState("");
  const [pendingImage, setPendingImage] = useState(null);
  const [imageBusy, setImageBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const listEndRef = useRef(null);
  // ДОБАВЛЕНО (2026-10-04, запрос пользователя "нигде нет кнопки удаления
  // сообщений и очистки чата") — то же самое, что и в KJ Panel.
  const [deletingId, setDeletingId] = useState(null);
  const [clearing, setClearing] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const data = await api.listChat(token);
      setMessages(data);
    } catch {
      // Молча пропускаем один неудачный опрос чата — не хотим перекрывать
      // основной интерфейс заказа баннером ошибки из-за временного сбоя сети.
    }
  }, [token]);

  // oxlint предупреждает "set-state-in-effect" здесь — это ожидаемо и
  // осознанно: это опрос чата (нет WebSocket для Guest App, см. комментарий
  // у POLL_*_MS выше в этом файле), а не побочный эффект от рендера,
  // который надо было бы вычислить иначе.
  useEffect(() => {
    refresh();
    const id = setInterval(refresh, POLL_CHAT_MS);
    return () => clearInterval(id);
  }, [refresh]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ block: "nearest" });
  }, [messages.length]);

  async function handleAttachImage(file) {
    setImageBusy(true);
    setError(null);
    try {
      const resized = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error || new Error("Не удалось прочитать файл"));
        reader.onload = () => {
          const img = new Image();
          img.onerror = () => reject(new Error("Не удалось прочитать изображение"));
          img.onload = () => {
            const maxSide = 800;
            const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.round(img.width * scale);
            canvas.height = Math.round(img.height * scale);
            canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL("image/jpeg", 0.82));
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(file);
      });
      setPendingImage(resized);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setImageBusy(false);
    }
  }

  async function handleSend(event) {
    event.preventDefault();
    const text = draft.trim();
    if (!text && !pendingImage) return;
    setSending(true);
    setError(null);
    try {
      await api.sendChatMessage(token, text, pendingImage || undefined);
      setDraft("");
      setPendingImage(null);
      await refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  async function handleDeleteMessage(messageId) {
    setDeletingId(messageId);
    setError(null);
    try {
      await api.deleteChatMessage(token, messageId);
      setMessages((prev) => prev.filter((m) => m.id !== messageId));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  }

  async function handleClearChat() {
    if (!window.confirm("Удалить всю переписку с ведущим? Это действие нельзя отменить.")) return;
    setClearing(true);
    setError(null);
    try {
      await api.clearChat(token);
      setMessages([]);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setClearing(false);
    }
  }

  return (
    <section className="panel chat-panel">
      <div className="chat-panel__header">
        <h2>💬 Чат с ведущим</h2>
        <ChatAlertToggle />
        {messages.length > 0 && (
          <button type="button" className="link-btn link-btn--danger" disabled={clearing} onClick={handleClearChat}>
            {clearing ? "Очищаем…" : "🗑 Очистить чат"}
          </button>
        )}
      </div>
      <ul className="chat-list">
        {messages.length === 0 && <li className="empty-hint">Сообщений пока нет.</li>}
        {messages.map((m) => (
          <li key={m.id} className={`chat-message ${m.from_guest ? "chat-message--mine" : "chat-message--kj"}`}>
            <span className="chat-message__author">{m.from_guest ? "Вы" : "KJ"}</span>
            {m.image_data_url && (
              <img src={m.image_data_url} alt="Скриншот" className="chat-message__image" />
            )}
            {m.message_text && <span className="chat-message__text">{m.message_text}</span>}
            <button
              type="button"
              className="chat-message__delete"
              disabled={deletingId === m.id}
              onClick={() => handleDeleteMessage(m.id)}
            >
              {deletingId === m.id ? "Удаляем…" : "✕"}
            </button>
          </li>
        ))}
        <li ref={listEndRef} />
      </ul>
      {error && <div className="banner banner--error">{error}</div>}
      {pendingImage && (
        <div className="chat-attachment-preview">
          <img src={pendingImage} alt="" className="chat-attachment-preview__image" />
          <button type="button" className="btn-link" onClick={() => setPendingImage(null)}>
            ✕ Убрать
          </button>
        </div>
      )}
      <form className="chat-form" onSubmit={handleSend}>
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Написать ведущему…"
          maxLength={500}
        />
        <label className="chat-attach-btn" aria-disabled={imageBusy}>
          📎
          <input
            type="file"
            accept="image/*"
            disabled={imageBusy}
            onChange={(e) => {
              const file = e.target.files[0];
              e.target.value = "";
              if (file) handleAttachImage(file);
            }}
          />
        </label>
        <button type="submit" disabled={sending || imageBusy || (!draft.trim() && !pendingImage)}>
          Отправить
        </button>
      </form>
    </section>
  );
}

// Отдельный пункт "Заказ через скриншот" (запрос пользователя 2026-10-01):
// раньше кнопка "Скриншот" в поиске песни сама пыталась распознать песню
// по картинке через ИИ — пользователь решил, что это больше не нужно (ИИ
// не всегда справляется), и попросил вместо этого отдельное, понятное
// место в Сообщениях специально для отправки скриншота ведущему — не
// внутри общего чата с ведущим (ChatPanel) и не внутри "Заказ новой
// песни" (это про другое — заказ создания ещё не существующей песни).
// Технически сообщение всё равно uходит в ту же переписку ChatMessage,
// что и обычный чат — чтобы у ведущего было одно место, где смотреть все
// сообщения от гостя, см. KjChatPanel в kj-panel.
function ScreenshotOrderPanel({ token, services, autoFocus, onFocused, onNeedGoogle, onDone }) {
  const [pendingImage, setPendingImage] = useState(null);
  const [comment, setComment] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(false);
  const [sentLabel, setSentLabel] = useState("");
  const sectionRef = useRef(null);
  // Фото выбрано: сразу показываем выбор "Петь"/"Слушать" и кнопку "Назад" над ними (назад — панель со скриншотом).
  const [view, setView] = useState("shot");
  useEffect(() => {
    if (pendingImage) setView("choose");
  }, [pendingImage]);
  // Два понятных варианта вместо списка категорий (запрос 2026-11): петь караоке — 35 лей, слушать музыку — 100 лей.
  const karaokeSvc = services.find((c) => c.name === "KARAOKE" || c.description === "Обычное караоке") || null;
  const listenSvc = services.find((c) => c.link_default) || null;
  // После выбора скриншота палец 👆 по очереди показывает на кнопки (каждые 2,5 сек); нажатие на кнопку и есть выбор.
  const karaokeBtnRef = useRef(null);
  const listenBtnRef = useRef(null);
  const [pointIdx, setPointIdx] = useState(0);
  const [pointBox, setPointBox] = useState(null);
  const pointing = !!pendingImage && !serviceId && !busy;
  useEffect(() => {
    if (!pointing) return undefined;
    const t = setInterval(() => setPointIdx((i) => (i + 1) % 2), 2500);
    return () => clearInterval(t);
  }, [pointing]);
  useEffect(() => {
    if (!pointing) { setPointBox(null); return undefined; }
    const place = () => {
      const el = pointIdx === 0 ? karaokeBtnRef.current : listenBtnRef.current;
      if (!el) { setPointBox(null); return; }
      const r = el.getBoundingClientRect();
      setPointBox({ left: r.left + 10, top: r.bottom - 6 });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [pointing, pointIdx]);

  useEffect(() => {
    if (autoFocus && sectionRef.current) {
      sectionRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      onFocused?.();
    }
  }, [autoFocus, onFocused]);

  async function handleFile(file) {
    setBusy(true);
    setError(null);
    setSent(false);
    // ИЗМЕНЕНО (2026-10, запрос пользователя: "читать скриншот не надо —
    // картинка просто уходит ведущему"): картинку только уменьшаем, чтобы
    // быстрее ушла. Если телефон отдал формат, который браузер не умеет
    // уменьшить, отправляем файл как есть — без ошибки "не удалось прочитать".
    try {
      const original = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("Не удалось открыть файл — попробуйте другой скриншот"));
        reader.onload = () => resolve(reader.result);
        reader.readAsDataURL(file);
      });
      const shrink = (source) => {
        const maxSide = 1200;
        const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(source.width * scale));
        canvas.height = Math.max(1, Math.round(source.height * scale));
        canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL("image/jpeg", 0.85);
      };
      let result = null;
      try {
        result = await new Promise((resolve, reject) => {
          const img = new Image();
          img.onerror = () => reject(new Error("decode"));
          img.onload = () => resolve(shrink(img));
          img.src = original;
        });
      } catch {
        try {
          if (window.createImageBitmap) result = shrink(await window.createImageBitmap(file));
        } catch {
          result = null;
        }
      }
      if (!result) {
        if (typeof original === "string" && original.startsWith("data:image/") && original.length <= 1900000) {
          result = original;
        } else {
          throw new Error("Это фото слишком большое — сделайте обычный скриншот экрана и выберите его.");
        }
      }
      setPendingImage(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  // Выбор варианта («Петь караоке» или «Слушать музыку») сразу отправляет скриншот ведущему.
  async function handlePick(id, label) {
    if (!pendingImage || busy) return;
    if (onNeedGoogle && (await onNeedGoogle())) return;
    setServiceId(String(id));
    setBusy(true);
    setError(null);
    try {
      await api.sendChatMessage(token, label, pendingImage, Number(id));
      setPendingImage(null);
      setComment("");
      setServiceId("");
      setSent(true);
      setSentLabel(label);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel" ref={sectionRef}>
      <h2>📷 Заказ через скриншот</h2>
      <p className="empty-hint">
        Пришлите скриншот нужной песни (например, из Shazam, Spotify или ВКонтакте) — ведущий посмотрит и оформит заказ сам.
      </p>
      {error && <div className="banner banner--error">{error}</div>}
      {sent && !pendingImage && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.97)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
          <div style={{ background: "#1d1f25", color: "#fff", border: "3px solid #22c55e", borderRadius: 16, padding: 32, maxWidth: 480, width: "100%", textAlign: "center" }}>
            <div style={{ fontWeight: 800, fontSize: 30, marginBottom: 16, color: "#22c55e" }}>✅ Ваш заказ отправлен</div>
            <div style={{ fontSize: 22, fontWeight: 700, marginBottom: 24 }}>{sentLabel}</div>
            <div style={{ display: "flex", justifyContent: "center" }}>
              <button type="button" style={{ fontSize: 22, fontWeight: 800, padding: "14px 40px", borderRadius: 12, minWidth: 180 }} onClick={() => { setSent(false); if (onDone) onDone(); }}>ОК</button>
            </div>
          </div>
        </div>
      )}
      {pendingImage && view === "shot" && (
        <div className="chat-attachment-preview">
          <img src={pendingImage} alt="" className="chat-attachment-preview__image" />
          <button type="button" className="btn-link" onClick={() => setPendingImage(null)}>
            ✕ Убрать
          </button>
        </div>
      )}
      {(!pendingImage || view === "shot") && (<label className={`profile-photo-upload screenshot-pick${!busy && !pendingImage && !sent ? " screenshot-pick--blink" : ""}`}>
        {busy ? "Загружаем…" : pendingImage ? "Заменить скриншот / фото" : "📷 Выберите скриншот / Фото"}
        <input
          type="file"
          accept="image/*"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files[0];
            e.target.value = "";
            if (file) handleFile(file);
          }}
        />
      </label>)}
      {pendingImage && view === "choose" && (<button type="button" className="link-btn" style={{ width: "100%", minHeight: 48, borderColor: "#ffb020", color: "#ffb020", borderWidth: 2, borderRadius: 8, fontSize: 16, fontWeight: 700 }} onClick={() => setView("shot")}>← Назад</button>)}
      {pendingImage && view === "choose" && (<div className="finder-modes" role="group" aria-label="Что нужно" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        {karaokeSvc && (
          <button ref={karaokeBtnRef} type="button" className={`link-btn${serviceId === String(karaokeSvc.id) ? " finder-modes__active" : ""}`} style={{ borderColor: "#ffb020", color: "#ffb020", borderWidth: 2, borderRadius: 8, fontSize: 18, minHeight: 60, padding: "10px 12px", lineHeight: 1.25 }} disabled={busy || !pendingImage} onClick={() => handlePick(karaokeSvc.id, `🎤 Петь караоке — ${karaokeSvc.price} лей`)}>
            🎤 Петь караоке — {karaokeSvc.price} лей
          </button>
        )}
        {listenSvc && (
          <button ref={listenBtnRef} type="button" className={`link-btn${serviceId === String(listenSvc.id) ? " finder-modes__active" : ""}`} style={{ borderColor: "#60a5fa", color: "#60a5fa", borderWidth: 2, borderRadius: 8, fontSize: 18, minHeight: 60, padding: "10px 12px", lineHeight: 1.25 }} disabled={busy || !pendingImage} onClick={() => handlePick(listenSvc.id, `🎧 Слушать музыку — ${listenSvc.price} лей`)}>
            🎧 Слушать музыку — {listenSvc.price} лей
          </button>
        )}
      </div>)}
      {pointing && pointBox ? (
        <div className="guide-finger" style={{ left: pointBox.left, top: pointBox.top }} aria-hidden="true">👆</div>
      ) : null}
    </section>
  );
}

// Имя, которое гость сам себе задаёт (запрос пользователя 2026-09,
// "самопереименование гостя") — видно ведущему в KJ Panel (список гостей и
// карточка гостя), вместо голого номера guest_id. Доступно только ПОСЛЕ
// входа через Google (см. ActivationPanel/handleActivated ниже) — до этого
// нет постоянного профиля, к которому можно привязать имя (см.
// backend/routes/guest.py::set_display_name, GOOGLE_LINK_REQUIRED). Можно
// менять сколько угодно раз — это переименование, а не разовая настройка.
const MAX_DISPLAY_NAME_LEN = 40;

function ProfileNamePanel({ token, meInfo, onNameChanged, onGoogleLogin }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(meInfo.display_name || "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // Фото гостя (запрос пользователя 2026-10-01, "клиент сам загружает своё
  // фото, но это не обязательно, там же где Изменить имя") — отдельные
  // busy/error от редактирования имени выше, чтобы крутилка на одной
  // кнопке не блокировала другую.
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState(null);
  // ДОБАВЛЕНО (2026-10, запрос пользователя: "раздел Имя Фото сделаем
  // раскрывающимся, по умолчанию свёрнут") — тот же приём, что и у
  // "Избранное"/"Финансы" (.collapsible-header).
  // "Удалить мои данные" (запрос пользователя 2026-10-04, право на
  // удаление персональных данных) — сразу и полностью, без отдельного
  // экрана, с одним окном подтверждения (window.confirm).
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState(null);

  // Если имя обновилось извне (например, опрос /me после действия в другой
  // вкладке) — подхватываем новое значение, но только пока сами не
  // редактируем, чтобы не затереть то, что гость уже печатает.
  useEffect(() => {
    if (!editing) setName(meInfo.display_name || "");
  }, [meInfo.display_name, editing]);

  async function handleSave(event) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Имя не может быть пустым");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.setDisplayName(token, trimmed);
      setEditing(false);
      await onNameChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  // Уменьшаем фото прямо в браузере перед отправкой — так же, как и в KJ
  // Panel (routes/guest.py::set_my_photo ограничивает длину строки на
  // сервере, но без сжатия на телефоне фото с камеры легко превысило бы
  // этот предел).
  async function handleUploadPhoto(file) {
    setPhotoBusy(true);
    setPhotoError(null);
    try {
      const resized = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error || new Error("Не удалось прочитать файл"));
        reader.onload = () => {
          const img = new Image();
          img.onerror = () => reject(new Error("Не удалось прочитать изображение"));
          img.onload = () => {
            const maxSide = 300;
            const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.round(img.width * scale);
            canvas.height = Math.round(img.height * scale);
            canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL("image/jpeg", 0.8));
          };
          img.src = reader.result;
        };
        reader.readAsDataURL(file);
      });
      await api.setMyPhoto(token, resized);
      await onNameChanged();
    } catch (err) {
      setPhotoError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setPhotoBusy(false);
    }
  }

  async function handleRemovePhoto() {
    setPhotoBusy(true);
    setPhotoError(null);
    try {
      await api.setMyPhoto(token, null);
      await onNameChanged();
    } catch (err) {
      setPhotoError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setPhotoBusy(false);
    }
  }

  async function handleDeleteMyData() {
    if (!window.confirm("Удалить имя, фото и привязку к Google-аккаунту? Это действие нельзя отменить.")) {
      return;
    }
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await api.deleteMyProfile(token);
      await onNameChanged();
    } catch (err) {
      setDeleteError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setDeleteBusy(false);
    }
  }

  if (!editing) {
    return (
      <section className="panel profile-panel">
        <>
          {!meInfo.has_permanent_profile && (
            <button
              type="button"
              className="step-blink"
              style={{ display: "block", width: "100%", background: "#2e7d32", borderColor: "#2e7d32", color: "#fff", borderRadius: 10, padding: "12px 16px", fontWeight: 600, marginBottom: 12 }}
              onClick={() => onGoogleLogin?.()}
            >
              Войти через Google
            </button>
          )}
        <p className="empty-hint">
          {meInfo.display_name
            ? <>Ведущий видит вас как «{meInfo.display_name}».</>
            : "Вы ещё не задали имя — ведущий видит только номер гостя."}
        </p>
        {photoError && <div className="banner banner--error">{photoError}</div>}

        {/* ИЗМЕНЕНО (запрос пользователя 2026-10-01, "Изменить имя и
        Загрузить фото смотрятся некрасиво, выровняй по одной линии") —
        раньше кнопка "Изменить имя" была отдельным блоком перед
        .profile-photo-row, из-за чего вставала на свою строку; теперь она
        просто первый элемент внутри той же flex-строки. */}
        <div className="profile-photo-row">
          <button type="button" className="btn-link" onClick={() => setEditing(true)}>
            {meInfo.display_name ? "Изменить имя" : "Задать имя"}
          </button>

          {meInfo.photo_data_url ? (
            <img src={meInfo.photo_data_url} alt="" className="profile-photo-row__photo" />
          ) : (
            <span className="profile-photo-row__photo profile-photo-row__photo--placeholder">👤</span>
          )}
          <label className="btn-link profile-photo-upload">
            {photoBusy ? "Загружаем…" : meInfo.photo_data_url ? "Заменить фото" : "Загрузить фото (необязательно)"}
            <input
              type="file"
              accept="image/*"
              disabled={photoBusy}
              onChange={(e) => {
                const file = e.target.files[0];
                e.target.value = "";
                if (file) handleUploadPhoto(file);
              }}
            />
          </label>
          {meInfo.photo_data_url && (
            <button type="button" className="btn-link" disabled={photoBusy} onClick={handleRemovePhoto}>
              ✕ Убрать фото
            </button>
          )}
        </div>

        {/* Финансы VIP-гостя — внутри профиля (запрос пользователя 2026-10). */}
        {meInfo.is_vip && <VipHistoryPanel token={token} embedded />}
        {/* VIP-блок в профиле скрыт: предложение VIP — отдельной плашкой после 30 заказов */}

        {/* ДОБАВЛЕНО (запрос пользователя 2026-10-04) — ссылки на
        политику конфиденциальности/условия использования и кнопка
        "Удалить мои данные" (право на удаление персональных данных),
        рядом с остальными действиями над профилем. */}
        <div className="profile-legal-row">
          <a href="/privacy.html" target="_blank" rel="noopener noreferrer" className="btn-link">
            Политика конфиденциальности
          </a>
          <a href="/terms.html" target="_blank" rel="noopener noreferrer" className="btn-link">
            Условия использования
          </a>
        </div>
        {meInfo.has_permanent_profile && (
          <div className="profile-legal-row">
            {deleteError && <div className="banner banner--error">{deleteError}</div>}
            <button type="button" className="btn-link" disabled={deleteBusy} onClick={handleDeleteMyData}>
              {deleteBusy ? "Удаляем…" : "🗑 Удалить мои данные"}
            </button>
          </div>
        )}
        </>
      </section>
    );
  }

  return (
    <section className="panel profile-panel">
      <h2>👤 Ваше имя</h2>
      {!meInfo.has_permanent_profile && (
        <button type="button" className="btn-link" onClick={() => onGoogleLogin?.()}>Войти через Google</button>
      )}
      {error && <div className="banner banner--error">{error}</div>}
      <form className="order-form" onSubmit={handleSave}>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={MAX_DISPLAY_NAME_LEN}
          placeholder="Как вас называть?"
          autoFocus
        />
        <button type="submit" disabled={busy || !name.trim()}>
          {busy ? "Сохраняем…" : "Сохранить"}
        </button>
        <button
          type="button"
          className="link-btn"
          onClick={() => { setEditing(false); setError(null); }}
          disabled={busy}
        >
          Отмена
        </button>
      </form>
    </section>
  );
}

// ТЗ п.45 (финальная единая модель входа) — единственный способ стать
// Role 4: гость вводит номер своего стола и подтверждает личность через
// Google одним действием (см. api.linkGoogle). До этого он мог только
// смотреть очередь и заполнить форму заказа (Role 5) — именно попытка
// нажать "Заказать" открывает этот экран (см. App::handleSubmitOrder), а
// не отдельная навигация.
//
// 2026-09: настоящая кнопка Google Identity Services (см. index.html —
// подключён https://accounts.google.com/gsi/client) вместо прежней
// имитации (getMockGoogleCredential убран). Кнопка рендерится Google'ом
// в отдельный div и не является частью обычной формы — по нажатию
// открывается всплывающее окно Google, а её результат (id_token) приходит
// в колбэк асинхронно, отдельно от React-состояния submit. Номер стола
// при этом должен быть уже введён — колбэк проверяет актуальное значение
// через ref (см. stateRef ниже), чтобы не захватить устаревшее замыкание
// от момента регистрации колбэка (она происходит один раз при монтировании).
// Текст плашки на экране входа по умолчанию (дословно, запрос 2026-10-27). KJ может заменить его.
// Плашка "Вы сняты со стола" — как у "Вы приняты на стол": крупная карточка по центру,
// без моргания, кнопка ОК. Цвет — "Предупреждение" из палитры уведомлений (#FBBF24).
const REMOVED_NOTICE_BOX = { position: "fixed", top: "50%", left: "50%", transform: "translate(-50%, -50%)", zIndex: 1001, width: "calc(100% - 32px)", maxWidth: 460, boxSizing: "border-box", padding: "22px 18px", borderRadius: 16, textAlign: "center", fontSize: 22, fontWeight: 800, lineHeight: 1.3, boxShadow: "0 12px 40px rgba(0,0,0,0.5)", margin: 0, background: "#FBBF24", color: "#422006" };
const REMOVED_NOTICE_BTN = { display: "block", width: "100%", padding: "16px", borderRadius: 12, border: "none", fontWeight: 800, fontSize: 20, marginTop: 12, color: "#fff", background: "#422006", cursor: "pointer" };
const REMOVED_NOTICE_OVERLAY = { position: "fixed", top: 0, left: 0, right: 0, bottom: 0, background: "rgba(0,0,0,0.6)", zIndex: 1000 };

// Карточка "Заказ отправлен" — как "Вы приняты на стол", зелёный цвет "Успешное действие" (#4ADE80).
const ORDER_OK_BOX = { position: "fixed", top: "50%", left: "50%", transform: "translate(-50%, -50%)", zIndex: 1001, width: "calc(100% - 32px)", maxWidth: 460, boxSizing: "border-box", padding: "22px 18px", borderRadius: 16, textAlign: "center", fontSize: 22, fontWeight: 800, lineHeight: 1.3, boxShadow: "0 12px 40px rgba(0,0,0,0.5)", margin: 0, background: "#4ADE80", color: "#052e16" };
const ORDER_OK_BTN = { display: "block", width: "100%", padding: "16px", borderRadius: 12, border: "none", fontWeight: 800, fontSize: 20, marginTop: 12, color: "#fff", background: "#052e16", cursor: "pointer" };
const ORDER_OK_OVERLAY = { position: "fixed", top: 0, left: 0, right: 0, bottom: 0, background: "rgba(0,0,0,0.6)", zIndex: 1000 };

const DEFAULT_ENTRY_NOTICE = "Введите номер стола. Он написан на бумажке на столе, либо спросите у диджея.";

function ActivationPanel({ token, onActivated, onCancel, firstStep = false, knownTableNo = null, googleOnly = false }) {
  const [tableNo, setTableNo] = useState("");
  // Доп. столы клуба ("7/1 (Vip)", 2026-10-13) — гость выбирает их кнопкой.
  const [extraTables, setExtraTables] = useState([]);
  const [selectedExtra, setSelectedExtra] = useState(null);

  useEffect(() => {
    api.listExtraTables(token).then((items) => setExtraTables(items || [])).catch(() => setExtraTables([]));
  }, [token]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const panelRef = useRef(null);
  const googleButtonRef = useRef(null);
  const [skipHint, setSkipHint] = useState(false);

  // Живой тест показал: гость нажимал "Заказать", этот экран появлялся
  // ниже видимой части страницы, гость его не замечал и решал, что кнопка
  // вообще не сработала (не видел ни ошибки, ни сообщения об отправке).
  // Раз без этого экрана заказ не может уйти дальше, при появлении он сам
  // прокручивается в поле зрения и ненадолго подсвечивается рамкой — см.
  // анимацию .activation-panel в App.css.
  useEffect(() => {
    panelRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, []);

  const parsedTableNo = knownTableNo != null ? knownTableNo : selectedExtra != null ? selectedExtra : Number(tableNo);
  const tableNoValid =
    knownTableNo != null || selectedExtra != null || (tableNo.trim() !== "" && Number.isInteger(parsedTableNo) && parsedTableNo > 0);

  const [firstTarget, setFirstTarget] = useState("table");
  const [fingerBox, setFingerBox] = useState(null);

  // Палец всегда на поле номера стола (вход через Google и без входа убраны, 2026-10-30).
  useEffect(() => {
    setFirstTarget("table");
  }, [firstStep, busy, tableNoValid]);
  useEffect(() => {
    if (!firstStep || busy) {
      setFingerBox(null);
      return;
    }
    const sel = firstTarget === "table" ? '[data-guide="table"]' : firstTarget === "google" ? ".activation-google" : ".activation-nologin";
    const place = () => {
      const el = panelRef.current && panelRef.current.querySelector(sel);
      if (!el) { setFingerBox(null); return; }
      const r = el.getBoundingClientRect();
      setFingerBox({ left: r.left + 10, top: r.bottom - 6 });
    };
    const t = setTimeout(place, 300);
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      clearTimeout(t);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [firstStep, busy, firstTarget, tableNoValid]);

  // Вход через Google из профиля: номер стола уже известен, поэтому показываем только кнопку Google.
  useEffect(() => {
    if (!googleOnly) return undefined;
    let cancelled = false;
    const draw = () => {
      if (cancelled) return;
      const gid = window.google && window.google.accounts && window.google.accounts.id;
      if (!gid || !googleButtonRef.current) { setTimeout(draw, 300); return; }
      gid.initialize({ client_id: GOOGLE_CLIENT_ID, callback: handleGoogleCredential });
      gid.renderButton(googleButtonRef.current, { theme: "outline", size: "large", text: "signin_with", width: 280 });
    };
    draw();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [googleOnly]);

  const stateRef = useRef({ tableNoValid, parsedTableNo, busy });
  useEffect(() => {
    stateRef.current = { tableNoValid, parsedTableNo, busy };
  });

  // Ввод номера стола сразу переводит на «Заказ караоке» (запрос 2026-10-30): вход без Google.
  useEffect(() => {
    if (googleOnly || busy || !tableNoValid) return undefined;
    // Ждём 2 секунды после последнего нажатия: иначе при вводе "10" вход сработает уже на "1".
    const t = setTimeout(() => { handleNoLogin(); }, 2000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tableNoValid, parsedTableNo]);

  async function handleGoogleCredential(response) {
    const { tableNoValid: valid, parsedTableNo: n, busy: isBusy } = stateRef.current;
    if (isBusy) return;
    if (!valid) {
      setError("Сначала укажите номер своего стола, потом нажмите кнопку Google ещё раз");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.linkGoogle(token, n, { id_token: response.credential });
      await onActivated(result);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  // Вход без Google (2026-10): только стол, без постоянного профиля.
  async function handleNoLogin() {
    if (busy) return;
    if (!tableNoValid) {
      setError("Сначала укажите номер своего стола");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await api.chooseTableNoLogin(token, parsedTableNo);
      await onActivated(result);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }


  return (
    <section ref={panelRef} className="panel activation-panel">
      {firstStep && fingerBox ? (
        <div className="guide-finger" style={{ left: fingerBox.left, top: fingerBox.top }} aria-hidden="true">👆</div>
      ) : null}
      {firstStep || googleOnly ? null : (
        <>
          <h2>Введите номер стола</h2>
        </>
      )}
      {error && <div className="banner banner--error">{error}</div>}
      {googleOnly ? (
        <div className="order-form">
          <p className="empty-hint">Ваш стол: {knownTableNo}</p>
          <div ref={googleButtonRef} />
          {busy && <p className="empty-hint">Входим…</p>}
          <button type="button" className="link-btn" onClick={onCancel} disabled={busy}>Отмена</button>
        </div>
      ) : (
      <div className="order-form">
        <input
          type="number"
          min="1"
          data-guide="table"
          className={firstStep ? (firstTarget === "table" ? "step-blink" : undefined) : (!tableNoValid ? "step-blink" : "step-dim")}
          value={tableNo}
          onChange={(e) => {
            setTableNo(e.target.value);
            setSelectedExtra(null);
          }}
          placeholder="Номер стола"
          required={selectedExtra == null}
        />
        {extraTables.length > 0 && (
          <details className="extra-table-picker-wrap">
            <summary className="extra-table-picker__summary">Дополнительные столы</summary>
            <div className="extra-table-picker">
              {extraTables.map((t) => (
                <button
                  key={t.table_no}
                  type="button"
                  className={`extra-table-picker__btn${selectedExtra === t.table_no ? " extra-table-picker__btn--active" : ""}`}
                  onClick={() => {
                    setSelectedExtra(t.table_no);
                    setTableNo("");
                  }}
                >
                  {t.title}
                </button>
              ))}
            </div>
          </details>
        )}
        {skipHint && (
          <>
            <div style={{ position: "fixed", top: 0, left: 0, right: 0, bottom: 0, background: "rgba(0,0,0,0.6)", zIndex: 1000 }} />
            <section role="alert" style={{ position: "fixed", top: "50%", left: "50%", transform: "translate(-50%, -50%)", zIndex: 1001, width: "calc(100% - 32px)", maxWidth: 460, boxSizing: "border-box", padding: "28px 22px", borderRadius: 16, textAlign: "center", fontSize: 26, fontWeight: 800, lineHeight: 1.3, boxShadow: "0 12px 40px rgba(0,0,0,0.5)", margin: 0, background: "#facc15", color: "#422006" }}>
              <p style={{ margin: 0 }}>⚠️ Сначала выберите номер стола</p>
              <button type="button" style={{ display: "block", width: "100%", padding: "18px", borderRadius: 12, border: "none", fontWeight: 800, fontSize: 22, marginTop: 14, color: "#fff", background: "#422006", cursor: "pointer" }} onClick={() => setSkipHint(false)}>ОК</button>
            </section>
          </>
        )}
        {busy && <p className="empty-hint">Входим…</p>}
        <button type="button" className="link-btn" onClick={onCancel} disabled={busy}>
          Отмена
        </button>
      </div>
      )}
    </section>
  );
}

// Чек закрытия стола (запрос пользователя 2026-09-27) — после того как KJ
// подтвердил закрытие группового стола (см. docstring
// services/table_close_service.py::approve_request), гость какое-то время
// видит чек через обычный поллинг /api/guest/me — у Guest App нет
// WebSocket-подключения (см. докстринг backend/sockets.py::
// emit_chat_message), поэтому доставка только так, пока не истекло окно
// RECEIPT_POLL_WINDOW_SECONDS на бэкенде. table_close_receipt в /me — это
// весь TableCloseRequest.to_dict() (не только сами цифры), сами цифры
// чека лежат в receipt.receipt (см. pending_receipt_for_guest). Дедупликация
// "показать один раз", как и предполагает докстринг на бэкенде, — здесь,
// по id заявки: закрыли баннер — тот же чек больше не всплывёт, даже если
// следующий опрос ещё вернёт его (окно не истекает мгновенно).
function TableCloseReceiptBanner({ closeRequest, onDismiss }) {
  if (!closeRequest || !closeRequest.receipt) return null;
  const receipt = closeRequest.receipt;

  return (
    <section className="panel table-close-receipt">
      <h2>🧾 Чек стола {tableLabel(receipt.table_no)}</h2>
      {/* ДОБАВЛЕНО (запрос пользователя 2026-09-28, "VIP и обычный гость за
      одним столом"): разбивка по гостям вместо одной общей суммы — VIP уже
      списан с баланса за свои песни при каждом "Готово" (см. docstring
      table_close_service.py::_build_receipt), поэтому у стола со смешанной
      компанией нужно явно видеть, чья доля уже оплачена, а чья ещё нет,
      иначе за столом могли попросить оплатить чек ещё раз целиком. */}
      {receipt.guests && receipt.guests.length > 0 && (
        <ul className="order-list">
          {receipt.guests.map((g) => (
            <li key={g.guest_id} className="order-row">
              <div className="order-row__song">
                {g.display_name || `Гость #${g.guest_id}`}
                {g.guest_type === "vip" ? " · VIP" : ""}
              </div>
              <div className="order-row__artist">
                {g.count} шт. · {g.sum.toFixed(2)}
                {g.paid ? " · оплачено с баланса" : ""}
              </div>
            </li>
          ))}
        </ul>
      )}
      {receipt.categories.length > 0 && (
        <ul className="order-list">
          {receipt.categories.map((c) => (
            <li key={c.category} className="order-row">
              <div className="order-row__song">{c.category}</div>
              <div className="order-row__artist">
                {c.count} шт. × {c.price.toFixed(2)} = {c.sum.toFixed(2)}
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="empty-hint">
        Песен: {receipt.song_count} · Общая сумма чека: {receipt.total.toFixed(2)}
        {" · К оплате: "}
        {receipt.payable_total.toFixed(2)}
      </p>
      <button type="button" className="link-btn" onClick={onDismiss}>
        Закрыть
      </button>
    </section>
  );
}

// ДОБАВЛЕНО (запрос пользователя 2026-10-01, "как зайти без QR-кода каждый
// раз") — подсказка "сохранить сайт на экран", чтобы гость мог вернуться
// позже одним нажатием значка на телефоне, а не просить снова показать
// QR-код. Специально НЕ используем настоящую кнопку "Установить"
// (beforeinstallprompt/manifest c фиксированным start_url) — один и тот
// же файл манифеста обслуживает все клубы сразу, и жёстко прописанный
// адрес в нём перепутает клуб при автоустановке. Обычное "На экран
// Домой" браузера сохраняет именно текущую ссылку гостя (с его клубом),
// поэтому это просто подсказка из двух шагов, без автоматизации.
function FadingHint({ text, ms = 6000 }) {
  const [fading, setFading] = useState(false);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    const t1 = setTimeout(() => setFading(true), ms);
    const t2 = setTimeout(() => setGone(true), ms + 800);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [ms]);
  if (gone) return null;
  return (
    <p className="empty-hint" style={{ transition: "opacity 0.8s ease", opacity: fading ? 0 : 1 }}>
      {text}
    </p>
  );
}

const FIRST_ORDER_NOTICE_KEY = "first_order_notice_seen";
function isFirstOrderNoticeSeen() {
  try {
    return localStorage.getItem(FIRST_ORDER_NOTICE_KEY) === "1";
  } catch {
    return false;
  }
}
function markFirstOrderNoticeSeen() {
  try {
    localStorage.setItem(FIRST_ORDER_NOTICE_KEY, "1");
  } catch {
    // localStorage недоступен — плашка может показаться ещё раз, это не критично
  }
}

function AddToHomeScreenHint() {
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem("add_to_home_hint_dismissed") === "1";
    } catch {
      return false;
    }
  });

  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isMobile = isIOS || /Android/i.test(ua);
  const isStandalone =
    (typeof window !== "undefined" && window.matchMedia?.("(display-mode: standalone)").matches) ||
    window.navigator.standalone === true;

  if (dismissed || isStandalone || !isMobile) return null;

  function dismiss() {
    try {
      localStorage.setItem("add_to_home_hint_dismissed", "1");
    } catch {
      // localStorage недоступен — просто скрываем на этот показ
    }
    setDismissed(true);
  }

  return (
    <section className="panel add-to-home-hint">
      <p>
        📲 Сохраните сайт на экран телефона — зайдёте в следующий раз одним
        нажатием, без QR-кода.{" "}
        {isIOS
          ? 'Нажмите значок "Поделиться" внизу браузера, затем "На экран Домой".'
          : 'Откройте меню браузера (⋮) и выберите "Добавить на главный экран".'}
      </p>
      <button type="button" className="btn-link" onClick={dismiss}>
        Понятно, скрыть
      </button>
    </section>
  );
}

export default function App() {
  const { clubId } = useMemo(() => parseLinkParams(), []);

  const [session, setSession] = useState(null);
  const [meInfo, setMeInfo] = useState(null);
  const [closedSignal, setClosedSignal] = useState(0);
  // Дедупликация показа чека закрытия стола "один раз" по id заявки — см.
  // докстринг TableCloseReceiptBanner выше.
  // ИЗМЕНЕНО (2026-10, запрос пользователя): закрытый чек запоминается на
  // телефоне гостя и больше не появляется — даже после обновления страницы.
  const [dismissedCloseRequestIds, setDismissedCloseRequestIds] = useState(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem("kp_dismissed_receipts") || "[]");
      return new Set(Array.isArray(saved) ? saved : []);
    } catch {
      return new Set();
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(
        "kp_dismissed_receipts",
        JSON.stringify([...dismissedCloseRequestIds].slice(-50)),
      );
    } catch {
      // память телефона недоступна — чек просто скроется до обновления страницы
    }
  }, [dismissedCloseRequestIds]);
  // !clubId — не результат асинхронной операции, а сразу известное по URL
  // состояние, поэтому это часть рендера, а не setState в эффекте.
  const linkInvalid = !clubId;
  const [initError, setInitError] = useState(null);
  // "home" | "messages" — новый отдельный экран "Сообщения" (запрос
  // пользователя 2026-10-01): собирает в одном месте пополнение VIP-баланса,
  // чат с ведущим и ещё две кнопки-заглушки под будущие функции, вместо
  // того чтобы всё это было разбросано по главному экрану.
  const [view, setView] = useState("home");
  // ДОБАВЛЕНО (2026-10-13, запрос пользователя "сообщения легко пропустить"):
  // новое сообщение от ведущего всплывает окном поверх любого экрана.
  const [chatPopup, setChatPopup] = useState(null);
  // ДОБАВЛЕНО (2026-11): число непрочитанных сообщений от ведущего — значок на кнопке «Сообщения».
  const [unreadChat, setUnreadChat] = useState(0);
  const chatSeenKey = session ? `kp_chat_seen_${session.club_id}_${session.guest_id}` : null;

  function markChatSeen(id) {
    if (!chatSeenKey || id == null) return;
    try {
      const prev = Number(window.localStorage.getItem(chatSeenKey) || 0);
      if (id > prev) window.localStorage.setItem(chatSeenKey, String(id));
    } catch {
      // localStorage недоступен — просто не запоминаем
    }
  }

  useEffect(() => {
    if (!session?.token || !chatSeenKey) return undefined;
    let cancelled = false;
    async function check() {
      try {
        const list = await api.listChat(session.token);
        if (cancelled) return;
        const fromKj = (list || []).filter((m) => !m.from_guest);
        if (!fromKj.length) {
          setUnreadChat(0);
          return;
        }
        const latest = fromKj.reduce((a, b) => (b.id > a.id ? b : a));
        let seen = null;
        try {
          seen = window.localStorage.getItem(chatSeenKey);
        } catch {
          seen = String(latest.id);
        }
        // ИЗМЕНЕНО (2026-11): раньше первый запуск молча помечал все старые сообщения прочитанными, и окно не появлялось. Теперь непрочитанные (в том числе старые) всплывают.
        const seenNum = seen == null ? 0 : Number(seen);
        const unread = fromKj.filter((m) => m.id > seenNum).length;
        if (view === "messages") {
          setUnreadChat(0);
          markChatSeen(latest.id);
          setChatPopup(null);
          return;
        }
        setUnreadChat(unread);
        // Автоматическое "Вы следующий" / "Приготовьтесь" уже видно зелёной плашкой очереди — окно не всплывает.
        const autoQueue = /^🎤 (Вы следующий|Приготовьтесь)/.test(latest.message_text || "");
        if (latest.id > seenNum) {
          if (autoQueue) {
            // ДОБАВЛЕНО (2026-11): звук и вибрация и для автоматических сообщений очереди (окно не открывается).
            playChatAlert();
            markChatSeen(latest.id);
          }
          else {
            playChatAlert();
            setChatPopup(latest);
          }
        }
      } catch {
        // молча — следующий опрос попробует снова
      }
    }
    check();
    const id = setInterval(check, POLL_CHAT_POPUP_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.token, chatSeenKey, view]);

  const chatPopupEl = chatPopup ? (
    <div className="msg-popup-overlay" role="alertdialog" aria-live="assertive">
      <div className="msg-popup">
        <div className="msg-popup__title">💬 Сообщение от ведущего</div>
        <div className="msg-popup__text">{chatPopup.message_text || (chatPopup.image_data_url ? "📷 Фото" : "")}</div>
        <div className="msg-popup__actions">
          <button
            type="button"
            onClick={() => {
              markChatSeen(chatPopup.id);
              setChatPopup(null);
              setView("messages");
            }}
          >
            Открыть сообщения
          </button>
          <button
            type="button"
            className="link-btn"
            onClick={() => {
              markChatSeen(chatPopup.id);
              setChatPopup(null);
            }}
          >
            Закрыть
          </button>
        </div>
      </div>
    </div>
  ) : null;
  // ДОБАВЛЕНО (2026-10-01, запрос пользователя "заказ через скриншот") —
  // при переходе из кнопки "Скриншот" в форме заказа сразу прокручиваем к
  // отдельному разделу для скриншота в Сообщениях, чтобы не искать его
  // среди остальных пунктов.
  const [focusScreenshotOrder, setFocusScreenshotOrder] = useState(false);

  const [songTitle, setSongTitle] = useState("");
  // Поиск песни начат — панель "Заказать песню" перестаёт мигать до отправки заказа.
  const [aiSearchStarted, setAiSearchStarted] = useState(false);
  // Отмена в списке категорий возвращает к началу поиска (запрос 2026-10-27): поиск ИИ пересоздаётся.
  const [searchKey, setSearchKey] = useState(0);
  const [finderInit, setFinderInit] = useState("link");
  // Пока печатают название или исполнителя, список категорий не открывается (запрос 2026-10-27).
  const [typingField, setTypingField] = useState(false);
  const [aiSearchFailed, setAiSearchFailed] = useState(false);
  // Выбор способа поиска (запрос 2026-10-28): "Простой поиск" — только ручной ввод
  // названия и исполнителя; "Интеллектуальный поиск" — ИИ-поиск как и раньше
  // (текст, ссылка, скриншот). Остальное в экране не меняется.
  const [searchStyle, setSearchStyleRaw] = useState("simple");
  // Пока гость сам не выбрал способ поиска, кнопка "Простой поиск" медленно моргает (запрос 2026-10-28).
  const [searchStyleTouched, setSearchStyleTouched] = useState(false);
  function setSearchStyle(next) {
    setSearchStyleTouched(true);
    setSearchStyleRaw(next);
  }
  // Предупреждение "Вы заказываете через Интернет" — показываем один раз, при первом
  // автовыборе категории по ссылке. Флаг запоминаем в браузере гостя (localStorage, с try/catch).
  const [internetHint, setInternetHint] = useState(null);
  const [internetHintOff, setInternetHintOff] = useState(() => {
    try { return window.localStorage.getItem("internetHintOff") === "1"; } catch { return false; }
  });
  const [artist, setArtist] = useState("");
  const [serviceId, setServiceId] = useState("");
  const [showCategoryInfo, setShowCategoryInfo] = useState(false);
  const [pendingCrazyServiceId, setPendingCrazyServiceId] = useState(null);
  // ОЗНАКОМИТЕЛЬНАЯ ПЛАШКА: показывается один раз, при первом заказе в этом браузере.
  const [showFirstOrderNotice, setShowFirstOrderNotice] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState(null);
  // ДОБАВЛЕНО (2026-09-19, запрос пользователя): держим не просто "успех
  // да/нет", а сам номер места в очереди из ответа сервера (order.
  // queue_position, см. routes/guest.py::create_order) — баннер ниже
  // показывает именно его, а не текст про ожидание чьего-то подтверждения.
  const [submitOk, setSubmitOk] = useState(null);

  const [orders, setOrders] = useState([]);
  // ДОБАВЛЕНО (2026-09-24, см. докстринг ORDERS_TABS выше) — какая из двух
  // вкладок открыта. "current" по умолчанию: это то, ради чего гость обычно
  // и открывает "Мои заказы" — увидеть свою очередь прямо сейчас, а не
  // копаться в истории.
  const [ordersTab, setOrdersTab] = useState("current");
  const [ordersView, setOrdersView] = useState("mine");
  // null = "Все", иначе количество дней (см. ORDER_HISTORY_PERIODS выше) —
  // старое: handlers/vip.py::vip_order_history, только для VIP; здесь
  // доступно всем ролям (аудит по "Фильтрация истории заказов"). Актуально
  // только для вкладки "История" (ordersTab === "history") — у "Мои заказы"
  // своя, не календарная, фильтрация: см. ORDERS_TABS выше и докстринг
  // routes/guest.py::list_my_orders про ?scope=session.
  //
  // ИЗМЕНЕНО (2026-09-22, жалоба пользователя: гость открывает "Мои
  // заказы" и видит уже спетые песни из прошлых визитов) — по умолчанию
  // было выставлено "Сегодня" (days=1), потому что "Мои заказы" тогда было
  // одним общим списком без вкладок. ИЗМЕНЕНО ЕЩЁ РАЗ (2026-09-24, тот же
  // разбор жалобы до конца, см. ORDERS_TABS) — раз "текущее" теперь у своей
  // вкладки со ?scope=session, "История" — уже сознательный просмотр
  // прошлого, и дефолт "Все" для неё удобнее (не приходится лишний раз
  // щёлкать, чтобы увидеть весь список, который и так уже отфильтрован по
  // вкладке от "текущего").
  const [orderHistoryDays, setOrderHistoryDays] = useState(1);
  const [orderExtra, setOrderExtra] = useState(null);
  // Выбор категории у строки избранного / истории открыт: на экране только она (без :has).
  const [favPicking, setFavPicking] = useState(false);
  // ДОБАВЛЕНО (2026-10, запрос пользователя): выбор тональности при заказе.
  const [toneOn, setToneOn] = useState(false);
  const [tone, setTone] = useState(null);
  const [queue, setQueue] = useState([]);
  // KJ может скрыть живую очередь от гостей (кнопка "Показывать очередь гостям") —
  // тогда блок остаётся, но вместо списка пишем "Очередь не отображается".
  const [queueVisible, setQueueVisible] = useState(true);
  // ДОБАВЛЕНО (2026-10): всплывающее сообщение "скоро ваша очередь" — за
  // две песни и за одну песню до выхода гостя, один раз на песню.
  const [turnToast, setTurnToast] = useState(null);
  const [rulesPlate, setRulesPlate] = useState(false);
  const [rulesDontShow, setRulesDontShow] = useState(false);
  function closeRulesPlate() {
    setRulesPlate(false);
    if (rulesDontShow) {
      try { window.localStorage.setItem("kp_rules_hide", "1"); } catch { /* браузер не дал сохранить */ }
    }
  }
  const [listOrder, setListOrder] = useState(null);
  // Выбор песни из списка: сначала заполняем форму заказа, потом отправляем заказ сами.
  useEffect(() => {
    if (!listOrder || listOrder.step !== "fill") return;
    setSongTitle(listOrder.song.song_title || "");
    setArtist(listOrder.song.artist || "");
    setSongUrl(null);
    setOrderExtra(null);
    setServiceId(String(listOrder.svc.id));
    setListOrder({ ...listOrder, step: "confirm" });
  }, [listOrder]);
  useEffect(() => {
    if (!listOrder || listOrder.step !== "send") return;
    (async () => {
      if (meInfo?.first_order_banner?.enabled && !isFirstOrderNoticeSeen()) {
        setListOrder(null);
        setShowFirstOrderNotice(true);
        return;
      }
      // Заказ отправляем только после нажатия «Подтвердить».
      await proceedSubmitOrder();
      setListOrder(null);
    })();
  }, [listOrder]);
  const [songListsTab, setSongListsTab] = useState(null);
  // Активная очередь по умолчанию свёрнута; открывается по треугольнику (запрос 2026-10-28).
  const [queueOpen, setQueueOpen] = useState(false);
  // Закрыли очередь — закрываем и открытый список песен, иначе весь экран остаётся скрытым.
  useEffect(() => { if (!queueOpen) setSongListsTab(null); }, [queueOpen]);
  // Активная очередь закрывается, если нажали на что-то вне её раздела (запрос 2026-10-28).
  const queueSectionRef = useRef(null);
  // Пока гость не сделал первый заказ, видна только форма "Заказать песню" (запрос 2026-10-28).
    // ДОБАВЛЕНО (2026-11, запрос пользователя): уведомление, когда ведущий включил общий чат Telegram. Показывается один раз, после выключения — снова при следующем включении.
  const [generalChatPopup, setGeneralChatPopup] = useState(false);
  useEffect(() => {
    if (!meInfo) return;
    const KEY = "kp_general_chat_notified";
    try {
      if (!meInfo.chat_enabled) {
        window.localStorage.setItem(KEY, "0");
        setGeneralChatPopup(false);
        return;
      }
      if (window.localStorage.getItem(KEY) === "1") return;
    } catch {
      if (!meInfo.chat_enabled) return;
    }
    // Плашку показываем, когда общий чат включён (в том числе автоматически при нужном числе столов),
    // один раз на устройство, с задержкой 3 минуты, чтобы не перекрыть другие плашки.
    const timer = setTimeout(() => {
      try { window.localStorage.setItem(KEY, "1"); } catch { /* браузер не дал сохранить — ничего страшного */ }
      setGeneralChatPopup(true);
    }, 3 * 60 * 1000);
    return () => clearTimeout(timer);
  }, [meInfo?.chat_enabled, meInfo?.orders_count]); // eslint-disable-line react-hooks/exhaustive-deps

  const generalChatPopupEl = generalChatPopup ? (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div style={{ background: "#1d1f25", color: "#fff", border: "2px solid #ffb020", borderRadius: 12, padding: 20, maxWidth: 420, width: "100%" }}>
        <div style={{ fontWeight: 700, fontSize: 18, marginBottom: 10 }}>💬 Общий чат клуба</div>
        <div style={{ fontSize: 16, marginBottom: 16 }}>Доступен общий чат клуба в Telegram.</div>
        <details style={{ fontSize: 14, marginBottom: 16 }}>
          <summary style={{ cursor: "pointer" }}>Подробнее</summary>
          <div style={{ marginTop: 8 }}>Вы можете спокойно общаться, знакомиться, петь совместно песни. За последствия общения в этом чате вне караоке-клуба Администрация ответственности не несёт.</div>
        </details>
        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end", flexWrap: "wrap" }}>
          <a href="https://t.me/voicevocalclub/1" target="_blank" rel="noopener noreferrer" onClick={() => setGeneralChatPopup(false)} style={{ background: "#2e7d32", color: "#fff", borderRadius: 8, padding: "8px 14px", textDecoration: "none", fontWeight: 600 }}>Открыть чат</a>
          <button type="button" className="link-btn" onClick={() => setGeneralChatPopup(false)}>Закрыть</button>
        </div>
      </div>
    </div>
  ) : null;

const showFullUi = guestHasOrdered(); const limitedView = showFullUi && !meInfo?.has_permanent_profile && readGuestOrderCount() < 3; const unlockNoticeOpen = showFullUi && !meInfo?.has_permanent_profile && readGuestOrderCount() >= 3 && !isUnlockNoticeSeen();
  useEffect(() => {
    if (!queueOpen) return undefined;
    function onOutside(e) {
      if (queueSectionRef.current && !queueSectionRef.current.contains(e.target)) setQueueOpen(false);
    }
    document.addEventListener("pointerdown", onOutside, true);
    return () => document.removeEventListener("pointerdown", onOutside, true);
  }, [queueOpen]);
  const [titleHint, setTitleHint] = useState(false);
  const [categoryPicking, setCategoryPicking] = useState(false);
  const [songConfirming, setSongConfirming] = useState(false);
  // Ссылка, по которой гость нашёл песню ("🔗 Ссылка") — уходит с заказом.
  const [songUrl, setSongUrl] = useState(null);
  const [songKaraoke, setSongKaraoke] = useState(false);
  const nameTypingHint = useTypingPlaceholder(SIMPLE_NAME_PHRASES, !songTitle);
  const artistTypingHint = useTypingPlaceholder(SIMPLE_ARTIST_PHRASES, !artist);
  // Палец 👆 ведёт гостя при первом заказе (запрос 2026-10-28, уточнено):
  // Простой поиск → наименование → исполнитель → категория. Каждый следующий шаг
  // наступает через 2 секунды паузы; после первого отправленного заказа всё гаснет навсегда.
  const [guideDone, setGuideDone] = useState(() => {
    try { return localStorage.getItem("guideDone") === "1"; } catch { return false; }
  });
  const [guideStep, setGuideStep] = useState("mode");
  // Профиль вынесен наверх, слева от кнопки «Язык» (запрос 2026-10-28): кнопка-квадратик
  // в шапке открывает/закрывает раздел под шапкой.
  const [profileTopOpen, setProfileTopOpen] = useState(false);
  // Открыт профиль — на экране остаются только профиль и кнопка «Назад» (см. App.css).
  useEffect(() => {
    document.body.classList.toggle("profile-only", Boolean(profileTopOpen));
    return () => document.body.classList.remove("profile-only");
  }, [profileTopOpen]);
  // Раздел «Профиль» закрывается сам после 5 минут без нажатий и прокрутки
  // (запрос пользователя): если гость печатает в поле — не закрываем.
  useEffect(() => {
    if (!profileTopOpen) return undefined;
    const IDLE_MS = 5 * 60 * 1000;
    const events = ["pointerdown", "keydown", "touchstart", "scroll"];
    let timer = null;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const el = document.activeElement;
        const typing = el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA");
        if (typing) {
          arm();
          return;
        }
        setProfileLogin(false);
        setProfileTopOpen(false);
      }, IDLE_MS);
    };
    events.forEach((e) => window.addEventListener(e, arm, true));
    arm();
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, arm, true));
    };
  }, [profileTopOpen]);
  const guideRunning = !guideDone && view === "home" && meInfo?.table_no != null && searchStyle === "simple";
  useEffect(() => {
    if (!guideRunning || guideStep !== "mode") return;
    const t = setTimeout(() => setGuideStep("name"), 2000);
    return () => clearTimeout(t);
  }, [guideRunning, guideStep]);
  useEffect(() => {
    // Пока гость пишет в наименование, таймер сбрасывается; после паузы — исполнитель.
    if (!guideRunning || guideStep !== "name" || !songTitle.trim()) return;
    const t = setTimeout(() => setGuideStep("artist"), 2000);
    return () => clearTimeout(t);
  }, [guideRunning, guideStep, songTitle]);
  useEffect(() => {
    if (!guideRunning || guideStep !== "artist" || !artist.trim()) return;
    const t = setTimeout(() => setGuideStep("category"), 2000);
    return () => clearTimeout(t);
  }, [guideRunning, guideStep, artist]);
  let guideTarget = null;
  if (guideRunning) {
    if (guideStep === "mode") guideTarget = '[data-guide="simple-search"]';
    else if (guideStep === "name") guideTarget = '[data-guide="name"]';
    else if (guideStep === "artist") guideTarget = '[data-guide="artist"]';
    else guideTarget = ".service-picker__toggle";
  }
  const [guideBox, setGuideBox] = useState(null);
  useEffect(() => {
    if (!guideTarget) { setGuideBox(null); return; }
    const el = document.querySelector(guideTarget);
    if (!el) { setGuideBox(null); return; }
    const place = () => {
      const r = el.getBoundingClientRect();
      // Скрытая кнопка имеет нулевой размер: палец в таком случае не показываем (иначе он уходит в угол экрана).
      if (r.width === 0 && r.height === 0) { setGuideBox(null); return; }
      setGuideBox({ left: r.left + 10, top: r.bottom - 6 });
    };
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    const t = setTimeout(place, 400);
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      clearTimeout(t);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [guideTarget]);
  const [extraCatsOpen, setExtraCatsOpen] = useState(true);
  const songListsOpen = songListsTab != null;
  const turnToastShownRef = useRef(new Set());
  useEffect(() => {
    let text = null;
    queue.forEach((item, index) => {
      if (!item.is_mine || (index !== 1 && index !== 2)) return;
      const mark = `${item.song_title}|${index}`;
      if (turnToastShownRef.current.has(mark)) return;
      turnToastShownRef.current.add(mark);
      if (text && index === 2) return;
      text =
        index === 2
          ? `🎤 Приготовьтесь! До вашей песни «${shortSongText(item.song_title)}» осталось 2 песни.`
          : `🎤 Вы следующий! Ваша песня «${shortSongText(item.song_title)}» — сразу после этой.`;
    });
    if (!text) return;
    setTurnToast(text);
    try {
      // ИЗМЕНЕНО (2026-11): звук и вибрация, как у остальных сообщений.
      playChatAlert();
    } catch {
      // вибрация недоступна — не страшно
    }
  }, [queue]);
  useEffect(() => {
    if (!turnToast) return undefined;
    const timer = setTimeout(() => setTurnToast(null), 30000);
    return () => clearTimeout(timer);
  }, [turnToast]);
  const [services, setServices] = useState([]);
  // Крейзи-плашка (запрос 2026-10-30): показывается, когда в очереди уже достаточно песен.
  const [crazyOffer, setCrazyOffer] = useState(false);
  const crazyService = services.find((c) => c.name === "CRAZY") || null;
  const [crazyMode, setCrazyMode] = useState(false);
  const [crazyConfirm, setCrazyConfirm] = useState(false);
  const [crazyHideChecked, setCrazyHideChecked] = useState(false);
  const [ordersCollapsed, setOrdersCollapsed] = useState(false);
  useEffect(() => { if (!crazyOffer && crazyHideChecked) writeCrazyHide(meInfo?.sung_total ?? 0); }, [crazyOffer]);
  // Шаг "категория" (запрос пользователя 2026-10): песня и исполнитель введены, категории ещё нет —
  // на экране только кнопка категории.
  const categoryStep = !CATEGORIES_HIDDEN && Boolean(songTitle.trim() && artist.trim() && !serviceId && !categoryPicking && !typingField) && services.length > 0;
  const [favoriteBusyOrderId, setFavoriteBusyOrderId] = useState(null);
  const [favoriteMessage, setFavoriteMessage] = useState(null);
  const [replacingOrderId, setReplacingOrderId] = useState(null);
  // Замена песни через общий блок заказа (запрос 2026-12-28): null — обычный заказ.
  const [replaceTarget, setReplaceTarget] = useState(null);
  // Строка в "Мои заказы", где уже выбрали песню (категорию) для повторного заказа —
  // у остальных строк подсказка-мигание гаснет (2026-10-14).
  const [reorderPickedId, setReorderPickedId] = useState(null);
  const [replaceBusyOrderId, setReplaceBusyOrderId] = useState(null);
  // ДОБАВЛЕНО (2026-09-20, жалоба "нет возможности удалить" в "Мои заказы").
  const [cancelBusyOrderId, setCancelBusyOrderId] = useState(null);
  const [cancelError, setCancelError] = useState(null);
  // ДОБАВЛЕНО (2026-10): массовое удаление не спетых заказов (без KJ).
  const [bulkCancelBusy, setBulkCancelBusy] = useState(false);
  const [bulkCancelInfo, setBulkCancelInfo] = useState(null);
  // ТЗ п.45 (финальная единая модель входа) — показывает ли экран "стол +
  // Google" прямо сейчас; открывается попыткой заказать, будучи Role 5
  // (см. handleSubmitOrder), закрывается после успешной активации (см.
  // handleActivated) или если гость сам передумал.
  const [showActivation, setShowActivation] = useState(false);
  // Вход через Google: после второго заказа (без постоянного профиля) — плашка «Подробнее» → полное описание.
  const [googleGate, setGoogleGate] = useState(null);
  const [gateDontShow, setGateDontShow] = useState(false);
  // Вход через Google из профиля (открывает тот же экран «стол + Google»).
  const [profileLogin, setProfileLogin] = useState(false);
  const [vipOfferHidden, setVipOfferHidden] = useState(false);
  const vipOfferNeeded = !!meInfo && !meInfo.is_vip && (meInfo.orders_total ?? 0) >= 30 && !meInfo.vip_request_pending && !vipOfferHidden && !isVipOfferDismissed();
  // Показываем после двух активных заказов, потом повтор каждые 5 песен; «Больше не показывать» — навсегда.
  const ordersNeedGoogle = !!meInfo && !meInfo.has_permanent_profile && (meInfo.orders_count ?? 0) >= 2 && !isGoogleGateDismissed() && readGuestOrderCount() >= readGoogleGateNext();
  // Категорию без песни и исполнителя не открываем: показываем короткую подсказку (запрос 2026-10-28).
  const [categoryNotice, setCategoryNotice] = useState(null);
  // Плашка "Сначала выберите наименование песни и исполнителя" (запрос 2026-10-29).
  const [songWarning, setSongWarning] = useState(false);
  // Короткая подсказка рядом с категориями; пропадает сама через 3 секунды.
  function flashCategoryNotice(text) {
    setCategoryNotice(text);
    setTimeout(() => setCategoryNotice((cur) => (cur === text ? null : cur)), 3000);
  }

  // Шаг 1: получить/создать гостевую сессию для этого клуба (ТЗ: аналог
  // старого deep-link venue{id}_table{n} — сама возможность открыть
  // ссылку с club_id и есть право заказывать за этим столом, см.
  // backend/routes/guest.py::create_session).
  //
  // bootstrapPromiseRef — React 18 StrictMode в dev-режиме намеренно
  // монтирует этот эффект дважды подряд (mount -> cleanup -> mount), чтобы
  // ловить именно такой класс багов. Раньше повторный POST
  // /api/guest/session был безобиден — оба вызова создавали одинаково
  // валидную независимую гостевую сессию, лишняя просто не использовалась.
  // С групповым столом (утверждённая спецификация) это уже НЕ безобидно:
  // два реальных запроса для одного и того же стола — это два разных
  // guest_id, и только один может стать админом, второй попадёт в pending
  // — а применённым в состоянии React мог оказаться именно "проигравший".
  // Найдено живым Playwright-тестом на реальном Vite dev server (там
  // StrictMode активен). Фикс — расшарить сам промис между обоими вызовами
  // эффекта через ref: реальный сетевой запрос уходит только один раз, а
  // применяет результат тот вызов эффекта, который не будет отменён
  // (в паре StrictMode это второй — его cleanup сработает только при
  // настоящем размонтировании).
  const bootstrapPromiseRef = useRef(null);
  useEffect(() => {
    if (linkInvalid) return undefined;

    let cancelled = false;

    async function loadOrCreateSession() {
      const stored = loadStoredSession(clubId);
      if (stored?.token) {
        try {
          const me = await api.me(stored.token);
          return { session: stored, meInfo: me };
        } catch {
          // Токен истёк/невалиден — создаём новую сессию ниже, как будто
          // гость открыл ссылку впервые.
        }
      }
      const created = await api.createSession(clubId);
      storeSession(clubId, created);
      const me = await api.me(created.token);
      return { session: created, meInfo: me };
    }

    async function bootstrap() {
      if (!bootstrapPromiseRef.current) {
        bootstrapPromiseRef.current = loadOrCreateSession();
      }
      try {
        const result = await bootstrapPromiseRef.current;
        if (cancelled) return;
        setSession(result.session);
        setMeInfo(result.meInfo);
      } catch (err) {
        if (!cancelled) {
          setInitError(err instanceof ApiError ? err.message : String(err));
        }
      }
    }

    bootstrap();
    return () => {
      cancelled = true;
    };
  }, [clubId, linkInvalid]);

  // ИЗМЕНЕНО (2026-09-24, см. ORDERS_TABS выше) — какой запрос уйдёт на
  // сервер, зависит от открытой вкладки: "current" всегда ?scope=session
  // (весь список гостя за этот визит, без кнопок периода), "history" —
  // прежний ?days=N по orderHistoryDays. И то, и другое кладём в общий
  // orders — сами вкладки на экране никогда не видны одновременно, так что
  // отдельное состояние на каждую было бы лишним.
  const refreshOrders = useCallback(async () => {
    if (!session) return;
    try {
      const data = await api.listMyOrders(
        session.token,
        ordersTab === "current" ? { scope: "session" } : { days: orderHistoryDays },
      );
      // История: последние заказы сверху (запрос пользователя 2026-10).
      setOrders(
        ordersTab === "history" && Array.isArray(data)
          ? [...data].sort((a, b) => (b.id || 0) - (a.id || 0))
          : data,
      );
    } catch {
      // Временный сбой поллинга — не блокируем форму заказа баннером.
    }
  }, [session, ordersTab, orderHistoryDays]);

  const refreshQueue = useCallback(async () => {
    if (!session) return;
    try {
      const data = await api.getQueue(session.token);
      // Скрыто KJ: сервер отдаёт {visible: false}; иначе — обычный список.
      const hidden = !Array.isArray(data) && data?.visible === false;
      setQueueVisible(!hidden);
      setQueue(Array.isArray(data) ? data : []);
    } catch {
      // Живая очередь — не критично, если один опрос не удался.
    }
  }, [session]);

  // Баланс/кэшбэк VIP меняются на бэкенде асинхронно — в момент
  // charge_at_completion(), т.е. когда песня реально доиграна в VirtualDJ,
  // а не по действию самого гостя в этой вкладке. Без отдельного опроса
  // meInfo обновлялся бы только один раз при входе и оставался бы
  // "замороженным" на старом балансе до перезагрузки страницы — гость не
  // увидел бы списание/кэшбэк за уже спетую песню. Найдено и исправлено
  // по итогам live-теста (см. финальный отчёт, п. VIP balance).
  const refreshMe = useCallback(async () => {
    if (!session) return;
    try {
      const data = await api.me(session.token);
      setMeInfo(data);
    } catch (err) {
      // Блокировка KJ (закрытие стола из панели) — показываем плашку "Стол закрыт".
      if (err instanceof ApiError && err.code === "GUEST_BLOCKED") {
        setClosedSignal((n) => n + 1);
        setMeInfo((prev) => (prev ? { ...prev, table_no: null } : prev));
      }
      // Иначе — временный сбой опроса, не критично, следующий тик подтянет.
    }
  }, [session]);

  // oxlint: "set-state-in-effect" ожидаемо и здесь, и в следующих эффектах —
  // то же самое опросное обновление внешнего состояния (заказов/очереди/
  // профиля), что и в ChatPanel выше, по той же причине (нет WebSocket у
  // Guest App).
  useEffect(() => {
    if (!session) return undefined;
    refreshOrders();
    const id = setInterval(refreshOrders, POLL_ORDERS_MS);
    return () => clearInterval(id);
  }, [session, refreshOrders]);

  // ДОБАВЛЕНО (2026-10-18, запрос пользователя): ведущий изменил категорию
  // песни — гость подтверждает («Да») или удаляет песню. Пока гость не ответил,
  // песня стоит в очереди со старой категорией (см. vdj_service.respond_category_change).
  const pendingCategoryOrder = useMemo(
    () => (Array.isArray(orders) ? orders.find((o) => o.pending_category_at) || null : null),
    [orders],
  );
  const [categoryBusy, setCategoryBusy] = useState(false);
  const pendingCategory = pendingCategoryOrder
    ? services.find((s) => String(s.id) === String(pendingCategoryOrder.pending_service_id)) || null
    : null;
  const pendingCategoryName = pendingCategory?.name || "Без категории";
  const pendingCategoryPrice = !pendingCategory
    ? ""
    : pendingCategory.is_free
      ? "Бесплатно"
      : `Цена: ${pendingCategory.price} лей`;

  async function answerCategoryChange(accept) {
    if (!pendingCategoryOrder || !session || categoryBusy) return;
    setCategoryBusy(true);
    try {
      await api.respondCategoryChange(session.token, pendingCategoryOrder.id, accept);
    } catch {
      // уже ответили или сбой сети — список обновим ниже
    } finally {
      setCategoryBusy(false);
      refreshOrders();
    }
  }

  // Когда появляется любая плашка (подтверждение заказа, крейзи, смена категории, сообщения), прячем клавиатуру,
  // чтобы плашка не перекрывалась клавиатурой.
  useEffect(() => {
    const plateOpen = !!(internetHint || crazyOffer || songWarning || showFirstOrderNotice || pendingCategoryOrder || chatPopup);
    if (!plateOpen) return;
    const el = document.activeElement;
    if (el && typeof el.blur === "function") el.blur();
  }, [internetHint, crazyOffer, songWarning, showFirstOrderNotice, pendingCategoryOrder, chatPopup]);

  // Обратный отсчёт на ответ о смене категории (5 минут; потом смена применяется сама).
  const [categoryNow, setCategoryNow] = useState(() => Date.now());
  useEffect(() => {
    if (!pendingCategoryOrder) return undefined;
    const timer = setInterval(() => setCategoryNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pendingCategoryOrder]);
  const categoryLeftSec = pendingCategoryOrder?.pending_category_at
    ? Math.max(0, Math.ceil((new Date(pendingCategoryOrder.pending_category_at).getTime() + 5 * 60 * 1000 - categoryNow) / 1000))
    : null;
  const categoryLeftText = categoryLeftSec === null
    ? ""
    : `${Math.floor(categoryLeftSec / 60)}:${String(categoryLeftSec % 60).padStart(2, "0")}`;

  const categoryPopupEl = pendingCategoryOrder ? (
    <div className="msg-popup-overlay" role="alertdialog" aria-modal="true">
      <div className="msg-popup">
        <div className="msg-popup__title">🎚️ Смена категории</div>
        <div className="msg-popup__text">
          {`Ведущий изменил категорию песни „${shortSongText(pendingCategoryOrder.song_title)}“ на „${pendingCategoryName}“`}
        </div>
        {pendingCategoryPrice && <div className="msg-popup__text">{pendingCategoryPrice}</div>}
        {categoryLeftSec !== null && (
          <div className="msg-popup__text">
            Ответьте в течение {categoryLeftText}. Если не ответите, категория сменится автоматически.
          </div>
        )}
        <div className="msg-popup__actions">
          <button type="button" disabled={categoryBusy} onClick={() => answerCategoryChange(true)}>
            Да
          </button>
          <button
            type="button"
            className="link-btn"
            disabled={categoryBusy}
            onClick={() => answerCategoryChange(false)}
          >
            Удалить песню
          </button>
        </div>
      </div>
    </div>
  ) : null;

  useEffect(() => {
    if (!session) return undefined;
    refreshQueue();
    const id = setInterval(refreshQueue, POLL_QUEUE_MS);
    return () => clearInterval(id);
  }, [session, refreshQueue]);

  useEffect(() => {
    if (!session) return undefined;
    const id = setInterval(refreshMe, POLL_ME_MS);
    return () => clearInterval(id);
  }, [session, refreshMe]);

  // Тарифы клуба — статичны на время сессии, опрос не нужен, достаточно
  // загрузить один раз после готовности сессии (аудит Role 3/4/5, п.12).
  useEffect(() => {
    if (!session) return;
    api.listServices(session.token).then(setServices).catch(() => {});
  }, [session]);

  // ИЗМЕНЕНО (2026-09-23, запрос пользователя): раньше здесь автоматически
  // подставлялся тариф (сначала первый по id, потом принудительно "KARAOKE
  // — 35"), как только загружался список услуг — именно поэтому гость не
  // замечал сам факт выбора категории, за него уже выбрали. Решение
  // пользователя: категория выбирается заново при КАЖДОМ заказе (и при
  // каждой замене песни — см. ReplaceForm), поэтому автоподстановки больше
  // нет — select ниже начинается пустым, с плейсхолдером "Выберите
  // категорию…", и через required/disabled-плейсхолдер браузер не даст
  // отправить форму без осознанного выбора.

  // Вынесено из handleSubmitOrder, чтобы этим же кодом мог воспользоваться
  // handleActivated выше — после единственного экрана "стол + Google"
  // нужно закончить то же самое действие уже настоящим (новым) токеном, а
  // не токеном, который был в session на момент нажатия "Заказать".
  async function submitOrderWithToken(token, overrideServiceId) {
    // Выбор категории сразу отправляет заказ (запрос 2026-10): категория передаётся явно,
    // потому что состояние serviceId в этот момент ещё старое.
    const sid = overrideServiceId !== undefined ? overrideServiceId : serviceId;
    setSubmitting(true);
    setSubmitError(null);
    setSubmitOk(null);
    if (replaceTarget) {
      try {
        if (!sid) {
          setSubmitError("Выберите категорию");
          return;
        }
        await api.replaceOrder(token, replaceTarget.id, songTitle.trim(), artist.trim() || null, Number(sid));
        cancelReplaceTarget();
        setSubmitOk("replace");
        window.scrollTo({ top: 0, behavior: "smooth" });
        await refreshOrders();
      } catch (err) {
        setSubmitError(err instanceof ApiError ? err.message : String(err));
      } finally {
        setSubmitting(false);
      }
      return;
    }
    try {
      const created = await createOrderMarked(
        token, songTitle.trim(), artist.trim() || null,
        sid ? Number(sid) : null,
        toneOn && tone != null ? tone : null,
        songUrl,
        songUrl ? songKaraoke : false,
      );
      setSongTitle("");
      setArtist("");
      setSongUrl(null);
      setSongKaraoke(false);
      setAiSearchStarted(false);
      setFinderInit("link");
      setSearchKey((k) => k + 1);
      setServiceId("");
      setToneOn(false);
      setTone(null);
      // queue_position — номер места в общей очереди клуба (см. docstring
      // table_board_service.get_club_queue_positions на бэкенде); "0" — на
      // случай (не должен происходить в штатной работе), если сервер по
      // какой-то причине его не прислал, тогда просто "Заказ отправлен!".
      setSubmitOk(created.queue_position ?? 0);
      // Первый заказ отправлен — подсказка-палец и её миганье больше не нужны (запрос 2026-10-28).
      setGuideDone(true);
      try { localStorage.setItem("guideDone", "1"); } catch { /* браузер не даёт сохранить — ничего страшного */ }
      // Чтобы уведомление было видно сразу, прокручиваем экран к началу (запрос 2026-10).
      window.scrollTo({ top: 0, behavior: "smooth" });
      await refreshOrders();
    } catch (err) {
      setSubmitError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  function isCrazyService(service) {
    return !!service && (service.name || "").trim().toUpperCase() === "CRAZY";
  }

  function handleSelectService(rawValue) {
    const service = services.find((s) => String(s.id) === rawValue);
    if (isCrazyService(service)) {
      setPendingCrazyServiceId(rawValue);
      return; // подтверждение в модалке ниже решит, применять ли выбор
    }
    setServiceId(rawValue);
  }

  function confirmCrazySelection() {
    setServiceId(pendingCrazyServiceId);
    setPendingCrazyServiceId(null);
  }

  function cancelCrazySelection() {
    setPendingCrazyServiceId(null);
  }

  // Обычное караоке без категорий: когда заполнены название и исполнитель, через 2 секунды после ввода появляется плашка "Ок / Отмена".
  useEffect(() => {
    // Заказ по ссылке ведёт своей плашкой: обычная плашка «Заказать за N лей?» не должна перебивать её.
    if (!CATEGORIES_HIDDEN || !songTitle.trim() || !artist.trim() || songUrl) return undefined;
    const t = setTimeout(() => {
      const karaoke = services.find((c) => c.name === "KARAOKE" || c.description === "Обычное караоке");
      const target = crazyMode ? crazyService : karaoke;
      if (!target) return;
      if (!crazyMode) setServiceId(String(karaoke.id));
      // Если уже открыта плашка по ссылке (100 лей), обычная плашка её не заменяет.
      setInternetHint((prev) => prev || { name: target.description || target.name, price: target.price, fromLink: false, auto: true, crazy: crazyMode, song: songTitle.trim(), artistName: artist.trim() });
    }, 2000);
    return () => clearTimeout(t);
  }, [songTitle, artist, services, songUrl, crazyMode]);

  async function handleSubmitOrder(event) {
    event.preventDefault();
    if (!session || !songTitle.trim()) return;
    if (CATEGORIES_HIDDEN) {
      // Заказ по ссылке уже показал свою плашку (100 лей) — обычная плашка (35 лей) не должна её менять.
      if (songUrl) return;
      // Обычное караоке по умолчанию: сначала подтверждение цены, как при заказе по ссылке.
      const karaoke = services.find((c) => c.name === "KARAOKE" || c.description === "Обычное караоке");
      if (!karaoke) { setSubmitError("Категория «Обычное караоке» не найдена"); return; }
      if (!artist.trim()) { setSongWarning(true); setTitleHint(true); setTimeout(() => setTitleHint(false), 6000); return; }
      setServiceId(String(karaoke.id));
      setInternetHint({ name: karaoke.description || karaoke.name, price: karaoke.price, fromLink: false });
      return;
    }
    // EXCLUSIVE теперь может быть и по ссылке, и по названию/исполнителю (запрос 2026-10-28):
    // выбор делается в меню категории, поэтому здесь ссылку больше не требуем.

    // Ознакомительная плашка перед первым заказом (один раз в этом браузере).
    if (!replaceTarget && meInfo?.first_order_banner?.enabled && !isFirstOrderNoticeSeen()) {
      setShowFirstOrderNotice(true);
      return;
    }
    await proceedSubmitOrder();
  }

  function acknowledgeFirstOrderNotice() {
    markFirstOrderNoticeSeen();
    setShowFirstOrderNotice(false);
    proceedSubmitOrder();
  }

  // Плашка «Спасибо, что поёте с нами»: берём свежие данные гостя с сервера, чтобы не опираться на старый счётчик.
  async function googleGateDue() {
    let count = meInfo?.orders_count ?? 0;
    let hasProfile = !!meInfo?.has_permanent_profile;
    if (session?.token) {
      try {
        const fresh = await api.me(session.token);
        setMeInfo(fresh);
        count = fresh.orders_count ?? 0;
        hasProfile = !!fresh.has_permanent_profile;
      } catch { /* нет связи — берём то, что уже есть */ }
    }
    return !hasProfile && count >= 2 && !isGoogleGateDismissed() && readGuestOrderCount() >= readGoogleGateNext();
  }

  async function proceedSubmitOrder() {
    if (!session || !songTitle.trim()) return;

    if (replaceTarget) {
      await submitOrderWithToken(session.token);
      return;
    }

    // ТЗ п.45 (финальная единая модель входа): до выбора стола и входа
    // через Google заказ фактически не отправляется — вместо запроса
    // открывается единственный экран активации (см. ActivationPanel и
    // handleActivated выше), который сам довершит именно это действие.
    if (await googleGateDue()) { scheduleGoogleGate(); setGoogleGate("short"); return; }
    if (!activated) {
      setSubmitError(null);
      setShowActivation(true);
      return;
    }

    await submitOrderWithToken(session.token);
  }

  async function handleAddFavorite(order) {
    setFavoriteBusyOrderId(order.id);
    setFavoriteMessage(null);
    try {
      await api.addFavorite(session.token, order.song_title, order.artist, order.service_id);
      setFavoriteMessage("Добавлено в избранное");
    } catch (err) {
      setFavoriteMessage(err instanceof ApiError ? err.message : String(err));
    } finally {
      setFavoriteBusyOrderId(null);
    }
  }

  function cancelReplaceTarget() {
    setReplaceTarget(null);
    setSongTitle("");
    setArtist("");
    setServiceId("");
  }
  // Замена песни — тот же блок заказа, что на главном экране, но с чистой формой:
  // гость сам вводит песню и исполнителя, выбирает категорию и жмёт заказ.
  function handleToggleReplace(orderId) {
    if (replaceTarget && replaceTarget.id === orderId) {
      cancelReplaceTarget();
      return;
    }
    const target = orders.find((x) => x.id === orderId);
    if (!target) return;
    setReplaceTarget({ id: orderId });
    setSongUrl(null);
    setSubmitError(null);
    setSongTitle("");
    setArtist("");
    setServiceId("");
    // Список «Мои заказы» в режиме «на весь экран» прячет блок заказа — закрываем его.
    setOrderExtra(null);
    setTimeout(() => {
      const panel = document.querySelector(".order-form-panel");
      if (panel) panel.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  }

  // Ошибка (например, гонка: заказ как раз перешёл в processing между
  // опросом списка и нажатием "Сохранить") намеренно НЕ перехватывается
  // здесь — она пробрасывается наверх, в ReplaceForm.handleSubmit, чтобы
  // показаться прямо рядом с формой замены, а не общим баннером страницы.
  //
  // ИЗМЕНЕНО (2026-09-20, решение пользователя "Нужно одобрение KJ"):
  // api.replaceOrder теперь создаёт только заявку (OrderChangeRequest) —
  // песня в самом заказе ещё не изменилась. refreshOrders() после этого
  // подтянет order.pending_change_request (см. routes/guest.py::
  // list_my_orders), и OrderRow сам покажет "ждите решения ведущего"
  // вместо формы замены — здесь менять больше нечего, просто перезагружаем
  // список, как и раньше.
  async function handleReplaceOrder(orderId, songTitle, artist, serviceId) {
    setReplaceBusyOrderId(orderId);
    try {
      await api.replaceOrder(session.token, orderId, songTitle, artist, serviceId);
      setReplacingOrderId(null);
      await refreshOrders();
    } finally {
      setReplaceBusyOrderId(null);
    }
  }

  // ДОБАВЛЕНО (2026-09-20, жалоба "нет возможности удалить" в "Мои заказы").
  //
  // ИЗМЕНЕНО ТЕМ ЖЕ ДНЁМ (решение пользователя "Нужно одобрение KJ (запрос
  // → Одобрить/Отклонить)"): api.cancelOrder больше не отменяет заказ
  // немедленно — она создаёт заявку (см. vdj_service.request_order_cancel),
  // которую должен одобрить KJ. Заказ поэтому НЕ пропадает из списка сразу
  // после нажатия — он останется на месте (просто с показанным статусом
  // ожидания, см. OrderRow выше) и уйдёт из "Мои заказы" только когда KJ
  // одобрит заявку и заказ реально станет rejected.
  async function handleCancelOrder(orderId) {
    setCancelBusyOrderId(orderId);
    setCancelError(null);
    try {
      await api.cancelOrder(session.token, orderId);
      await refreshOrders();
    } catch (err) {
      setCancelError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setCancelBusyOrderId(null);
    }
  }

  // ДОБАВЛЕНО (2026-10, решение пользователя "без контроля KJ, удалять можно,
  // если это не первая или вторая песня"): гость удаляет все свои не спетые
  // заказы сразу. Первые две песни стола сервер не трогает.
  async function handleCancelUnplayed() {
    if (!window.confirm("Удалить все ваши неспетые песни?")) return;
    if (!window.confirm("Точно удалить? Это действие нельзя отменить. Неспетые песни будут удалены.")) return;
    setBulkCancelBusy(true);
    setCancelError(null);
    setBulkCancelInfo(null);
    try {
      const data = await api.cancelUnplayedOrders(session.token);
      setBulkCancelInfo(
        data && data.cancelled
          ? `Удалено песен: ${data.cancelled}`
          : "Удалять нечего: неспетых песен нет"
      );
      await refreshOrders();
    } catch (err) {
      setCancelError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBulkCancelBusy(false);
    }
  }

  // ТЗ п.45 (финальная единая модель входа): вызывается один раз, сразу
  // после успешного "стол + Google" в ActivationPanel — единственного
  // способа стать Role 4. Не переиспользуем refreshOrders/refreshMe-
  // замыкания старой сессии — редкий случай "уже входил с другого
  // устройства" меняет guest_id, поэтому запросы явно делаются с НОВЫМ
  // токеном, а не через стейт предыдущего рендера (существующие данные
  // гостя — избранное/заказы — при этом никуда не деваются, см. отчёт по
  // п.45: они уже записаны на постоянный номер).
  async function handleActivated(result) {
    const activatedSession = { guest_id: result.guest_id, club_id: result.club_id, table_no: result.table_no, token: result.token };
    storeSession(clubId, activatedSession);
    setSession(activatedSession);
    setShowActivation(false);
    try {
      if (window.localStorage.getItem("kp_rules_hide") !== "1") setRulesPlate(true);
    } catch {
      setRulesPlate(true);
    }
    if (profileLogin) {
      setProfileLogin(false);
      setProfileTopOpen(true);
      setTimeout(() => setProfileTopOpen(false), 10000);
    }
    try {
      const me = await api.me(result.token);
      setMeInfo(me);
    } catch {
      // следующий опрос подтянет актуальное состояние
    }
    // Гость уже нажимал «Заказать» до того, как открылся этот экран
    // (иначе он бы не открылся, см. handleSubmitOrder) — значит форма
    // заказа уже заполнена, и после активации нужно сразу закончить то же
    // самое действие, а не заставлять нажимать «Заказать» второй раз.
    if (songTitle.trim()) {
      await submitOrderWithToken(result.token);
    } else {
      await refreshOrders();
    }
  }

  const [removedNoticeClosed, setRemovedNoticeClosed] = useState(false);
  // Гость принят на стол (admin/member) — поиск по умолчанию снова ИИ-поиск,
  // даже если до этого был выбран "Эксклюзив" (ссылка) или скриншот.
  useEffect(() => {
    const accepted = (meInfo?.table_no ?? null) != null && (meInfo?.table_group_status === "admin" || meInfo.table_group_status === "member");
    if (accepted) {
      setFinderInit("link");
      setSearchKey((k) => k + 1);
    }
  }, [meInfo?.table_group_status, meInfo?.table_no]);

  const legalPage = getLegalPage();
  if (legalPage) {
    return <LegalPageScreen page={legalPage} />;
  }

  if (linkInvalid) {
    return (
      <div className="app-shell centered">
        <h1>🎤 Karaoke</h1>
        <p className="error-text">
          Ссылка недействительна — не указан клуб. Отсканируйте QR-код на столе ещё раз.
        </p>
      </div>
    );
  }

  if (initError) {
    return (
      <div className="app-shell centered">
        <h1>🎤 Karaoke</h1>
        <p className="error-text">{initError}</p>
      </div>
    );
  }

  if (!session || !meInfo) {
    return (
      <div className="app-shell centered">
        <p>Загрузка…</p>
      </div>
    );
  }

  // ТЗ п.45 (финальная единая модель входа): гость может заказать только
  // пройдя единственный экран "стол + Google" — до этого он Role 5
  // (смотрит очередь, выбирает песню в форму, но не заказывает). Источник
  // истины — те же две проверки, что и на бэкенде в create_order
  // (TABLE_REQUIRED, затем GOOGLE_LINK_REQUIRED); это чисто UI-отражение,
  // а не отдельное правило.
  // Вход без Google (2026-10): стол выбран — заказ открыт (решает сервер,
  // см. create_order); постоянный профиль нужен только для избранного и VIP.
  const activated = meInfo.table_no != null;

  // Вход первым шагом (решение 2026-10-27): гость сначала вводит номер стола
  // и входит через Google, и только потом видит поиск песен и категории.
  if (!activated && !getLegalPage()) {
    return (
      <div className="app-shell centered">
        <h1>🎤 {meInfo.club_name || "Karaoke"}</h1>
        <div className="table-first-screen">
          {meInfo.table_removed && !removedNoticeClosed && (
            <>
              <div style={REMOVED_NOTICE_OVERLAY} />
              <section role="alert" style={REMOVED_NOTICE_BOX}>
                <p style={{ margin: 0 }}>🔒 Ваш стол закрыт. Нажмите ОК, чтобы выбрать стол заново.</p>
                <button type="button" style={REMOVED_NOTICE_BTN} onClick={() => setRemovedNoticeClosed(true)}>ОК</button>
              </section>
            </>
          )}
          <div className="entry-notice">{DEFAULT_ENTRY_NOTICE}</div>
          <ActivationPanel token={session.token} onActivated={handleActivated} onCancel={() => {}} firstStep />
        </div>
      </div>
    );
  }

  // Групповой стол (утверждённая спецификация, вариант А — полноценный
  // шлюз): без стола эта механика не действует вообще; со столом —
  // заказывать можно, только пока сервер считает гостя admin/member
  // (табличная проверка в create_order — источник истины, это чисто
  // UI-отражение того же самого условия, а не отдельное правило).
  const hasTable = meInfo.table_no != null;
  const groupOk = !hasTable || meInfo.table_group_status === "admin" || meInfo.table_group_status === "member";
  const canOrder = activated && groupOk;
  // ДОБАВЛЕНО (2026-10-18): поля названия и исполнителя скрыты, пока работает ИИ-поиск.
  // Показываются, если ИИ-поиск недоступен, или если выбранная песня пришла без исполнителя.
  // ДОБАВЛЕНО (2026-10-18): если ИИ-поиск не ответил хоть раз — поля названия и исполнителя открываются.

  // Экран "Сообщения" (запрос пользователя 2026-10-01) — собирает в одном
  // месте пополнение VIP-баланса, чат с ведущим и ещё два пункта-заглушки
  // под будущие функции ("Общий чат", "Заказ новой песни"), вместо того
  // чтобы это было разбросано по главному экрану.
  if (view === "screenshot") {
    return (
      <div className="app-shell">
        {chatPopupEl}
{categoryPopupEl}
        <header className="app-header">
          <h1>📷 Заказ через скриншот</h1>
          <button type="button" className="btn-link" onClick={() => setView("home")}>
            ← Назад
          </button>
        </header>
        <ScreenshotOrderPanel token={session.token} services={services} onDone={() => { setView("home"); setOrderExtra(null); setSearchStyle("simple"); }} onNeedGoogle={async () => { if (await googleGateDue()) { scheduleGoogleGate(); setGoogleGate("short"); return true; } return false; }} />
        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 12, padding: "0 4px" }}>
          <button type="button" className="btn-link" onClick={() => setView("home")} style={{ background: "transparent", color: "var(--accent)", border: "1px solid var(--accent)", borderRadius: 999, padding: "6px 12px", fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>
            ← Назад
          </button>
        </div>
      </div>
    );
  }

  if (view === "messages") {
    return (
      <div className="app-shell">
        {chatPopupEl}
{categoryPopupEl}
        <header className="app-header">
          <h1>✉️ Сообщения</h1>
          <button type="button" className="btn-link" onClick={() => setView("home")}>
            ← Назад
          </button>
        </header>

        <VipBalancePanel token={session.token} meInfo={meInfo} />

        {/* ИЗМЕНЕНО (запрос пользователя 2026-10-01, "чат Гости-KJ работает
        всегда") — раньше оба пункта ниже показывались только при
        meInfo.chat_enabled; пользователь явно уточнил, что чат с ведущим и
        заказ через скриншот должны работать всегда. chat_enabled остаётся
        зарезервирован под будущий отдельный чат "гость-гость" (пункт
        "Общий чат" ниже, пока заглушка). Порядок пунктов — по просьбе
        пользователя: 1) чат с ведущим, 2) заказ через скриншот, 3) общий
        чат (заглушка), 4) заказ новой песни (заглушка). */}
        <ChatPanel token={session.token} />

        {/* ИЗМЕНЕНО (2026-11): красивая карточка общего чата в Telegram. */}
        {meInfo?.chat_enabled && (
          <section style={{ background: "linear-gradient(135deg, #1e3a5f, #0f172a)", border: "1px solid #2b6cb0", borderRadius: 14, padding: 16, margin: "12px 0" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <div style={{ fontSize: 32 }}>💬</div>
              <div>
                <div style={{ fontWeight: 700, fontSize: 17 }}>Общий чат клуба</div>
                <div style={{ opacity: 0.8, fontSize: 13 }}>Объявления клуба, заказы песен и общение гостей</div>
              </div>
            </div>
            <a
              href="https://t.me/voicevocalclub/1"
              target="_blank"
              rel="noopener noreferrer"
              style={{ display: "block", marginTop: 12, textAlign: "center", background: "#229ED9", color: "#fff", borderRadius: 10, padding: "12px 16px", fontWeight: 700, textDecoration: "none" }}
            >
              ✈️ Открыть в Telegram
            </a>
          </section>
        )}

        <section className="panel">
          <h2>🎵 Заказ новой песни</h2>
          <p className="empty-hint">🛠 В разработке. Скоро заработает.</p>
        </section>
      </div>
    );
  }

  // Вход через Google из профиля: только кнопка входа, остальной экран скрыт.
  if (showFullUi && activated && profileLogin && !profileTopOpen) {
    return (
      <div className="app-shell">
        {chatPopupEl}
        <header className="app-header">
          <h1>🎤 {meInfo.club_name || "Karaoke"}</h1>
          <span className="app-header__table">Стол {tableLabel(meInfo.table_no)}</span>
        </header>
        <ActivationPanel token={session.token} onActivated={handleActivated} onCancel={() => setProfileLogin(false)} knownTableNo={meInfo.table_no} googleOnly />
      </div>
    );
  }

  return (
    <div className={`app-shell${favPicking || reorderPickedId != null ? " app-shell--fav-pick" : ""}${categoryPicking ? " app-shell--picking" : ""}${songConfirming || showActivation || categoryStep ? " app-shell--focus" : ""}${songListsOpen ? " app-shell--lists" : ""}`}>
      {generalChatPopupEl}
{chatPopupEl}
{categoryPopupEl}
      {googleGate && (
        <div className="msg-popup-overlay" role="dialog" aria-modal="true">
          <div className="msg-popup">
            {googleGate === "short" ? (
              <>
                <div className="msg-popup__title">Спасибо, что поёте с нами!</div>
                <div className="msg-popup__text">Теперь вам доступны больше функций.</div>
                <label style={{ display: "flex", alignItems: "center", gap: 8, margin: "8px 0" }}>
                  <input type="checkbox" checked={gateDontShow} onChange={(e) => setGateDontShow(e.target.checked)} />
                  Больше не показывать
                </label>
                <div className="msg-popup__actions">
                  <button type="button" style={{ background: "#c62828", borderColor: "#c62828", color: "#fff" }} onClick={() => { if (gateDontShow) setGoogleGateDismissed(); setGoogleGate(null); }}>Закрыть</button>
                  <button type="button" style={{ background: "#2e7d32", borderColor: "#2e7d32", color: "#fff" }} onClick={() => { if (gateDontShow) setGoogleGateDismissed(); setGoogleGate("long"); }}>Подробнее</button>
                </div>
              </>
            ) : (
              <>
                <div className="msg-popup__title">Вход через Google</div>
                <div className="msg-popup__text">
                  <p>Что даёт вход через Google:</p>
                  <ol>
                    <li>Возможность создать список избранных любимых песен.</li>
                    <li>Сохранять историю заказов и повторить трек из истории.</li>
                    <li>Доступ к личному профилю и сообщениям.</li>
                    <li>Доступ к групповому чату.</li>
                    <li>Контролировать свою очередь песен.</li>
                    <li>Смотреть спетые песни.</li>
                    <li>Доступны списки популярных песен и дуэты.</li>
                    <li>Возможность стать VIP-клиентом и получить доступ к VIP-функциям.</li>
                  </ol>
                </div>
                <div className="msg-popup__actions">
                  <button type="button" style={{ background: "#c62828", borderColor: "#c62828", color: "#fff" }} onClick={() => setGoogleGate(null)}>Закрыть</button>
                  <button type="button" style={{ background: "#2e7d32", borderColor: "#2e7d32", color: "#fff" }} onClick={() => { setGoogleGate(null); setProfileLogin(true); }}>Перейти в Google</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      {listOrder && listOrder.step === "confirm" ? (
        <div className="link-confirm-overlay msg-popup-overlay" role="alertdialog" aria-modal="true">
          <div className="link-confirm-plate">
            <p>{listOrder.song.artist ? <b>{listOrder.song.artist}</b> : null}{listOrder.song.artist ? " — " : ""}{shortSongText(listOrder.song.song_title)}</p>
            <p>Категория: <b>{listOrder.label}</b></p>
            <p>Цена {Number(listOrder.svc.price)} лей. Подтвердите заказ или отмените его.</p>
            <div className="link-confirm-buttons">
              <button type="button" className="link-confirm-yes" onClick={() => setListOrder({ ...listOrder, step: "send" })}>✅ Подтвердить {Number(listOrder.svc.price)} лей</button>
              <button type="button" className="link-confirm-cancel" onClick={() => { setListOrder(null); setSongTitle(""); setArtist(""); setSongUrl(null); setServiceId(""); }}>Отмена</button>
            </div>
          </div>
        </div>
      ) : null}
      {rulesPlate ? (
        <div className="msg-popup-overlay" role="dialog" aria-modal="true" style={{ zIndex: 1100 }}>
          <div className="msg-popup" style={{ maxWidth: 420, padding: 22, fontSize: 18, lineHeight: 1.45 }}>
            <div className="msg-popup__title" style={{ fontSize: 24, marginBottom: 12 }}>Правила</div>
            <div style={{ margin: "0 0 16px" }}>
              <p style={{ margin: "0 0 10px" }}>На один стол 2 песни.</p>
              <p style={{ margin: "0 0 10px" }}>Заказы идут <b>СТРОГО по нумерации столов</b>. А не по мере заказов.</p>
              <p style={{ margin: "0 0 10px" }}>Запрещены для заказа жанры: Тюремная лирика, Блатная романтика.</p>
              <p style={{ margin: "0 0 10px" }}>С уважением, Администрация</p>
            </div>
            <label style={{ display: "flex", alignItems: "center", gap: 10, margin: "12px 0 18px", fontSize: 18, fontWeight: 700 }}>
              <input type="checkbox" style={{ width: 22, height: 22 }} checked={rulesDontShow} onChange={(e) => setRulesDontShow(e.target.checked)} />
              Больше не показывать
            </label>
            <button type="button" style={{ display: "block", width: "100%", padding: 14, borderRadius: 10, border: "none", fontWeight: 800, fontSize: 20, color: "#fff", background: "#2e7d32", cursor: "pointer" }} onClick={closeRulesPlate}>Понятно</button>
          </div>
        </div>
      ) : null}
      {!googleGate && vipOfferNeeded && (
        <div className="msg-popup-overlay" role="dialog" aria-modal="true">
          <div className="msg-popup">
            <div className="msg-popup__title">Предлагаем стать VIP</div>
            <div className="msg-popup__text">У вас уже более 30 заказов. Предлагаем стать VIP-клиентом.</div>
            <div className="msg-popup__actions">
              <button type="button" style={{ background: "#c62828", borderColor: "#c62828", color: "#fff" }} onClick={() => { setVipOfferDismissed(); setVipOfferHidden(true); }}>Закрыть</button>
              <button type="button" style={{ background: "#2e7d32", borderColor: "#2e7d32", color: "#fff" }} onClick={async () => { setVipOfferDismissed(); setVipOfferHidden(true); try { await api.requestVip(session.token); } catch { /* заявка не ушла */ } }}>Стать VIP</button>
            </div>
          </div>
        </div>
      )}
      {songWarning && (
        <div className="msg-popup-overlay" role="alertdialog" aria-modal="true">
          <div className="msg-popup">
            <div className="msg-popup__title">⚠️ Внимание</div>
            <div className="msg-popup__text">Сначала выберите наименование песни и исполнителя</div>
            <div className="msg-popup__actions">
              <button type="button" onClick={() => setSongWarning(false)}>Понятно</button>
            </div>
          </div>
        </div>
      )}
      {showFirstOrderNotice && (
        <div className="msg-popup-overlay" role="alertdialog" aria-modal="true">
          <div className="msg-popup">
            <div className="msg-popup__title">ℹ️ Внимание</div>
            <div className="msg-popup__text">{meInfo?.first_order_banner?.text || ""}</div>
            <div className="msg-popup__actions">
              <button type="button" onClick={acknowledgeFirstOrderNotice}>
                Понятно
              </button>
            </div>
          </div>
        </div>
      )}
      
      {showFullUi && (
      <header className="app-header">
        {!limitedView && <h1>🎤 {meInfo.club_name || "Karaoke"}</h1>}<span className="app-header__table" style={{ display: guestHasOrdered() ? undefined : "none" }}>
          {meInfo.table_no != null ? `Стол ${tableLabel(meInfo.table_no)}` : "Без стола"}
        </span>
        {activated && (
          <button
            type="button"
            className="btn-link profile-top-btn"
            aria-expanded={profileTopOpen}
            onClick={() => setProfileTopOpen((v) => !v)}
          >
            <span className="profile-top-btn__icon" aria-hidden="true">👤</span>
            Профиль
          </button>
        )}
        <LanguageButton />
        <button type="button" className="btn-link" style={{ display: guestHasOrdered() && !limitedView ? undefined : "none" }} onClick={() => setView("messages")}>
          ✏️{unreadChat > 0 && <span style={{ marginLeft: 4, background: "#e5484d", color: "#fff", borderRadius: 999, padding: "0 6px", fontSize: 11 }}>{unreadChat}</span>}
        </button>
      </header>
      )}

      {showFullUi && activated && profileLogin && !profileTopOpen && (
        <ActivationPanel token={session.token} onActivated={handleActivated} onCancel={() => setProfileLogin(false)} knownTableNo={meInfo.table_no} googleOnly />
      )}
      {showFullUi && activated && profileTopOpen && (
        <div className="profile-only-block">
          <ProfileNamePanel token={session.token} meInfo={meInfo} onNameChanged={refreshMe} onGoogleLogin={() => setProfileLogin(true)} />
          {profileLogin && (
            <ActivationPanel token={session.token} onActivated={handleActivated} onCancel={() => setProfileLogin(false)} knownTableNo={meInfo.table_no} googleOnly />
          )}
          {/* Групповой стол внутри профиля (запрос 2026-10-28). Показываем только при включённом одобрении присаживания. */}
          {meInfo.group_approval_required && (
            <TableGroupPanel
              token={session.token}
              guestId={session.guest_id}
              hasTable={hasTable}
              status={meInfo.table_group_status}
              tableNo={meInfo.table_no}
              onGroupChanged={refreshMe}
            />
          )}
          <button type="button" className="btn profile-back-btn" onClick={() => setProfileTopOpen(false)}>
            ← Назад к панели заказов
          </button>
        </div>
      )}

      {showFullUi && !limitedView && <AddToHomeScreenHint />}<OfflineBanner />
      <WhatsNewBox />
            {submitOk != null && (
        <>
          <div style={ORDER_OK_OVERLAY} />
          <section role="alert" style={ORDER_OK_BOX}>
            <p style={{ margin: 0 }}>
              {submitOk === "replace"
                ? "✅ Заказ отправлен на замену. Ждите подтверждения ведущего."
                : "✅ Заказ принят. Ожидайте свою очередь."}
            </p>
            <button type="button" style={ORDER_OK_BTN} onClick={() => setSubmitOk(null)}>ОК</button>
          </section>
        </>
      )}
      <TableJoinBanner token={session?.token} status={meInfo.table_group_status} hasTable={meInfo.table_no != null} tableNo={meInfo.table_no} onGoOrders={() => { setView("home"); setOrderExtra(null); setFinderInit("link"); setSearchKey((k) => k + 1); const panel = document.querySelector(".order-form-panel"); if (panel) panel.scrollIntoView({ behavior: "smooth", block: "start" }); }} />
      <TableClosedBanner tableNo={meInfo?.table_no} enabled={Boolean(session)} signal={closedSignal} />

      {meInfo.table_close_receipt && !dismissedCloseRequestIds.has(meInfo.table_close_receipt.id) && (
        <TableCloseReceiptBanner
          closeRequest={meInfo.table_close_receipt}
          onDismiss={() =>
            setDismissedCloseRequestIds((prev) => new Set(prev).add(meInfo.table_close_receipt.id))
          }
        />
      )}

      <section className={`panel order-form-panel${favPicking || reorderPickedId != null ? " order-form-panel--fav-pick" : ""}${songConfirming ? " order-form-panel--confirm" : ""}${showActivation ? " order-form-panel--activation" : ""}${categoryStep ? " order-form-panel--category" : ""}${(orderExtra === "orders" || orderExtra === "history") && !ordersCollapsed ? " order-form-panel--orders-focus" : ""}`} style={orderExtra === "fav" ? { display: "none" } : undefined}>
        {/* ИЗМЕНЕНО (жалоба пользователя 2026-09-22: "возможность выбрать
        песню была у всех независимо от стола — а вот заказать только после
        выбора стола и входа в Google"): раньше AiSearch был внутри той же
        ветки, что и сама форма/кнопка "Заказать", поэтому пропадал вместе с
        ней, как только гость активирован (стол+Google), но ещё не одобрен в
        групповом столе (groupOk) — это две разные, не связанные вещи:
        групповой стол должен ограничивать только сам ЗАКАЗ (submit), а не
        возможность посмотреть/выбрать песню. Теперь AiSearch вынесен из
        ветки и виден всегда, независимо ни от activated, ни от groupOk —
        ограничивается (веткой ниже) только форма ввода со кнопкой
        "Заказать". */}
        <div className="search-style-choice" role="group" aria-label="Способ поиска">
          <h2 className="search-style-title" style={searchStyle === "smart" ? { display: "none" } : undefined}>Петь караоке</h2>
          <h2 className="search-style-plus-caption">Слушать песню</h2>
          <button
            type="button"
            data-guide="simple-search"
            className={`link-btn${searchStyle === "simple" ? " finder-modes__active" : ""}${guideRunning && guideStep === "mode" && !searchStyleTouched ? " search-style-blink" : ""}${searchStyle === "smart" ? " search-style-glow" : ""}`}
            onClick={() => { setOrderExtra(null); setSearchStyle("simple"); }}
          >
            <span style={searchStyle === "smart" ? { visibility: "hidden" } : undefined}>Заказ караоке</span>
          </button>
          <button
            type="button"
            className={`link-btn${searchStyle === "smart" ? " finder-modes__active" : ""}`}
            aria-label="Поиск по описанию и ссылке"
            aria-expanded={searchStyle === "smart"}
            onClick={() => { setOrderExtra(null); setSearchStyle(searchStyle === "smart" ? "simple" : "smart"); }}
          >
            +
          </button>
        {services.some((s) => s.section === "extra") ? (
          <div
            role="group"
            aria-label="Дополнительные категории"
            style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, gridColumn: "1 / -1", margin: "8px 0" }}
          >
            {services.filter((s) => s.section === "extra" && (extraCatsOpen || String(serviceId) === String(s.id))).map((s) => (
              <button
                key={s.id}
                type="button"
                className={`link-btn${String(serviceId) === String(s.id) ? " finder-modes__active" : ""}`}
                style={{ height: 46, boxSizing: "border-box", margin: 0, padding: "4px 8px", display: "flex", alignItems: "center", justifyContent: "center", textAlign: "center", lineHeight: 1.15, whiteSpace: "normal" }}
                onClick={() => { setServiceId(String(s.id)); setExtraCatsOpen(false); }}
              >
                {s.name} — {s.price} лей
              </button>
            ))}
          </div>
        ) : null}
        {!extraCatsOpen && services.some((s) => s.section === "extra") ? (
          <div style={{ gridColumn: "1 / -1", margin: "4px 0 8px" }}>
            <button type="button" className="link-btn" onClick={() => setExtraCatsOpen(true)}>Другая категория</button>
          </div>
        ) : null}
        </div>
        <div style={searchStyle === "simple" ? { display: "none" } : undefined}>
        <AiSearch
          key={`${searchKey}-${canOrder ? "ok" : "wait"}`}
          initialMode={finderInit}
          karaokeChecked={songKaraoke}
          onKaraokeChange={setSongKaraoke}
          token={session.token}
          onConfirmChange={setSongConfirming}
          active={aiSearchStarted}
          onSearchStart={() => setAiSearchStarted(true)}
          onAiStatus={(ok) => setAiSearchFailed(!ok)}
          onScreenshotHelp={() => {
            setView("screenshot");
          }}
          onSuggestOther={setTitleHint}
          onPick={(song) => {
            setSongTitle(song.title);
            setArtist(song.artist || "");
            setSongUrl(song.link || null);
            // Заказ по ссылке — сразу категория "Интернет", если она есть в списке гостя
            // (скрытые "Временно убрать" в /services не приходят).
            if (song.link) {
              const linkCategory = services.find((s) => s.link_default);
              if (linkCategory) {
                setServiceId(String(linkCategory.id));
                // Каждый заказ по ссылке: гость обязан подтвердить или отменить цену.
                setInternetHint({ name: linkCategory.name, price: linkCategory.price, fromLink: true });
              }
            }
          }}
          extra={orderExtra}
          showProfileTabs={!!meInfo.has_permanent_profile}
          showExtraRow={false}
          onExtra={(key) => {
            if (key === "orders") setOrdersTab("current");
            if (key === "history") setOrdersTab("history");
            setOrderExtra((prev) => (prev === key ? null : key));
          }}
        />
        </div>
        {internetHint ? (
          <div className="link-confirm-overlay" role="alertdialog" aria-modal="true">
            <div className="link-confirm-plate">
              {internetHint.auto ? (
                <>
                  <p><b>{internetHint.artistName}</b> — {internetHint.song}</p>
                  {internetHint.crazy ? <p>Песня вне очереди (Crazy)</p> : null}
                  <p>Заказать за {Number(internetHint.price)} лей?</p>
                </>
              ) : (
                <>
                  <p>{internetHint.fromLink !== false ? "Заказ по ссылке. " : ""}Категория: <b>{internetHint.name}</b></p>
                  <p>Цена {Number(internetHint.price)} лей. Подтвердите заказ или отмените его.</p>
                </>
              )}
              <div className="link-confirm-buttons">
                <button
                  type="button"
                  className="link-confirm-yes"
                  onClick={() => {
                    // Подтверждение цены и есть заказ: отправляем сразу, без второго "Заказать".
                    setInternetHint(null);
                    if (internetHint.crazy) {
                      setCrazyMode(false);
                      submitOrderWithToken(session.token, String(crazyService.id));
                      return;
                    }
                    if (internetHint.auto && activated && !crazyMode && meInfo?.crazy_after_queue && queue.length >= meInfo.crazy_after_queue && crazyService && crazyOfferAllowed(meInfo)) {
                      setCrazyHideChecked(false); setCrazyOffer(true);
                      return;
                    }
                    proceedSubmitOrder();
                  }}
                >
                  {internetHint.auto ? "✅ Ок" : "✅ Подтвердить " + Number(internetHint.price) + " лей"}
                </button>
                <button
                  type="button"
                  className="link-confirm-cancel"
                  onClick={() => {
                    setInternetHint(null);
                    setCrazyMode(false);
                    setSongUrl(null);
                    setServiceId("");
                    setSongTitle("");
                    setArtist("");
                  }}
                >
                  {internetHint.auto ? "✕ Отмена" : "✕ Отменить"}
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {crazyOffer && crazyService ? (
          <div className="link-confirm-overlay" role="alertdialog" aria-modal="true">
            <div className="link-confirm-plate">
              <p>Сейчас большая очередь: {queue.length} песен. Но вы можете заказать песню вне очереди.</p>
              <label className="crazy-hide-check"><input type="checkbox" checked={crazyHideChecked} onChange={(e) => setCrazyHideChecked(e.target.checked)} /><span>Не показывать</span><small> (покажем снова через круг)</small></label>
              <div className="link-confirm-buttons">
                <button
                  type="button"
                  className="link-confirm-yes"
                  onClick={() => {
                    setCrazyOffer(false);
                    setCrazyMode(true);
                    setSongTitle("");
                    setArtist("");
                  }}
                >
                  ✅ Заказать
                </button>
                <button
                  type="button"
                  className="link-confirm-cancel"
                  onClick={() => {
                    setCrazyOffer(false);
                    setCrazyMode(false);
                    setSongTitle("");
                    setArtist("");
                  }}
                >
                  ✕ Отмена
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {showFullUi && !limitedView && orderExtra === "fav" ? (
          <FavoritesPanel
            token={session.token}
            services={services}
            onOrdered={refreshOrders}
            orderingDisabled={!canOrder}
            onPickingChange={setFavPicking}
            onQuickPick={(fav, sid) => {
              setSongTitle(fav.song_title || "");
              setArtist(fav.artist || "");
              setSongUrl(null);
              setOrderExtra(null);
              setServiceId(String(sid));
              // Слушать песню (категория по ссылке/100 лей): показываем её плашку с ценой, как при выборе в форме.
              const quickSvc = services.find((x) => String(x.id) === String(sid));
              if (quickSvc && quickSvc.link_default) setInternetHint({ name: quickSvc.name, price: quickSvc.price, fromLink: false });
              // Петь караоке (обычное, 35 лей): плашка сразу, как для 100 лей.
              const isKaraokeSvc = quickSvc && (quickSvc.name === "KARAOKE" || quickSvc.description === "Обычное караоке");
              if (isKaraokeSvc && fav.artist && String(fav.artist).trim()) setInternetHint({ name: quickSvc.description || quickSvc.name, price: quickSvc.price, fromLink: false });
              const panel = document.querySelector(".order-form-panel");
              if (panel) panel.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
            embedded
            onClose={() => setOrderExtra(null)}
          />
        ) : null}
        {activated && !groupOk ? (
          <p className="empty-hint">
            Пока вы не одобренный участник группового стола — см. панель «Групповой стол» выше.
          </p>
        ) : (
          <>
            {replaceTarget && (
              <div className="banner" style={{ margin: "0 0 10px" }}>
                🔁 Замена песни: выберите категорию — заявка уйдёт ведущему на одобрение.{" "}
                <button type="button" className="btn-link" onClick={cancelReplaceTarget}>Отмена</button>
              </div>
            )}
            {/* Раздел 1 "Простой поиск" (запрос 2026-10-28): поля названия и исполнителя.
            В "Интеллектуальном поиске" они скрыты, пока песня не выбрана через ИИ/ссылку/скриншот. */}
            <form
              className={`order-form${categoryPicking ? " order-form--picking" : ""}${categoryStep ? " order-form--category-step" : ""}`}
              style={searchStyle === "smart" && !songTitle.trim() ? { display: "none" } : undefined}
              onSubmit={handleSubmitOrder}
            >
              <input
                type="text"
                value={songTitle}
                onChange={(e) => { setSongTitle(e.target.value); setSubmitError(null); }} onFocus={() => setTypingField(true)} onBlur={() => setTimeout(() => { const a = document.activeElement; if (!(a && a.tagName === "INPUT" && a.closest(".order-form"))) setTypingField(false); }, 400)}
                data-guide="name"
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); document.querySelector('[data-guide="artist"]')?.focus(); } }}
                placeholder={nameTypingHint || "Название песни"}
                className={guideRunning ? (guideStep === "name" ? "step-blink" : undefined) : (titleHint && !songTitle.trim() ? "step-blink" : undefined)}
                maxLength={200}
                required
              />
              <input
                type="text"
                value={artist}
                onChange={(e) => { setArtist(e.target.value); setSubmitError(null); }} onFocus={() => setTypingField(true)} onBlur={() => setTimeout(() => { const a = document.activeElement; if (!(a && a.tagName === "INPUT" && a.closest(".order-form"))) setTypingField(false); }, 400)}
                data-guide="artist"
                placeholder={artistTypingHint || "Исполнитель (обязательно)"}
                maxLength={200}
                required
                className={guideRunning ? (guideStep === "artist" && !artist.trim() ? "step-blink" : undefined) : (songTitle.trim() && !artist.trim() ? "step-blink" : undefined)}
              />
              {!CATEGORIES_HIDDEN && services.length > 0 && (
                // "Без тарифа" убран из списка (запрос пользователя
                // 2026-09-14 — тариф в клубе есть всегда). Значение всегда
                // начинается пустым (запрос пользователя 2026-09-23) —
                // плейсхолдер-опция ниже недоступна для повторного выбора
                // (disabled), поэтому required реально не даёт отправить
                // заказ без осознанного выбора категории каждый раз.
                <ServiceSelect
                  services={services}
                  value={serviceId}
                  gate={() => {
                    if (activated) return false;
                    setShowActivation(true);
                    return true;
                  }}
                  onManualPick={() => setSongUrl(null)}
                  onLinkSubmit={(url, linkCat) => {
                    // EXCLUSIVE вручную: ссылка введена в меню категории — тот же путь, что и заказ по ссылке.
                    if (!songTitle.trim() || !artist.trim()) {
                      setSongWarning(true);
                      setTitleHint(true);
                      setTimeout(() => setTitleHint(false), 6000);
                      return;
                    }
                    setSongUrl(url);
                    setServiceId(String(linkCat.id));
                    setInternetHint({ name: linkCat.name, price: linkCat.price, fromLink: true });
                  }}
                  onChange={async (v) => {
                    setServiceId(v);
                    // Выбор категории и есть заказ (запрос 2026-10): если вход и стол уже есть, заказ уходит сразу.
                    // Ссылочный заказ и первое предупреждение об заказе не трогаем — у них свой путь.
                    // Раньше здесь при любой блокировке заказ молча не уходил. Теперь гость видит, что мешает.
                    if (!v || songUrl || submitting) return;
                    if (!songTitle.trim() || !artist.trim()) {
                      setSongWarning(true);
                      setTitleHint(true);
                      setTimeout(() => setTitleHint(false), 6000);
                      return;
                    }
                    if (await googleGateDue()) { scheduleGoogleGate(); setGoogleGate("short"); return; }
                    if (!activated) {
                      setShowActivation(true);
                      return;
                    }
                    if (!canOrder) {
                      flashCategoryNotice("Заказ пока недоступен: ждите одобрения в групповом столе");
                      return;
                    }
                    if (toneOn && tone == null) {
                      flashCategoryNotice("Выберите тон, затем категорию");
                      return;
                    }
                    if (meInfo?.first_order_banner?.enabled && !isFirstOrderNoticeSeen()) {
                      setShowFirstOrderNotice(true);
                      return;
                    }
                    const picked = services.find((s) => String(s.id) === String(v));
                    if (picked?.link_default) {
                      setInternetHint({ name: picked.name, price: picked.price, fromLink: false });
                      return;
                    }
                    submitOrderWithToken(session.token, v);
                  }}
                  highlight={guideRunning ? guideStep === "category" : Boolean(songTitle.trim() && artist.trim())}
                  onOpenChange={setCategoryPicking}
                  onCancel={() => {
                    setSongTitle("");
                    setArtist("");
                    setServiceId("");
                    setSongUrl(null);
                    setAiSearchStarted(false);
                    setFinderInit("link");
                    setSearchKey((k) => k + 1);
                  }}
                />
              )}
              <div className="tone-picker">
                <label className="tone-picker__check">
                  <input
                    type="checkbox"
                    checked={toneOn}
                    onChange={(e) => {
                      setToneOn(e.target.checked);
                      if (!e.target.checked) setTone(null);
                    }}
                  />
                  🎚 Тон
                  {toneOn && tone != null ? (
                    <span className="tone-badge">{tone > 0 ? `+${tone}` : tone}</span>
                  ) : null}
                  {toneOn && tone == null ? <span className="tone-picker__hint">выберите</span> : null}
                </label>
                {toneOn && (
                  <div className="tone-picker__row">
                    <div className="tone-picker__side">
                      {[-6, -5, -4, -3, -2, -1].map((t) => (
                        <button
                          key={t}
                          type="button"
                          className={`tone-picker__btn${tone === t ? " tone-picker__btn--active" : ""}`}
                          onClick={() => setTone(t)}
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                    <div className="tone-picker__side">
                      {[1, 2, 3, 4, 5, 6].map((t) => (
                        <button
                          key={t}
                          type="button"
                          className={`tone-picker__btn${tone === t ? " tone-picker__btn--active" : ""}`}
                          onClick={() => setTone(t)}
                        >
                          +{t}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </form>
            {submitError && <div className="banner banner--error">{submitError}</div>}
            {/* ТЗ п.45: единственный способ стать Role 4 — эта попытка
            заказать (будучи ещё Role 5) и открывает данный экран, см.
            handleSubmitOrder/handleActivated выше. */}
            {showActivation && (
              <ActivationPanel
                token={session.token}
                onActivated={handleActivated}
                onCancel={() => setShowActivation(false)}
              />
            )}
          </>
        )}
        {showFullUi && !limitedView && (orderExtra === "orders" || orderExtra === "history") ? (
          <div className={`profile-finance pick-scope${reorderPickedId != null ? " orders-block--pick" : ""}`}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}><h2 style={{ margin: 0 }}>{ordersTab === "history" ? "История" : "Мои заказы"}</h2><div style={{ display: "flex", alignItems: "center", gap: 6 }}><button type="button" className={`link-btn${ordersCollapsed ? "" : " orders-close-blink"}`} onClick={() => setOrdersCollapsed((v) => !v)}>{ordersCollapsed ? "Открыть" : "Закрыть"}</button><button type="button" className="link-btn" aria-label={ordersCollapsed ? "Развернуть" : "Свернуть"} onClick={() => setOrdersCollapsed((v) => !v)}>{ordersCollapsed ? "▲" : "▼"}</button></div></div> 
          {!ordersCollapsed && (<>{ordersTab === "current" && meInfo?.table_no != null && (
          <div style={{ display: "flex", gap: 8, margin: "8px 0", alignItems: "flex-start" }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <button type="button" style={{ width: "100%", padding: "10px 12px", borderRadius: 10, fontWeight: 600, cursor: "pointer", border: "none", background: ordersView === "mine" ? "var(--accent)" : "transparent", color: ordersView === "mine" ? "var(--bg)" : "var(--accent)" }} onClick={() => setOrdersView("mine")}>Мои песни</button>
              
            </div>
            <button type="button" style={{ flex: 1, padding: "10px 12px", borderRadius: 10, fontWeight: 600, cursor: "pointer", border: "1px solid var(--accent)", background: ordersView === "table" ? "var(--accent)" : "transparent", color: ordersView === "table" ? "var(--bg)" : "var(--accent)" }} onClick={() => setOrdersView("table")}>Песни стола</button>
          </div>
        )}
                {bulkCancelInfo && <div className="empty-hint">{bulkCancelInfo}</div>}
        {ordersTab === "history" && (
          <ClearStatsControl
            onClear={async (period) => {
              await api.clearMyHistory(session.token, "history", period);
              await refreshOrders();
            }}
          />
        )}
        {ordersTab === "history" && (
          <div className="order-history-periods">
            {ORDER_HISTORY_PERIODS.map((p) => (
              <button
                key={p.label}
                type="button"
                className={`link-btn${orderHistoryDays === p.days ? " order-history-periods__active" : ""}`}
                onClick={() => setOrderHistoryDays(p.days)}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}
        {favoriteMessage && <div className="banner banner--ok">{favoriteMessage}</div>}
        {cancelError && <div className="banner banner--error">{cancelError}</div>}
        {ordersView === "mine" && ordersTab !== "history" && orders.some((o) => o.status === "pending" && o.is_mine) && (
          <div className="banner" style={{ margin: "8px 0" }}>
            ⏳ Ваши песни ещё не приняты KJ. Ожидайте.
          </div>
        )}
        {orders.length === 0 && ordersTab === "history" && (meInfo?.orders_total ?? 0) === 0 ? (
          <FadingHint text="История станет доступна после первого заказа" />
        ) : orders.length === 0 ? (
          <p className="empty-hint">
            {ordersTab === "current"
              ? "Заказов пока нет — закажите первую песню выше."
              : orderHistoryDays === null
                ? "Заказов пока нет."
                : "Заказов за этот период нет."}
          </p>
        ) : (
          <ul className="order-list">
            {ordersTab === "current" && ordersView === "table" ? orders.map((o) => (
              <li key={o.id} className={`order-row status-${o.status}`}>
                <div className="order-row__song">🎵 {shortSongText(o.song_title)}</div>
                {o.artist && <div className="order-row__artist">🎤 {o.artist}</div>}
                {orderStatusLabel(o) && <div className="order-row__status">{orderStatusLabel(o)}</div>}
              </li>
            )) : orders.filter((o) => ordersTab !== "current" || ordersView !== "mine" || o.is_mine).map((o) => (
              <OrderRow
                key={o.id}
                order={o}
                token={session.token}
                services={services}
                isReplacing={replaceTarget?.id === o.id}
                onToggleReplace={handleToggleReplace}
                onReplace={handleReplaceOrder}
                replaceBusy={replaceBusyOrderId === o.id}
                onCancel={handleCancelOrder}
                cancelBusy={cancelBusyOrderId === o.id}
                // ДОБАВЛЕНО (2026-09-29, жалоба пользователя "нет
                // возможности добавить песню в избранное из Мои заказы и из
                // истории"): кнопка "➕ В избранное" в OrderRow уже была
                // готова (как и handleAddFavorite ниже) — не хватало только
                // этих двух свойств, чтобы она показалась в обоих списках
                // (эта секция рендерит и "Мои заказы", и "Историю" —
                // переключение между ними меняет только сам список orders).
                // Показывается у каждой песни без исключений.
                onFavorite={handleAddFavorite}
                favoriteBusy={favoriteBusyOrderId === o.id}
                reorder={ordersTab === "history" && canOrder}
                onReordered={refreshOrders}
                reorderPickedId={reorderPickedId}
                onReorderPick={setReorderPickedId}
              />
            ))}
          </ul>
        )}
          
          <div style={{ display: "flex", marginTop: 10, gap: 8, alignItems: "stretch", flexDirection: "column" }}>{ordersTab !== "history" && ordersView === "mine" && (<div style={{ flex: 1, minWidth: 0 }}><GuestPrecheck token={session?.token} /></div>)}
        
        {ordersTab !== "history" && ordersView === "mine" && orders.some((o) => o.status === "pending" || o.status === "queued") && (
          <button
            type="button"
            className="link-btn bulk-cancel-btn" style={{ alignSelf: "flex-start", height: 32, boxSizing: "border-box", display: "inline-flex", alignItems: "center", padding: "0 12px", borderRadius: 8, border: "1px solid var(--danger)", background: "rgba(229, 72, 77, 0.12)", color: "var(--danger)", fontSize: 12, fontWeight: 600, cursor: "pointer" }}
            disabled={bulkCancelBusy}
            onClick={handleCancelUnplayed}
          >
            {bulkCancelBusy ? "Удаляем…" : "🗑 Удалить неспетые песни"}
          </button>
        )}
        </div>
          </>)}
          </div>
        ) : null}
      </section>

      {/* "Мои заказы / Избранное / История" (запрос 2026-10-28): над "Групповой стол". */}
      {showFullUi && (
      <div className="finder-modes">
        <div className="finder-group finder-group--extra" style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%", boxSizing: "border-box", padding: 6, border: "1px solid var(--border)", borderRadius: 12, background: "var(--panel)" }}>
          {[
            { key: "orders", label: "Мои заказы" },
            { key: "fav", label: "Избранное" },
            { key: "history", label: "История" },
          ].filter((b) => !limitedView && (!!meInfo.has_permanent_profile || (b.key !== "fav" && b.key !== "history")) && !(b.key === "orders" && orderExtra === "orders" && !ordersCollapsed)).map((b) => (
            <button
              key={b.key}
              type="button"
              className={`link-btn finder-modes__fav${orderExtra === b.key && b.key !== "orders" ? " finder-modes__active" : ""}`}
              style={{ width: "100%", height: 40, flex: "0 0 auto", borderRadius: 10, whiteSpace: "normal", fontSize: 16, fontWeight: 700, lineHeight: 1.2, ...(b.key === "orders" ? { background: "var(--panel-alt)" } : b.key === "fav" ? { borderColor: "#ffb020", color: orderExtra === b.key ? "#1a1400" : "#ffb020", borderWidth: 2, background: orderExtra === b.key ? "#ffb020" : "transparent" } : b.key === "history" ? { borderColor: "#60a5fa", color: orderExtra === b.key ? "#06142e" : "#60a5fa", borderWidth: 2, background: orderExtra === b.key ? "#60a5fa" : "transparent" } : {}) }}
              onClick={() => {
                if (b.key === "orders") setOrdersTab("current");
                if (b.key === "history") setOrdersTab("history");
                setOrderExtra((prev) => (prev === b.key ? null : b.key));
              }}
            >
              {b.label}
            </button>
          ))}
        </div>
      </div>

      )}
      {showFullUi && !((orderExtra === "orders" || orderExtra === "history") && !ordersCollapsed) && (
      <section ref={queueSectionRef} className={`panel${songListsOpen ? " panel--lists-focus" : ""}`} style={searchStyle === "smart" ? { display: "none" } : undefined}>
        {turnToast ? (
          <button type="button" className="turn-toast" onClick={() => setTurnToast(null)}>
            {turnToast}
            <span className="turn-toast__close">Нажмите, чтобы закрыть</span>
          </button>
        ) : null}
        <button
          type="button"
          className="collapsible-header active-queue-title active-queue-toggle"
          aria-expanded={queueOpen}
          onClick={() => setQueueOpen((v) => !v)}
        >
          Активная очередь
          <span className="collapsible-caret">{queueOpen ? "▲" : "▼"}</span>
        </button>
        {queueOpen && (
        <>
        <SongListsPanel
          token={session.token}
          tab={songListsTab}
          onTab={setSongListsTab}
          onPick={() => {}}
          onChoose={(song, svc) => { if (svc) setListOrder({ song, svc, label: svc.name === "KARAOKE" || svc.description === "Обычное караоке" ? "Петь караоке" : "Слушать песню", step: "fill" }); }}
          services={services}
        />
        {songListsOpen ? null : !queueVisible ? (
          <p className="empty-hint">Очередь не отображается.</p>
        ) : queue.length === 0 ? (
          <p className="empty-hint">Очередь пуста.</p>
        ) : (
          <>
          {/* ДОБАВЛЕНО (2026-10, запрос пользователя: "гость должен визуально
          видеть в очереди, где его песня; пусть моргает зелёным; Crazy —
          красные"): подсказка с номером ближайшей песни гостя над очередью. */}
          {(() => {
            const mineIndex = queue.findIndex((q) => q.is_mine);
            if (mineIndex < 0) return null;
            return (
              <p className="queue-mine-summary">
                🎤 Ваша песня — {mineIndex + 1}-я в очереди
                {mineIndex > 0 ? `, перед вами ${mineIndex}` : " — вы следующие!"}
              </p>
            );
          })()}
          <ol className="queue-list">
            {queue.map((item, index) => {
              const itemClasses = ["queue-item"];
              const isMyTable =
                !item.is_mine && item.table_no != null && item.table_no === meInfo.table_no;
              if (item.is_vip) itemClasses.push("queue-item--vip");
              if (item.is_crazy) itemClasses.push("queue-item--crazy");
              if (isMyTable) itemClasses.push("queue-item--my-table");
              if (item.is_mine) itemClasses.push("queue-item--mine");
              return (
                <li key={item.key ?? item.vdj_item_id} className={itemClasses.join(" ")}
                  style={item.category_color ? { borderLeft: "4px solid " + item.category_color } : undefined}>
                  {item.is_vip ? "👑 " : ""}
                  {item.is_crazy ? "🔥 " : ""}
                  🎵 {shortSongText(item.song_title)}{item.artist ? ` — ${item.artist}` : ""}
                  {item.is_crazy ? " — CRAZY 🔥" : ""}
                  {item.is_mine ? (
                    <span className="queue-item__mine-badge"> — {index + 1} в очереди · ваша песня</span>
                  ) : null}
                  {isMyTable ? <span className="queue-item__table-badge"> — ваш стол</span> : null}
                </li>
              );
            })}
          </ol>
          </>
        )}
        </>
        )}
      </section>

      )}    </div>
  );
}

function GuestPrecheck({ token }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  const [busy, setBusy] = useState(false);
  async function toggle() {
    if (open) {
      setOpen(false);
      return;
    }
    setOpen(true);
    setData(null);
    setErr(null);
    setBusy(true);
    try {
      setData(await api.getGuestPrecheck(token));
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  const money = (v) => `${Number(v || 0).toFixed(2)} MDL`;
  return (
    <div className="guest-precheck">
      <button type="button" className="btn" disabled={busy} onClick={toggle} style={{ width: "100%", height: 48, boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center", padding: "0 10px" }}>
        {open ? "Скрыть спетые песни стола" : "🧾 Спетые песни стола"}
      </button>
      {open && (
        <div className="precheck">
          <h3>Спетые песни стола</h3>
          <p className="empty-hint">Так будет выглядеть чек, если закрыть стол сейчас. Стол не закрывается.</p>
          {err && <div className="banner banner--error">{err}</div>}
          {!data && !err && <p className="empty-hint">Загрузка…</p>}
          {data && (
            <>
              {data.items.length === 0 ? (
                <p className="empty-hint">Песен пока нет.</p>
              ) : (
                <ul className="precheck__items">
                  {data.items.map((it) => (
                    <li key={it.order_id} className="precheck__item">
                      <span>
                        {it.sung ? "✅" : "⏳"} {shortSongText(it.song_title)}{it.artist ? ` — ${it.artist}` : ""}
                        <span className="empty-hint">
                          {" "}· {it.category}{it.paid ? " · оплачено с VIP" : ""}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="precheck__totals">
                <div>Песен: <b>{data.song_count}</b></div>
                <div>Итого: <b>{money(data.total)}</b></div>
                <div>К оплате на месте: <b>{money(data.payable_total)}</b></div>
              </div>
              <p className="empty-hint">✅ — уже спета, ⏳ — ещё не спета.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
function TableJoinBanner({ token, status, hasTable, tableNo, onGoOrders }) {
  const [view, setView] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState(false);
  const prevStatusRef = useRef(status);
  const isAdmin = status === "admin";
  const tableText = tableNo != null ? tableLabel(tableNo) : "";

  useEffect(() => {
    const prev = prevStatusRef.current;
    prevStatusRef.current = status;
    if (prev === "pending" && (status === "member" || status === "admin")) setNotice("approved");
    else if (prev === "pending" && status === "not_joined") setNotice("rejected");
  }, [status]);

  const loadView = useCallback(async () => {
    if (!token) return;
    try {
      setView(await api.getTableGroup(token));
    } catch {
      // Временный сбой опроса — следующий тик подтянет.
    }
  }, [token]);

  useEffect(() => {
    if (!isAdmin || !hasTable) return undefined;
    loadView();
    const id = setInterval(loadView, POLL_TABLE_GROUP_MS);
    return () => clearInterval(id);
  }, [isAdmin, hasTable, loadView]);

  const requests = isAdmin && view && Array.isArray(view.pending_requests) ? view.pending_requests : [];
  const first = requests[0];

  async function act(kind) {
    if (!first || busy) return;
    setBusy(true);
    try {
      if (kind === "approve") await api.approveJoinRequest(token, first.id);
      else await api.rejectJoinRequest(token, first.id);
      await loadView();
    } catch {
      // ошибка действия — заявка останется, можно нажать ещё раз
    } finally {
      setBusy(false);
    }
  }

  const bigBox = { position: "fixed", top: "50%", left: "50%", transform: "translate(-50%, -50%)", zIndex: 1001, width: "calc(100% - 32px)", maxWidth: 460, boxSizing: "border-box", padding: "22px 18px", borderRadius: 16, textAlign: "center", fontSize: 22, fontWeight: 800, lineHeight: 1.3, boxShadow: "0 12px 40px rgba(0,0,0,0.5)", margin: 0 };
  const bigBtn = { display: "block", width: "100%", padding: "16px", borderRadius: 12, border: "none", fontWeight: 800, fontSize: 20, marginTop: 12, color: "#fff", cursor: "pointer" };
  const overlay = { position: "fixed", top: 0, left: 0, right: 0, bottom: 0, background: "rgba(0,0,0,0.6)", zIndex: 1000 };

  if (notice === "approved") {
    return (
      <section role="alert" style={{ ...bigBox, background: "#bbf7d0", color: "#14532d" }}>
        <p style={{ margin: 0 }}>✅ Вас приняли за стол {tableText}. Вы можете заказывать.</p>
        <button type="button" style={{ ...bigBtn, background: "#14532d" }} onClick={() => { setNotice(null); onGoOrders(); }}>ОК</button>
      </section>
    );
  }
  if (notice === "rejected") {
    return (
      <section role="alert" style={{ ...bigBox, background: "#fecaca", color: "#7f1d1d" }}>
        <p style={{ margin: 0 }}>❌ Заявка на стол {tableText} отклонена.</p>
        <button type="button" style={{ ...bigBtn, background: "#7f1d1d" }} onClick={() => setNotice(null)}>ОК</button>
      </section>
    );
  }
  if (status === "pending") {
    // Без мигания; серый непрозрачный фон скрывает всё остальное на экране.
    return (
      <>
        <div style={{ position: "fixed", top: 0, left: 0, right: 0, bottom: 0, background: "#374151", zIndex: 1000 }} />
        <section role="status" style={{ ...bigBox, background: "#bfdbfe", color: "#1e3a8a" }}>
          <p style={{ margin: 0 }}>⏳ Запрос отправлен админу стола. Админ стола — тот, кто первым сел за стол. Ждите подтверждения.</p>
        </section>
      </>
    );
  }
  if (first) {
    const who = first.display_name || "Гость " + first.guest_id;
    return (
      <>
        <div style={overlay} />
        <section role="alert" style={{ ...bigBox, background: "#facc15", color: "#422006", animation: "kpJoinBlink 1s ease-in-out infinite" }}>
          <style>{"@keyframes kpJoinBlink{0%,100%{opacity:1}50%{opacity:0.5}}"}</style>
          <p style={{ margin: 0 }}>🙋 {who}</p>
          <p style={{ margin: "8px 0 0", fontSize: 18 }}>хочет присоединиться к столу {tableText}</p>
          <button type="button" disabled={busy} style={{ ...bigBtn, background: "#15803d" }} onClick={() => act("approve")}>✅ Принять</button>
          <button type="button" disabled={busy} style={{ ...bigBtn, background: "#991b1b" }} onClick={() => act("reject")}>✖ Отклонить</button>
        </section>
      </>
    );
  }
  return null;
}

function TableClosedBanner({ tableNo, enabled, signal }) {
  const [show, setShow] = useState(false);
  const prevTableRef = useRef(tableNo);
  useEffect(() => {
    const prev = prevTableRef.current;
    prevTableRef.current = tableNo;
    if (enabled && prev != null && tableNo == null) setShow(true);
  }, [tableNo, enabled]);
  useEffect(() => {
    if (enabled && signal > 0 && tableNo != null) setShow(true);
  }, [signal]);
  if (!show) return null;
  const box = { position: "fixed", top: "50%", left: "50%", transform: "translate(-50%, -50%)", zIndex: 1001, width: "calc(100% - 32px)", maxWidth: 460, boxSizing: "border-box", padding: "22px 18px", borderRadius: 16, textAlign: "center", fontSize: 22, fontWeight: 800, lineHeight: 1.3, boxShadow: "0 12px 40px rgba(0,0,0,0.5)", margin: 0, background: "#e5e7eb", color: "#111827" };
  return (
    <>
      <div style={{ position: "fixed", top: 0, left: 0, right: 0, bottom: 0, background: "rgba(0,0,0,0.6)", zIndex: 1000 }} />
      <section role="alert" style={box}>
        <p style={{ margin: 0 }}>🔒 Стол закрыт. Повторите вход.</p>
        <button type="button" style={{ display: "block", width: "100%", padding: "16px", borderRadius: 12, border: "none", fontWeight: 800, fontSize: 20, marginTop: 12, color: "#fff", background: "#111827", cursor: "pointer" }} onClick={() => setShow(false)}>ОК</button>
      </section>
    </>
  );
}

const WHATS_NEW = [
  { date: "2026-12-22", text: "Если стол закрыли, появится окно «Ваш стол закрыт». Нажмите ОК и выберите стол заново." },
  { date: "2026-12-22", text: "После заказа по скриншоту появляется окно «Ваш заказ отправлен». Нажмите ОК." },
  { date: "2026-12-22", text: "«Удалить все не спетые» удаляет все ваши неспетые заказы сразу." },
];

function WhatsNewBox() {
  const cut = Date.now() - 14 * 24 * 60 * 60 * 1000;
  const items = WHATS_NEW.filter((x) => new Date(x.date + "T00:00:00").getTime() >= cut);
  const latest = items.reduce((m, x) => (x.date > m ? x.date : m), "");
  const [seen, setSeen] = useState(() => {
    try {
      return localStorage.getItem("whatsnew_seen") || "";
    } catch (_) {
      return "";
    }
  });
  // Пока не выводим (просьба пользователя): текст сохранён в WHATS_NEW, чтобы включить снова — поставить false.
  const HIDDEN = true;
  if (HIDDEN || !items.length || seen >= latest) return null;
  const close = () => {
    try {
      localStorage.setItem("whatsnew_seen", latest);
    } catch (_) {}
    setSeen(latest);
  };
  return (
    <div style={{ margin: "8px 0", padding: 10, borderRadius: 10, border: "1px solid #ffb020", background: "#242835", fontSize: 14 }}>
      <b>🆕 Что нового</b>
      {items.map((x, i) => (
        <div key={i} style={{ marginTop: 6 }}>• {x.text}</div>
      ))}
      <button
        type="button"
        onClick={close}
        style={{ marginTop: 10, width: "100%", minHeight: 44, borderRadius: 8, border: "2px solid #ffb020", background: "#ffb020", color: "#1a1400", fontSize: 16, fontWeight: 700, cursor: "pointer" }}
      >
        ОК
      </button>
    </div>
  );
}

function OfflineBanner() {
  const [offline, setOffline] = useState(() => typeof navigator !== "undefined" && navigator.onLine === false);
  useEffect(() => {
    const on = () => setOffline(false);
    const off = () => setOffline(true);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  if (!offline) return null;
  return (
    <section role="alert" style={{ background: "#fde68a", color: "#7c2d12", padding: "10px 12px", margin: "8px 12px", borderRadius: 8 }}>
      <p style={{ margin: 0 }}>⚠️ Нет связи с интернетом. Заказы сейчас не отправятся. Пожалуйста, оформите заказ у ведущего на бумажке.</p>
    </section>
  );
}

function guestHasOrdered() {
  try {
    return localStorage.getItem("guest_has_ordered") === "1";
  } catch {
    return false;
  }
}

const GOOGLE_GATE_STEP = 5;
function isVipOfferDismissed() { try { return localStorage.getItem("vip_offer_dismissed") === "1"; } catch { return false; } }
function setVipOfferDismissed() { try { localStorage.setItem("vip_offer_dismissed", "1"); } catch { /* без хранилища */ } }
function isGoogleGateDismissed() { try { return localStorage.getItem("google_gate_dismissed") === "1"; } catch { return false; } }
function setGoogleGateDismissed() { try { localStorage.setItem("google_gate_dismissed", "1"); } catch {} }
function readGoogleGateNext() { try { return Number(localStorage.getItem("google_gate_next_count")) || 0; } catch { return 0; } }
function scheduleGoogleGate() { try { localStorage.setItem("google_gate_next_count", String(readGuestOrderCount() + GOOGLE_GATE_STEP)); } catch {} }
function readGuestOrderCount() { try { return Number(localStorage.getItem("guest_order_count")) || 0; } catch { return 0; } } function bumpGuestOrderCount() { try { localStorage.setItem("guest_order_count", String(readGuestOrderCount() + 1)); } catch { /* счётчик не растёт */ } } function isUnlockNoticeSeen() { try { return localStorage.getItem("guest_unlock_seen") === "1"; } catch { return false; } } function markUnlockNoticeSeen() { try { localStorage.setItem("guest_unlock_seen", "1"); } catch { /* ignore */ } } async function createOrderMarked(...args) {
  const result = await api.createOrder(...args); bumpGuestOrderCount();
  try {
    localStorage.setItem("guest_has_ordered", "1");
  } catch {
    // localStorage недоступен: кнопки останутся скрытыми до перезагрузки
  }
  return result;
}

function LanguageButton() {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ position: "relative", display: "inline-block" }}>
      <button type="button" className="btn-link" onClick={() => setOpen((v) => !v)}>
        🌐 Язык
      </button>
      {open && (
        <div style={{ position: "absolute", right: 0, top: "100%", background: "#fff", border: "1px solid #ccc", borderRadius: 8, padding: 4, zIndex: 50 }}>
          {LANGS.map((l) => (
            <button
              key={l.code}
              type="button"
              className={`lang-switch__btn${LANG === l.code ? " lang-switch__btn--active" : ""}`}
              onClick={() => {
                setOpen(false);
                if (LANG !== l.code) setLang(l.code);
              }}
            >
              <span>{l.label}</span>
              <span className="lang-switch__flag">{LANG_FLAGS[l.code]}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
