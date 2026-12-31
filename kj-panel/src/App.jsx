import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { GOOGLE_CLIENT_ID, api, ApiError, resolveToken, storeToken } from "./api";
import { connectSocket } from "./socket";

// Общий переключатель «Без согласия гостя» для всех мест смены категории в панели KJ.
// Если включён — категория меняется сразу, без запроса гостю.
let skipConsentValue = false;
const skipConsentListeners = new Set();
function getSkipConsent() {
  return skipConsentValue;
}
function subscribeSkipConsent(cb) {
  skipConsentListeners.add(cb);
  return () => skipConsentListeners.delete(cb);
}
function setSkipConsent(v) {
  skipConsentValue = v;
  skipConsentListeners.forEach((cb) => cb());
}
function SkipConsentCheckbox() {
  const value = useSyncExternalStore(subscribeSkipConsent, getSkipConsent);
  return (
    <label style={{ display: "block", margin: "4px 0 8px" }}>
      <input type="checkbox" checked={value} onChange={(e) => setSkipConsent(e.target.checked)} />{" "}
      Без согласия гостя (категория меняется сразу)
    </label>
  );
}
import "./App.css";

// ДОБАВЛЕНО (2026-10-18, запрос пользователя): скриншот гостя открывается на весь экран (нажать — открыть, нажать ещё раз — закрыть).
function ZoomableImage({ src, alt, className }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <img src={src} alt={alt} className={className} onClick={() => setOpen(true)} style={{ cursor: "zoom-in" }} />
      {open && (
        <div className="image-zoom-overlay" onClick={() => setOpen(false)}>
          <img src={src} alt={alt} className="image-zoom-overlay__img" />
        </div>
      )}
    </>
  );
}

// ДОБАВЛЕНО (2026-10-13): доп. столы между обычными. Внутренний номер 7001
// показывается как "7/1"; в полях номера стола можно вводить и "7/1".
function tableLabel(n) {
  if (n == null || n === "") return "—";
  const v = Number(n);
  return Number.isInteger(v) && v >= 1000 ? `${Math.floor(v / 1000)}/${v % 1000}` : String(n);
}

// Цвет времени в чеках (2026-10-14): у каждого чека свой цвет, стабильный
// (по id чека), чтобы соседние по времени чеки не сливались.
const RECEIPT_TIME_COLORS = ["#f97316", "#22c55e", "#38bdf8", "#e879f9", "#facc15", "#2dd4bf", "#fb7185", "#a3e635"];
function receiptTimeColor(id) {
  return RECEIPT_TIME_COLORS[Math.abs(Number(id) || 0) % RECEIPT_TIME_COLORS.length];
}


// Пояснение к строке "К оплате" в чеке (2026-10-14): если к оплате 0 (или меньше
// итога), значит часть или все песни уже списаны автоматически с VIP-счёта гостя.
function payableNote(total, payable) {
  if (!total || total <= 0 || payable == null) return "";
  if (payable <= 0) return " (всё оплачено с VIP-счёта)";
  if (payable < total) return " (часть оплачена с VIP-счёта)";
  return "";
}

// Системное уведомление браузера о новом сообщении (2026-10-13). Показываем
// только когда вкладка скрыта или окно панели не в фокусе: пока KJ смотрит в панель,
// хватает всплывающей плашки внутри неё. Нужно разрешение KJ (кнопка в шапке).
function notifyBrowser(title, body, tag) {
  try {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    if (!document.hidden && document.hasFocus()) return;
    const n = new Notification(title, { body: body || "", tag });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch (_) {
    // Браузер может не поддерживать уведомления в этом режиме — панель работает и без них.
  }
}

function parseTableInput(raw) {
  const text = String(raw ?? "").trim();
  const m = text.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (m) return Number(m[1]) * 1000 + Number(m[2]);
  return Number(text);
}

// Фоновый опрос живой очереди VirtualDJ — та же идея, что и POLL_QUEUE_MS в
// Guest App (guest-app/src/App.jsx): WebSocket ("queue_updated") ловит
// изменения, сделанные ЧЕРЕЗ наш Backend (confirm_order), но ничего не знает
// о песне, которую KJ добавил или переставил прямо в самом VirtualDJ, минуя
// Guest App — такие изменения увидит только опрос. Согласовано с
// пользователем (план "Шаг 4: добавляем постоянный polling live queue в
// KJ Pro") — без перезагрузки страницы и без действий KJ.
// Основные обновления очереди приходят мгновенно через WebSocket-событие
// queue_updated — этот опрос лишь подстраховка на случай пропущенного
// события. При настоящем VirtualDJ (мост через компьютер KJ) слишком частый
// опрос вместе с гостевым приложением перегружает мост и подвешивает всю
// систему (живой инцидент 2026-09-14 после включения VDJ_ADAPTER=bridge) —
// 10с достаточно для подстраховки.
const POLL_QUEUE_MS = 10000;

// До 2026-09-18 здесь была карточка заявки (OrderCard) со списком
// подтверждения через drag-and-drop в "Живую очередь VirtualDJ" — доп. ТЗ
// "KJ Pro" (запрос пользователя "только на карточке") убрало этот список с
// экрана "Заказы" целиком в пользу мест на карточках столов (см.
// OrdersBoard ниже) с кнопками "Принять"/"Отклонить" прямо на месте —
// решение по каждому месту принимается на карточке его стола.

// KJ Pro: смена стола/категории и удаление песни, уже стоящей в очереди
// (запрос пользователя, после того как выяснилось, что перестановку порядка
// в самой очереди VirtualDJ пока не сделать надёжно — см. обсуждение про
// vdj_bridge/driver.py — договорились начать с этих трёх пунктов, порядок
// песен отложен). Категории подтягиваются тем же способом, что и в
// CategoriesPanel (см. её reload()) — свой собственный небольшой список
// внутри компонента, отдельный от него.
// Ключ песни для "Новинок": исполнитель + название без учёта регистра и
// лишних пробелов (так же считает сервер).
function newSongKey(title, artist) {
  const norm = (v) => String(v || "").toLowerCase().split(/\s+/).filter(Boolean).join(" ");
  return `${norm(artist)}|${norm(title)}`;
}

// ДОБАВЛЕНО (2026-11-26): время заказа в часовом поясе Кишинёва.
function fmtOrderTime(iso) {
  if (!iso) return "";
  return new Date(iso).toLocaleString("ru-RU", { timeZone: "Europe/Chisinau", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function QueueTable({ queue, token, clubId }) {
  const [categories, setCategories] = useState([]);
  // Кнопка "Копировать" у песни: копирует "Исполнитель — Название".
  const [copiedIdx, setCopiedIdx] = useState(null);
  async function copySong(item, idx) {
    // Без тире: "Исполнитель Название" (отдельно стоящие - и — убираются).
    const text = `${item.song_title || ""} ${item.artist || ""}`
      .replace(/(^|\s)[—–-]+(?=\s|$)/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch { /* ignore */ }
      document.body.removeChild(ta);
    }
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx((cur) => (cur === idx ? null : cur)), 1500);
  }
  const [tableDrafts, setTableDrafts] = useState({});
  const [busyKey, setBusyKey] = useState(null);
  const [rowErrors, setRowErrors] = useState({});
  // Черновики "Стол"/"Категория" для позиций БЕЗ заказа (order_id == null —
  // KJ добавил песню прямо в VirtualDJ, минуя Guest App, см. докстринг
  // tableCellLabel выше). Ключ — vdj_item_id, а не order_id, потому что у
  // таких позиций order_id ещё нет вообще (запрос пользователя 2026-09-14,
  // после первого живого теста: 3 песни, добавленные прямо в VirtualDJ,
  // попали в живую очередь KJ Pro, но назначить им стол было нельзя).
  const [claimDrafts, setClaimDrafts] = useState({});
  // ДОБАВЛЕНО (2026-10, запрос пользователя): в живой очереди теперь стоят и
  // принятые заказы, которых ещё нет в VirtualDJ (item.in_vdj === false).
  // renameDraft — правка названия такого заказа на точное из VirtualDJ;
  // linkingOrderId — режим "🔗 Это одна песня": KJ выбрал заказ и теперь
  // указывает, с какой "ничьей" строкой VirtualDJ его склеить.
  const [renameDraft, setRenameDraft] = useState(null); // { orderId, title, artist }
  const [linkingOrderId, setLinkingOrderId] = useState(null);
  // ДОБАВЛЕНО (2026-10, запрос пользователя): галочка "Новинка" у песни —
  // такие песни гость видит в списке "Новинки" над живой очередью.
  const [newSongKeys, setNewSongKeys] = useState(() => new Set());
  const [pickListKey, setPickListKey] = useState(null);
  const [newSongHelpOpen, setNewSongHelpOpen] = useState(false);
  // Знак вопроса "Новинка" — на одной линии с заголовком "Живая очередь
  // VirtualDJ" и ровно над словом "Новинка" (запрос пользователя 2026-10).
  const dropzoneRef = useRef(null);
  const [newHelpPos, setNewHelpPos] = useState(null);
  useEffect(() => {
    function place() {
      const dz = dropzoneRef.current;
      const word = dz && dz.querySelector(".queue-row__new-word--first");
      const heading = dz && dz.closest("section") && dz.closest("section").querySelector("h2");
      // Если у всех песен галочки нет (все уже в "Новинках") — знак вопроса
      // всё равно стоит, у правого края первой песни.
      const firstRow = dz && dz.querySelector(".queue-row");
      if (!dz || !heading || (!word && !firstRow)) {
        setNewHelpPos(null);
        return;
      }
      const d = dz.getBoundingClientRect();
      const h = heading.getBoundingClientRect();
      const sr = dz.firstElementChild ? dz.firstElementChild.getBoundingClientRect() : d;
      let left;
      let width;
      const w = word ? word.getBoundingClientRect() : null;
      if (w && w.width > 0) {
        left = w.left - sr.left;
        width = w.width;
      } else {
        if (!firstRow) {
          setNewHelpPos(null);
          return;
        }
        left = firstRow.getBoundingClientRect().right - sr.left - 40;
        width = 36;
      }
      setNewHelpPos({ left, width });
    }
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [queue, newSongKeys]);
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      api.listNewSongs(token)
        .then((list) => {
          if (!cancelled) setNewSongKeys(new Set((list || []).map((s) => newSongKey(s.song_title, s.artist))));
        })
        .catch(() => {});
    load();
    const id = setInterval(load, 30000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [token]);
  async function toggleNewSong(item, checked, kind = "new") {
    try {
      const list = await api.setNewSong(token, item.song_title, item.artist, checked, kind);
      setNewSongKeys(new Set((list || []).map((s) => newSongKey(s.song_title, s.artist))));
    } catch {
      // не критично — галочка просто не поменяется
    }
  }

  useEffect(() => {
    let cancelled = false;
    api
      .listCategories(token, clubId)
      .then((data) => {
        if (!cancelled) setCategories(data);
      })
      .catch(() => {
        // Список категорий здесь не критичен — если не загрузился, просто
        // не покажем выпадающий список смены категории в этот раз.
      });
    return () => {
      cancelled = true;
    };
  }, [token, clubId]);

  function draftTableFor(item) {
    return item.order_id in tableDrafts ? tableDrafts[item.order_id] : (item.table_no != null ? tableLabel(item.table_no) : "");
  }

  function setRowError(orderId, message) {
    setRowErrors((prev) => ({ ...prev, [orderId]: message }));
  }

  async function handleSaveTable(item) {
    const raw = draftTableFor(item).trim();
    const tableNo = raw === "" ? null : parseTableInput(raw);
    if (raw !== "" && (!Number.isInteger(tableNo) || tableNo <= 0)) {
      setRowError(item.order_id, "Стол — номер (7 или 7/1) или пусто");
      return;
    }
    setBusyKey(`table-${item.order_id}`);
    setRowError(item.order_id, null);
    try {
      await api.updateOrderTable(token, item.order_id, tableNo);
      setTableDrafts((prev) => {
        const next = { ...prev };
        delete next[item.order_id];
        return next;
      });
    } catch (err) {
      setRowError(item.order_id, err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleChangeCategory(item, rawValue) {
    const serviceId = rawValue === "" ? null : Number(rawValue);
    setBusyKey(`category-${item.order_id}`);
    setRowError(item.order_id, null);
    try {
      await api.updateOrderCategory(token, item.order_id, serviceId, getSkipConsent());
    } catch (err) {
      setRowError(item.order_id, err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  // ДОБАВЛЕНО (2026-10-18): KJ отменяет смену категории, которую гость ещё не подтвердил.
  async function handleCancelCategoryChange(orderId) {
    setBusyKey(`cancel-cat-${orderId}`);
    setRowError(orderId, null);
    try {
      await api.cancelOrderCategoryChange(token, orderId);
    } catch (err) {
      setRowError(orderId, err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }


  function claimDraftFor(item) {
    // По умолчанию сразу подставляем первую категорию (запрос пользователя
    // 2026-09-14 — "Без категории" убрана из списка совсем, см. select
    // ниже), чтобы то, что видно в форме, совпадало с тем, что реально
    // отправится при нажатии "Присвоить".
    const fallbackServiceId = categories[0] ? String(categories[0].id) : "";
    return claimDrafts[item.vdj_item_id] || { table: "", serviceId: fallbackServiceId };
  }

  function setClaimDraft(item, patch) {
    setClaimDrafts((prev) => ({
      ...prev,
      [item.vdj_item_id]: { ...claimDraftFor(item), ...patch },
    }));
  }

  async function handleClaim(item) {
    const draft = claimDraftFor(item);
    const rawTable = draft.table.trim();
    const tableNo = rawTable === "" ? null : parseTableInput(rawTable);
    const errorKey = `claim-${item.vdj_item_id}`;
    if (rawTable !== "" && (!Number.isInteger(tableNo) || tableNo <= 0)) {
      setRowError(errorKey, "Стол — номер (7 или 7/1) или пусто");
      return;
    }
    const serviceId = draft.serviceId === "" ? null : Number(draft.serviceId);
    setBusyKey(errorKey);
    setRowError(errorKey, null);
    try {
      await api.claimQueueItem(token, {
        vdjItemId: item.vdj_item_id,
        songTitle: item.song_title,
        artist: item.artist,
        tableNo,
        serviceId,
      });
      setClaimDrafts((prev) => {
        const next = { ...prev };
        delete next[item.vdj_item_id];
        return next;
      });
    } catch (err) {
      setRowError(errorKey, err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSaveRename(item) {
    const title = (renameDraft?.title || "").trim();
    if (!title) {
      setRowError(item.order_id, "Название не может быть пустым");
      return;
    }
    setBusyKey(`rename-${item.order_id}`);
    setRowError(item.order_id, null);
    try {
      await api.renameOrder(token, item.order_id, title, (renameDraft?.artist || "").trim());
      setRenameDraft(null);
    } catch (err) {
      setRowError(item.order_id, err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleLinkHere(item) {
    const orderId = linkingOrderId;
    if (orderId == null) return;
    const errorKey = `claim-${item.vdj_item_id}`;
    setBusyKey(`link-${item.vdj_item_id}`);
    setRowError(errorKey, null);
    try {
      await api.linkOrderToVdj(token, orderId, item.vdj_item_id);
      setLinkingOrderId(null);
    } catch (err) {
      setRowError(errorKey, err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  const [skipOverride, setSkipOverride] = useState({});
  async function handleToggleSkipRound(item, checked) {
    setSkipOverride((prev) => ({ ...prev, [item.order_id]: checked }));
    setRowError(item.order_id, null);
    try {
      await api.setOrderSkipRound(token, item.order_id, checked);
    } catch (err) {
      setSkipOverride((prev) => ({ ...prev, [item.order_id]: !checked }));
      setRowError(item.order_id, err instanceof ApiError ? err.message : String(err));
    }
  }

  async function handleRemove(item) {
    const key = item.vdj_item_id ?? `no-id-${item.order_id}`;
    setBusyKey(`remove-${key}`);
    if (item.order_id != null) setRowError(item.order_id, null);
    try {
      await api.removeFromVdjQueue(token, item.vdj_item_id);
    } catch (err) {
      if (item.order_id != null) setRowError(item.order_id, err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="queue-dropzone" ref={dropzoneRef}>
      <div style={{ height: 26, marginBottom: 6 }} />
      {newHelpPos && (
        <button
          type="button"
          className="queue-new-help__btn"
          title="Что такое «Новинка»?"
          onClick={() => setNewSongHelpOpen(true)}
          style={{ position: "absolute", top: 2, left: newHelpPos.left + newHelpPos.width / 2, transform: "translateX(-50%)", height: 22, minWidth: 30, padding: "0 8px", border: "1px solid #f5a623", borderRadius: 6, background: "transparent", color: "#f5a623", fontSize: 14, lineHeight: "20px", zIndex: 5 }}
        >
          ❓
        </button>
      )}
      {newSongHelpOpen && (
        <div className="service-card-overlay" onClick={() => setNewSongHelpOpen(false)}>
          <div className="service-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3 className="service-card__title">Новинка</h3>
            <p className="service-card__desc">Отметьте новинку и она будет рекомендована гостям в очереди гостей.</p>
            <div className="service-card__buttons">
              <button type="button" className="service-card__close" onClick={() => setNewSongHelpOpen(false)}>
                Закрыть
              </button>
            </div>
          </div>
        </div>
      )}
      {queue.length === 0 ? (
        <p className="empty-hint">Очередь пока пуста.</p>
      ) : (
        // Вертикальный список вместо таблицы — тот же стиль строк, что и на
        // экране "Категории" (.categories-list/.category-row), по просьбе
        // пользователя. Порядок песен внутри самой очереди VirtualDJ пока не
        // меняется отсюда — это отдельная задача (KJ-09, отложена).
        <ul className="queue-list-vertical">
          {queue.map((item, idx) => (
            <li
              key={item.vdj_item_id ?? (item.order_id != null ? `order-${item.order_id}` : `no-id-${idx}`)}
              className={`queue-row${item.orphaned ? " queue-row--orphaned" : ""}`}
            >
              <span className="queue-row__position">{idx + 1}</span>
              <span className="queue-row__artist">{item.artist || "—"}</span>
              <span className="queue-row__song">{shortSongText(item.song_title)}</span>
              {item.song_title && (
                <button
                  type="button"
                  className="queue-row__copy"
                  title="Скопировать исполнителя и название"
                  onClick={() => copySong(item, idx)}
                >
                  {copiedIdx === idx ? "✓ Скопировано" : "📋 Копировать"}
                </button>
              )}
              {/* Уже в "Новинках" — галочку и слово "Новинка" не видно, но место
              под них остаётся, чтобы знак вопроса стоял всегда на одном месте. */}
              {item.song_title && (
                <label
                  className={`queue-row__new${
                    newSongKeys.has(newSongKey(item.song_title, item.artist)) ? " queue-row__new--hidden" : ""
                  }`}
                  title="Показывать гостям в «Новинках»"
                >
                  <input
                    type="checkbox"
                    checked={false}
                    disabled={newSongKeys.has(newSongKey(item.song_title, item.artist))}
                    onChange={(e) => { if (e.target.checked) setPickListKey(newSongKey(item.song_title, item.artist)); }}
                  />
                  <span
                    className={`queue-row__new-word${
                      idx === queue.findIndex((q) => q.song_title) ? " queue-row__new-word--first" : ""
                    }`}
                    style={{ position: "relative", display: "inline-block" }}
                  >
                    Новинка
                  </span>
                </label>
              )}
              {pickListKey === newSongKey(item.song_title, item.artist) && (
                <span className="queue-row__pick" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                  <button type="button" className="btn-link" onClick={() => { setPickListKey(null); toggleNewSong(item, true, "new"); }}>В Новинки</button>
                  <button type="button" className="btn-link" onClick={() => { setPickListKey(null); toggleNewSong(item, true, "duet"); }}>В Дуэты</button>
                  <button type="button" className="btn-link" onClick={() => setPickListKey(null)}>Отмена</button>
                </span>
              )}
              {item.orphaned && (
                <span className="queue-row__orphaned-badge" title="Эта песня больше не найдена в самом VirtualDJ — например, из-за перезапуска сервера. Можно только удалить.">
                  ⚠ нет в VDJ
                </span>
              )}
              {item.order_id != null && (
                <label className="queue-row__skip" title="Песня уйдёт на следующий круг и останется на своём месте в очереди">
                  <input
                    type="checkbox"
                    checked={skipOverride[item.order_id] ?? !!item.skip_round}
                    onChange={(e) => handleToggleSkipRound(item, e.target.checked)}
                  />
                  <span>Следующий круг</span>
                </label>
              )}
              {item.tone ? (
                <span className="tone-badge">🎚 Тон {item.tone > 0 ? `+${item.tone}` : item.tone}</span>
              ) : null}
              {item.guest_song_text && (
                <span className="queue-row__guest-text">гость написал: {item.guest_song_text}</span>
              )}
              {item.order_id != null && item.in_vdj === true && (
                <span className="queue-row__invdj-badge">✓ в VirtualDJ</span>
              )}
              {item.order_id != null && item.in_vdj === false && (
                <>
                  <span className="queue-row__orphaned-badge">нет в VirtualDJ</span>
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() =>
                      setRenameDraft(
                        renameDraft?.orderId === item.order_id
                          ? null
                          : { orderId: item.order_id, title: item.song_title || "", artist: item.artist || "" },
                      )
                    }
                  >
                    ✏️ Название
                  </button>
                  <button
                    type="button"
                    className="btn-link"
                    onClick={() => setLinkingOrderId(linkingOrderId === item.order_id ? null : item.order_id)}
                  >
                    {linkingOrderId === item.order_id ? "✕ Отмена" : "🔗 Это одна песня"}
                  </button>
                </>
              )}
              {item.order_id == null && item.vdj_item_id && linkingOrderId != null && (
                <button
                  type="button"
                  className="btn btn--accent"
                  disabled={busyKey === `link-${item.vdj_item_id}`}
                  onClick={() => handleLinkHere(item)}
                >
                  🔗 Склеить с этой
                </button>
              )}
              {linkingOrderId === item.order_id && item.order_id != null && (
                <p className="empty-hint queue-row__error">
                  Теперь нажмите «🔗 Склеить с этой» у нужной песни из VirtualDJ выше.
                </p>
              )}
              {renameDraft?.orderId === item.order_id && item.order_id != null && (
                <span className="queue-row__rename">
                  <input
                    type="text"
                    className="vip-amount-input queue-row__rename-input"
                    placeholder="Точное название, как в VirtualDJ"
                    value={renameDraft.title}
                    onChange={(event) => setRenameDraft({ ...renameDraft, title: event.target.value })}
                  />
                  <input
                    type="text"
                    className="vip-amount-input queue-row__rename-input"
                    placeholder="Исполнитель"
                    value={renameDraft.artist}
                    onChange={(event) => setRenameDraft({ ...renameDraft, artist: event.target.value })}
                  />
                  <button
                    type="button"
                    className="btn btn--accent"
                    disabled={busyKey === `rename-${item.order_id}`}
                    onClick={() => handleSaveRename(item)}
                  >
                    Сохранить
                  </button>
                </span>
              )}
              {item.order_id != null ? (
                // Та же раскладка, что у строки из VirtualDJ без заказа ниже:
                // стол → категория → кнопка действия (2026-10-13).
                <span className="queue-row__edit">
                  <input
                    type="text"
                    inputMode="decimal"
                    className="queue-row__table-input"
                    placeholder="Стол"
                    value={draftTableFor(item)}
                    onChange={(event) =>
                      setTableDrafts((prev) => ({ ...prev, [item.order_id]: event.target.value }))
                    }
                  />
                  {categories.length > 0 && (
                    // "Без категории" убран из списка (запрос пользователя
                    // 2026-09-14 — категория есть всегда). Если у заказа
                    // категория исторически не назначена (service_id ==
                    // null, заказы до этого изменения), показываем первую
                    // из списка — но это только отображение, само по себе
                    // оно ничего не сохраняет, пока KJ не тронет select.
                    <select
                      className="queue-row__category-select"
                      value={item.service_id ?? categories[0]?.id ?? ""}
                      style={{ color: item.category_color || undefined }}
                      disabled={busyKey === `category-${item.order_id}`}
                      onChange={(event) => handleChangeCategory(item, event.target.value)}
                    >
                      {categories.map((category) => (
                        <option key={category.id} value={category.id}>
                          {category.name}
                        </option>
                      ))}
                    </select>
                  )}
                  {item.pending_category_at && (
                    <span className="empty-hint">
                      ⏳ ждём ответа гостя{" "}
                      <button
                        type="button"
                        className="btn-link"
                        disabled={busyKey === `cancel-cat-${item.order_id}`}
                        onClick={() => handleCancelCategoryChange(item.order_id)}
                      >
                        Отменить смену
                      </button>
                    </span>
                  )}
                  <button
                    type="button"
                    className="btn-link"
                    disabled={busyKey === `table-${item.order_id}`}
                    onClick={() => handleSaveTable(item)}
                  >
                    ✓
                  </button>
                </span>
              ) : (
                // Позиция реально есть в живой очереди VirtualDJ, но заказа
                // на неё нет (KJ добавил песню прямо в VirtualDJ) — раньше
                // тут был просто текст "без заказа" без возможности что-то
                // назначить (запрос пользователя 2026-09-14 — сделать это
                // возможным, см. claim_vdj_queue_item в vdj_service.py).
                <span className="queue-row__edit">
                  <input
                    type="text"
                    inputMode="decimal"
                    className="queue-row__table-input"
                    placeholder="Стол"
                    value={claimDraftFor(item).table}
                    onChange={(event) => setClaimDraft(item, { table: event.target.value })}
                  />
                  {categories.length > 0 && (
                    // "Без категории" убран из списка (запрос пользователя
                    // 2026-09-14 — категория есть всегда), см. claimDraftFor
                    // выше про то, чем заполняется значение по умолчанию.
                    <select
                      className="queue-row__category-select"
                      value={claimDraftFor(item).serviceId}
                      onChange={(event) => setClaimDraft(item, { serviceId: event.target.value })}
                    >
                      {categories.map((category) => (
                        <option key={category.id} value={category.id}>
                          {category.name}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="button"
                    className="btn-link"
                    disabled={busyKey === `claim-${item.vdj_item_id}`}
                    onClick={() => handleClaim(item)}
                  >
                    ✓ Присвоить
                  </button>
                </span>
              )}
              {/* ИЗМЕНЕНО (жалоба пользователя 2026-09-21: "кнопка удалить не
              работает"): для настоящего VirtualDJ (адаптер bridge) удаление
              элемента из ЖИВОЙ очереди по ID не поддерживается самой
              VirtualDJ — см. докстринг remove_from_vdj_queue() в
              vdj_service.py ("это согласовано с пользователем отдельно, не
              баг"). Раньше кнопка показывалась всегда и всегда падала с
              ошибкой на реальных песнях — путало KJ. Теперь показываем её
              только для "осиротевших" записей (item.orphaned — есть в нашей
              базе, но уже пропали из самой VirtualDJ, например после
              перезапуска сервера), где удаление — это просто чистка нашей
              записи и реально работает. Убрать реальную песню из очереди
              VirtualDJ по-прежнему можно только вручную, прямо в VirtualDJ. */}
              {item.orphaned && (
                <button
                  type="button"
                  className="btn-link queue-row__remove"
                  disabled={busyKey === `remove-${item.vdj_item_id ?? `no-id-${item.order_id}`}`}
                  onClick={() => handleRemove(item)}
                >
                  🗑 Удалить
                </button>
              )}
              {item.order_id != null && rowErrors[item.order_id] && (
                <p className="error-text queue-row__error">{rowErrors[item.order_id]}</p>
              )}
              {item.order_id == null && rowErrors[`claim-${item.vdj_item_id}`] && (
                <p className="error-text queue-row__error">{rowErrors[`claim-${item.vdj_item_id}`]}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// KJ Pro, экран "Добавить песню" — KJ сам находит песню и указывает стол,
// минуя гостя и экран "Заказы" целиком (полное обоснование решений — см.
// add_manual_song() в backend/services/vdj_service.py). Сейчас это просто
// поля названия/исполнителя, введённые вручную, той же цепочкой, что уже
// сегодня добавляет песню по гостевому заказу (поиск в файлах VirtualDJ ->
// добавление). Список из нескольких найденных вариантов на выбор — то, о
// чём просил пользователь — здесь сознательно НЕ сделан: сначала нужно
// вживую проверить, умеет ли VirtualDJ вообще отдавать больше одного
// найденного файла за раз (открытый вопрос, ещё не проверен).
function AddManualSongForm({ onSubmit, busy, error }) {
  const [songTitle, setSongTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [tableNo, setTableNo] = useState("");

  async function handleSubmit(event) {
    event.preventDefault();
    const parsedTable = parseTableInput(tableNo);
    if (!songTitle.trim() || !Number.isInteger(parsedTable) || parsedTable <= 0) return;

    const ok = await onSubmit({ songTitle: songTitle.trim(), artist: artist.trim(), tableNo: parsedTable });
    if (ok) {
      setSongTitle("");
      setArtist("");
      setTableNo("");
    }
  }

  return (
    <form className="manual-add-form" onSubmit={handleSubmit}>
      <input
        type="text"
        placeholder="Название песни"
        value={songTitle}
        onChange={(e) => setSongTitle(e.target.value)}
        disabled={busy}
      />
      <input
        type="text"
        placeholder="Исполнитель (необязательно)"
        value={artist}
        onChange={(e) => setArtist(e.target.value)}
        disabled={busy}
      />
      <input
        type="text"
        inputMode="decimal"
        placeholder="Стол"
        value={tableNo}
        onChange={(e) => setTableNo(e.target.value)}
        disabled={busy}
        className="manual-add-form__table"
      />
      <button
        type="submit"
        className="btn btn--accent"
        disabled={busy || !songTitle.trim() || !tableNo}
      >
        {busy ? "Добавляем…" : "➕ Добавить в очередь"}
      </button>
      {error && <div className="banner banner--error">{error}</div>}
    </form>
  );
}

// ДОБАВЛЕНО (2026-09-20, решение пользователя по итогам жалобы "нет
// возможности удалить / заменить / сменить категорию": "Гость Удалить или
// заменить может только с согласия роли 2 — об этом роли 2 должно прийти
// уведомление о замене или удалении" -> "Нужно одобрение KJ (запрос →
// Одобрить/Отклонить)"). Гость больше не отменяет/меняет заказ сам —
// кнопки "❌ Отменить заказ"/"🔁 Заменить песню" в Guest App теперь только
// создают заявку (backend/models.py::OrderChangeRequest), и эта панель —
// единственное место, где KJ может её одобрить или отклонить.
//
// Показана прямо на главном экране "Заказы по столам" (а не спрятана за
// отдельной вкладкой, как VipPanel ниже) и рендерится, только когда
// заявки реально есть — так же, как banner ошибки: KJ не должен идти
// искать, что там появилось, он должен увидеть это сразу, ровно так же,
// как раньше сразу видел новый заказ на карточке стола. Структура и
// стилевые классы (vip-list/vip-row/vip-row__actions) намеренно
// переиспользованы у VipPanel — та же самая форма "запрос -> Одобрить/
// Отклонить", нет смысла заводить для неё отдельный набор CSS-классов.
// ДОБАВЛЕНО (2026-11, запрос пользователя): заявка гостя на отмену или замену — плашка поверх всего экрана.
// ДОБАВЛЕНО (2026-11, запрос пользователя): напоминание указать, с какого стола
// начинается очередь. Пока стол не выбран, плашка видна при каждом открытии панели.
function QueueStartReminder({ token, clubId, onOpenTables }) {
  const [needed, setNeeded] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api.getTableSettings(token, clubId)
      .then((data) => {
        if (!cancelled) setNeeded(!data.queue_start_table);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [token, clubId]);

  if (!needed || dismissed) return null;

  return (
    <div role="alert" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div style={{ background: "#1d1f25", color: "#fff", border: "2px solid #ffb020", borderRadius: 12, padding: 20, maxWidth: 420, width: "100%" }}>
        <h2 style={{ marginTop: 0 }}>Укажите начало очереди</h2>
        <p>Выберите, с какого стола начинается очередь. Пока стол не выбран, очередь может строиться неправильно.</p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="btn" onClick={() => onOpenTables()}>Выбрать стол</button>
          <button type="button" className="btn-link" onClick={() => setDismissed(true)}>Позже</button>
        </div>
      </div>
    </div>
  );
}

// Блокирующее окно о новом сообщении от гостя: висит, пока KJ не нажмёт «Открыть».
function GuestMessageAlert({ socket, onOpen }) {
  const [alertMsg, setAlertMsg] = useState(null);
  useEffect(() => {
    if (!socket) return undefined;
    const onChat = (message) => {
      if (message && message.from_guest) setAlertMsg(message);
    };
    socket.on("chat_message", onChat);
    return () => socket.off("chat_message", onChat);
  }, [socket]);
  if (!alertMsg) return null;
  const who = alertMsg.table_no ? `стол ${tableLabel(alertMsg.table_no)}` : "гость";
  if (alertMsg.image_data_url) {
    return (
      <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.92)", zIndex: 9999, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: 12 }}>
        <img src={alertMsg.image_data_url} alt="Скриншот от гостя" style={{ maxWidth: "100%", maxHeight: "78vh", objectFit: "contain", borderRadius: 8 }} />
        <div style={{ color: "#fff", margin: "12px 0", fontSize: 16, textAlign: "center" }}>Скриншот от гостя ({who})</div>
        <div style={{ display: "flex", gap: 12 }}>
          <button type="button" onClick={() => { setAlertMsg(null); onOpen(); }}>Открыть чат</button>
          <button type="button" onClick={() => setAlertMsg(null)}>Закрыть</button>
        </div>
      </div>
    );
  }
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div style={{ background: "#1d1f25", color: "#fff", border: "2px solid #ffb020", borderRadius: 12, padding: 20, maxWidth: 420, width: "100%" }}>
        <div style={{ fontWeight: 700, fontSize: 18, marginBottom: 10 }}>💬 Новое сообщение от гостя</div>
        <div style={{ fontSize: 16, marginBottom: 16 }}>Гость ({who}): {alertMsg.message_text || (alertMsg.image_data_url ? "фото" : "")}</div>
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <button type="button" onClick={() => { setAlertMsg(null); onOpen(); }}>Открыть</button>
        </div>
      </div>
    </div>
  );
}

function ChangeRequestAlert({ token, clubId, socket }) {
  const [alert, setAlert] = useState(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState(null);

  useEffect(() => {
    if (!socket) return undefined;
    const onCreated = async (changeRequest) => {
      try {
        const list = await api.listOrderChangeRequests(token, clubId);
        setAlert((list || []).find((r) => r.id === changeRequest.id) || changeRequest);
      } catch {
        setAlert(changeRequest);
      }
    };
    socket.on("order_change_request_created", onCreated);
    return () => socket.off("order_change_request_created", onCreated);
  }, [socket, token, clubId]);

  if (!alert) return null;
  const song = alert.order_song_title || "песня";
  const tableText = alert.table_no ? ` (стол ${alert.table_no})` : "";
  const text =
    alert.kind === "replace"
      ? `Гость просит заменить песню «${song}»${alert.new_song_title ? ` на «${shortSongText(alert.new_song_title)}»` : ""}${tableText}`
      : `Гость просит отменить песню «${song}»${tableText}`;

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", zIndex: 9999, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}>
      <div style={{ background: "#1d1f25", color: "#fff", border: "2px solid #ffb020", borderRadius: 12, padding: 20, maxWidth: 420, width: "100%" }}>
        <div style={{ fontWeight: 700, fontSize: 18, marginBottom: 10 }}>🔔 Заявка от гостя</div>
        <div style={{ fontSize: 16, marginBottom: 16 }}>{text}</div>
        {actionError && <div className="banner banner--error" style={{ marginBottom: 12 }}>{actionError}</div>}
        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
          {alert.kind === "replace" ? (
            <button
              type="button"
              disabled={actionBusy}
              onClick={async () => {
                setActionBusy(true);
                setActionError(null);
                try {
                  await api.approveOrderChangeRequest(token, alert.id);
                  setAlert(null);
                } catch (err) {
                  // Заявку уже могли решить на другом устройстве — тогда просто закрываем окно.
                  if (err instanceof ApiError && err.code === "ALREADY_DECIDED") {
                    setAlert(null);
                  } else {
                    setActionError(err instanceof ApiError ? err.message : String(err));
                  }
                } finally {
                  setActionBusy(false);
                }
              }}
            >
              Заменить
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setAlert(null);
                document.querySelector(".order-change-requests-panel")?.scrollIntoView({ behavior: "smooth", block: "center" });
              }}
            >
              Открыть
            </button>
          )}
          <button type="button" className="link-btn" onClick={() => setAlert(null)}>
            Закрыть
          </button>
        </div>
      </div>
    </div>
  );
}

function OrderChangeRequestsPanel({ token, clubId, socket }) {
  const [pending, setPending] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busyKey, setBusyKey] = useState(null);

  async function reload() {
    try {
      const data = await api.listOrderChangeRequests(token, clubId);
      setPending(data);
    } catch {
      // Тихо — отдельная панель не должна ломать показ основного экрана
      // заказов из-за временной ошибки её собственной загрузки; при
      // следующем действии (approve/reject) ошибка всё равно всплывёт.
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId]);

  useEffect(() => {
    if (!socket) return undefined;
    const onCreated = (changeRequest) => {
      setPending((prev) => {
        const list = prev || [];
        return list.some((r) => r.id === changeRequest.id) ? list : [...list, changeRequest];
      });
    };
    // ДОБАВЛЕНО (2026-09-23, жалоба пользователя "не одобрить не отклонить
    // нельзя" — заявка уже обработана): раньше решение по заявке, принятое
    // в одной вкладке/на одном устройстве, никак не доходило до других
    // открытых панелей — там заявка навсегда оставалась в списке "🔔
    // Заявки от гостей", а любой клик по Одобрить/Отклонить получал 409
    // ALREADY_DECIDED (см. sockets.py::emit_order_change_request_decided).
    // Слушаем то же событие и просто убираем заявку из списка.
    const onDecided = (changeRequest) => {
      setPending((prev) => (prev || []).filter((r) => r.id !== changeRequest.id));
    };
    socket.on("order_change_request_created", onCreated);
    socket.on("order_change_request_decided", onDecided);
    return () => {
      socket.off("order_change_request_created", onCreated);
      socket.off("order_change_request_decided", onDecided);
    };
  }, [socket]);

  async function handleApprove(requestId) {
    setBusyKey(requestId);
    setActionError(null);
    try {
      await api.approveOrderChangeRequest(token, requestId);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
      // Заявку мог уже решить кто-то другой (другая вкладка/устройство) —
      // без перезагрузки списка она осталась бы висеть в нём навсегда,
      // раз за разом отвечая той же ошибкой на любой клик (см. докстринг
      // emit_order_change_request_decided выше).
      if (err instanceof ApiError && err.code === "ALREADY_DECIDED") {
        await reload();
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function handleReject(requestId) {
    setBusyKey(requestId);
    setActionError(null);
    try {
      await api.rejectOrderChangeRequest(token, requestId);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
      if (err instanceof ApiError && err.code === "ALREADY_DECIDED") {
        await reload();
      }
    } finally {
      setBusyKey(null);
    }
  }

  if (!pending || pending.length === 0) return null;

  return (
    <section className="order-change-requests-panel">
      <h2>🔔 Заявки от гостей ({pending.length})</h2>
      {actionError && <div className="banner banner--error">{actionError}</div>}
      <ul className="vip-list">
        {pending.map((r) => (
          <li key={r.id} className="vip-row">
            <span>
              {r.kind === "cancel" ? "❌ Отменить" : "🔁 Заменить"} — стол {tableLabel(r.table_no)}:{" "}
              {shortSongText(r.order_song_title)}
              {r.order_artist ? ` (${r.order_artist})` : ""}
              {r.kind === "replace" && (
                <>
                  {" "}→ {shortSongText(r.new_song_title)}
                  {r.new_artist ? ` (${r.new_artist})` : ""}
                </>
              )}
            </span>
            <span className="vip-row__actions">
              <button
                type="button" className="btn btn--accent" disabled={busyKey === r.id}
                onClick={() => handleApprove(r.id)}
              >
                Одобрить
              </button>
              <button
                type="button" className="btn btn--reject" disabled={busyKey === r.id}
                onClick={() => handleReject(r.id)}
              >
                Отклонить
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ДОБАВЛЕНО (запрос пользователя 2026-09-27, "закрыть стол по инициативе
// гостя-админа" — корневое исправление бага "первый гость навсегда админ
// стола", см. докстринг backend/models.py::TableCloseRequest). Гость-админ
// группового стола отправляет заявку на закрытие (кнопка "🔒 Закрыть стол"
// в Guest App), а KJ подтверждает или отклоняет её здесь — тот же паттерн,
// что и OrderChangeRequestsPanel выше (список + сокет-события created/
// decided), плюс чекбокс "Не показывать чек" на подтверждении: чек всё
// равно считается и сохраняется на бэкенде, просто не раздаётся гостям
// через поллинг /api/guest/me, если чекбокс отмечен.
function TableCloseRequestsPanel({ token, clubId, socket }) {
  const [pending, setPending] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busyKey, setBusyKey] = useState(null);
  // По умолчанию чек гостю НЕ показываем; показываем только при галочке «Показать чек».
  const [showReceiptByRequest, setShowReceiptByRequest] = useState({});

  async function reload() {
    try {
      const data = await api.listTableCloseRequests(token, clubId);
      setPending(data);
    } catch {
      // Тихо — как и OrderChangeRequestsPanel выше: отдельная панель не
      // должна ломать показ основного экрана заказов из-за временной
      // ошибки её собственной загрузки.
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId]);

  useEffect(() => {
    if (!socket) return undefined;
    const onCreated = (closeRequest) => {
      setPending((prev) => {
        const list = prev || [];
        return list.some((r) => r.id === closeRequest.id) ? list : [...list, closeRequest];
      });
    };
    const onDecided = (closeRequest) => {
      setPending((prev) => (prev || []).filter((r) => r.id !== closeRequest.id));
    };
    socket.on("table_close_request_created", onCreated);
    socket.on("table_close_request_decided", onDecided);
    return () => {
      socket.off("table_close_request_created", onCreated);
      socket.off("table_close_request_decided", onDecided);
    };
  }, [socket]);

  async function handleApprove(requestId) {
    setBusyKey(requestId);
    setActionError(null);
    try {
      await api.approveTableCloseRequest(token, requestId, !showReceiptByRequest[requestId]);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
      // Заявку мог уже решить кто-то другой (другая вкладка/устройство) —
      // без перезагрузки списка она осталась бы висеть в нём навсегда.
      if (err instanceof ApiError && err.code === "ALREADY_DECIDED") {
        await reload();
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function handleReject(requestId) {
    setBusyKey(requestId);
    setActionError(null);
    try {
      await api.rejectTableCloseRequest(token, requestId);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
      if (err instanceof ApiError && err.code === "ALREADY_DECIDED") {
        await reload();
      }
    } finally {
      setBusyKey(null);
    }
  }

  if (!pending || pending.length === 0) return null;

  return (
    <section className="table-close-requests-panel">
      <h2>🔒 Заявки на закрытие стола ({pending.length})</h2>
      {actionError && <div className="banner banner--error">{actionError}</div>}
      <ul className="vip-list">
        {pending.map((r) => (
          <li key={r.id} className="vip-row">
            <span>Стол {tableLabel(r.table_no)}</span>
            <span className="vip-row__actions">
              <label className="table-close-hide-receipt">
                <input
                  type="checkbox"
                  checked={!!showReceiptByRequest[r.id]}
                  onChange={(e) =>
                    setShowReceiptByRequest((prev) => ({ ...prev, [r.id]: e.target.checked }))
                  }
                />
                Показать чек
              </label>
              <button
                type="button" className="btn btn--accent" disabled={busyKey === r.id}
                onClick={() => handleApprove(r.id)}
              >
                Подтвердить
              </button>
              <button
                type="button" className="btn btn--reject" disabled={busyKey === r.id}
                onClick={() => handleReject(r.id)}
              >
                Отклонить
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// Block D KJ Pro — заявки на VIP-статус (аудит handlers/kj.py:1291-1401,
// vip_request_approve/reject) + список VIP-клиентов с ручными операциями
// над балансом/кэшбэком (kj.py:2133-2229). ТЗ п.45 (финальная единая
// модель входа): ручное назначение VIP "из ничего" без заявки гостя, и
// одноразовый access_code, который оно выдавало, — удалены целиком вместе
// со всем механизмом access_code/redeem (см. отчёт по п.45 и routes/kj.py
// ::list_vip_clients). VIP теперь появляется только через заявку гостя,
// уже подтвердившего личность через Google, + одобрение здесь.
// ДОБАВЛЕНО (2026-10, запрос пользователя): статистика своего клуба.
// Экран пока СКРЫТ — кнопка "Статистика" видна только если панель открыта
// по адресу с ?stats=1 (решение пользователя: "подготовить, проверить, но
// не включать, пока всё не закончим").
// Статистика включена для всех KJ (запрос пользователя 2026-10-09: "показываем").
const STATS_ENABLED = true;

// ДОБАВЛЕНО (2026-12-03, запрос пользователя): длинные названия сокращаются на экране (до 40 знаков). В заказе полное название.
function shortSongText(text, max = 40) {
  const s = String(text || "");
  return s.length > max ? s.slice(0, max).trimEnd() + "…" : s;
}

// Вкладки внутри кнопки «Настройки клуба» (запрос 2026-10-30).
const SETTINGS_TABS = [
  { key: "tables", label: "🪑 Столы" },
  { key: "categories", label: "🎚 Категории" },
  { key: "stats", label: "Статистика" },
  { key: "vip", label: "⭐ VIP" },
  { key: "guests", label: "👥 Гости" },
  { key: "help", label: "❓ Помощь" },
];


function statsDay(offsetDays) {
  // "Клубный день" начинается в 08:00 — до утра считается вчерашний вечер.
  const d = new Date(Date.now() - 8 * 3600 * 1000);
  d.setDate(d.getDate() + offsetDays);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const STATS_PERIODS = [
  { key: "today", label: "Сегодня", from: () => statsDay(0), to: () => statsDay(0) },
  { key: "yesterday", label: "Вчера", from: () => statsDay(-1), to: () => statsDay(-1) },
  { key: "week", label: "7 дней", from: () => statsDay(-6), to: () => statsDay(0) },
  { key: "month", label: "30 дней", from: () => statsDay(-29), to: () => statsDay(0) },
];

function statsMoney(value) {
  return Number(value || 0).toLocaleString("ru-RU", { maximumFractionDigits: 2 });
}

function StatsDelta({ current, previous }) {
  if (!previous) return <span className="stats-delta">—</span>;
  const diff = Math.round(((current - previous) / previous) * 100);
  const cls = diff > 0 ? "stats-delta stats-delta--up" : diff < 0 ? "stats-delta stats-delta--down" : "stats-delta";
  return <span className={cls}>{diff > 0 ? "+" : ""}{diff}%</span>;
}

function StatsTiles({ items }) {
  return (
    <div className="stats-tiles">
      {items.map((item) => (
        <div key={item.label} className="stats-tile">
          <div className="stats-tile__value">{item.value}</div>
          <div className="stats-tile__label">{item.label}</div>
        </div>
      ))}
    </div>
  );
}

function StatsTable({ head, rows, empty }) {
  if (!rows || rows.length === 0) return <p className="empty-hint">{empty || "Нет данных за период."}</p>;
  return (
    <table className="stats-table">
      <thead>
        <tr>{head.map((h) => <th key={h}>{h}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i}>{row.map((cell, j) => <td key={j}>{cell}</td>)}</tr>
        ))}
      </tbody>
    </table>
  );
}

function StatsBars({ rows }) {
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <div className="stats-bars">
      {rows.map((r) => (
        <div key={r.label} className="stats-bars__row">
          <span className="stats-bars__label">{r.label}</span>
          <span className="stats-bars__track">
            <span className="stats-bars__fill" style={{ width: `${(r.count / max) * 100}%` }} />
          </span>
          <span className="stats-bars__count">{r.count}</span>
        </div>
      ))}
    </div>
  );
}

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
        <button type="button" className="btn-link clear-stats__toggle" onClick={() => setOpen(true)}>
          🗑 Очистить
        </button>
      ) : (
        <div className="guest-type-filters clear-stats__row">
          {CLEAR_PERIODS.map((p) => (
            <button key={p.key} type="button" className="btn-link" disabled={busy} onClick={() => choose(p)}>
              {p.label}
            </button>
          ))}
          <button type="button" className="btn-link" disabled={busy} onClick={() => setOpen(false)}>
            Отмена
          </button>
        </div>
      )}
      {error && <div className="banner banner--error">{error}</div>}
    </div>
  );
}

// ДОБАВЛЕНО (2026-12-07): таблица по категориям без цифр. Пока прочерки, цифры добавим по решению владельца.
function CategoryPlaceholderTable({ title, head, categories }) {
  if (!categories || categories.length === 0) return null;
  return (
    <>
      <h3>{title}</h3>
      <StatsTable
        head={head}
        rows={categories.map((c) => [c.name, ...head.slice(1).map(() => "—")])}
      />
    </>
  );
}

// ДОБАВЛЕНО (2026-12-02, запрос пользователя): блоки статистики, которые клуб может выключить.
const STATS_BLOCK_LABELS = {
  evening: "Все чеки за вечер",
  categories: "Песни по категориям",
  compare: "Сравнение с прошлым периодом",
  guests: "Гости",
  vip: "VIP",
};

function StatsPanel({ token, clubId }) {
  const [period, setPeriod] = useState("today");
  const [from, setFrom] = useState(statsDay(0));
  const [to, setTo] = useState(statsDay(0));
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // Все чеки клуба за текущие сутки клуба (2026-10-13).
  const [evening, setEvening] = useState(null);
  // ДОБАВЛЕНО (2026-12-02): какие блоки показывать клубу (настройка на весь клуб). Пока не загрузилось — показываем всё.
  const [statsBlocks, setStatsBlocks] = useState(null);
  // ДОБАВЛЕНО (2026-12-07): категории клуба для таблиц "по категориям" (пока без цифр).
  const [categories, setCategories] = useState([]);
  useEffect(() => {
    api.listCategories(token, clubId).then((list) => setCategories(Array.isArray(list) ? list : [])).catch(() => {});
  }, [token, clubId]);
  useEffect(() => {
    api.getStatsSettings(token, clubId).then((r) => setStatsBlocks(r.blocks)).catch(() => {});
  }, [token, clubId]);
  const showBlock = (key) => !statsBlocks || statsBlocks.includes(key);
  function toggleStatsBlock(key) {
    const base = statsBlocks || Object.keys(STATS_BLOCK_LABELS);
    const next = base.includes(key) ? base.filter((x) => x !== key) : [...base, key];
    setStatsBlocks(next);
    api.setStatsSettings(token, clubId, next).catch(() => {});
  }
  useEffect(() => {
    api.getEveningReceipts(token, clubId).then(setEvening).catch(() => setEvening(null));
  }, [token, clubId, reloadKey]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.getClubStats(token, clubId, from, to)
      .then((result) => {
        if (cancelled) return;
        setData(result);
        setError(null);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [token, clubId, from, to, reloadKey]);

  function choosePeriod(p) {
    setPeriod(p.key);
    setFrom(p.from());
    setTo(p.to());
  }

  const ev = data?.evening;
  const cmp = data?.compare;

  return (
    <main className="app-main stats-panel">
      <section>
        <h2>Статистика клуба</h2>
        <div className="guest-type-filters">
          {Object.keys(STATS_BLOCK_LABELS).map((key) => (
            <label key={key} className="stats-date">
              <input type="checkbox" checked={showBlock(key)} onChange={() => toggleStatsBlock(key)} /> {STATS_BLOCK_LABELS[key]}
            </label>
          ))}
        </div>
        <ClearStatsControl
          onClear={async (period) => {
            await api.clearClubStats(token, clubId, period);
            setReloadKey((k) => k + 1);
          }}
        />
        <div className="guest-type-filters">
          {STATS_PERIODS.map((p) => (
            <button
              key={p.key}
              type="button"
              className={`btn-link${period === p.key ? " guest-type-filters__active" : ""}`}
              onClick={() => choosePeriod(p)}
            >
              {p.label}
            </button>
          ))}
          <label className="stats-date">
            с <input type="date" value={from} onChange={(e) => { setPeriod("custom"); setFrom(e.target.value); }} />
          </label>
          <label className="stats-date">
            по <input type="date" value={to} onChange={(e) => { setPeriod("custom"); setTo(e.target.value); }} />
          </label>
        </div>
        <p className="empty-hint">
          Вечер считается с 08:00 до 08:00 — песни после полуночи относятся к тому же вечеру. Суммы — по ценам категорий
          спетых песен.
        </p>
        {error && <div className="banner banner--error">{error}</div>}
        {loading && !data && <p className="empty-hint">Загрузка…</p>}
      </section>

      <section style={showBlock("evening") ? undefined : { display: "none" }}>
        <h2>Все чеки за вечер</h2>
        {!evening && <p className="empty-hint">Загрузка…</p>}
        {evening && evening.categories.length === 0 && <p className="empty-hint">За этот вечер чеков нет.</p>}
        {evening && evening.categories.length > 0 && (
          <>
            <StatsTable
              head={["Категория", "Песен", "Сумма"]}
              rows={[
                ...evening.categories.map((c) => [c.category, c.count, statsMoney(c.sum)]),
                [
                  <b>Итого</b>,
                  <b>{evening.song_count}</b>,
                  <b>{statsMoney(evening.total)}</b>,
                ],
              ]}
            />

            <StatsTiles
              items={[
                { label: "Песен", value: evening.song_count },
                { label: "Итого", value: statsMoney(evening.total) },
                { label: "К оплате на месте", value: statsMoney(evening.payable_total) },
                { label: "Чеков", value: evening.receipts.length },
                { label: "От VIP", value: statsMoney(evening.vip_total) },
              ]}
            />
            <h3>Все чеки за вечер ({evening.receipts.length})</h3>
            {evening.receipts.map((r) => (
              <details key={r.id} className="receipt-item">
                <summary>
                  Стол {tableLabel(r.table_no)} ·{" "}
                  <b style={{ color: receiptTimeColor(r.id) }}>
                    {new Date(r.decided_at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}
                  </b>{" "}
                  · песен:{" "}
                  {r.receipt?.song_count ?? 0} · итого: {statsMoney(r.receipt?.total ?? 0)} · к оплате:{" "}
                  {statsMoney(r.receipt?.payable_total ?? 0)}
                  {payableNote(r.receipt?.total ?? 0, r.receipt?.payable_total ?? 0)}
                  {r.hide_receipt ? " · гостю не показан" : ""}
                </summary>
                {r.receipt?.items && r.receipt.items.length > 0 && (
                  <ul className="precheck__items">
                    {r.receipt.items.map((it, idx) => (
                      <li key={idx} className="precheck__item">
                        <span>
                          {shortSongText(it.song_title + (it.artist ? " — " + it.artist : ""))}
                          <span className="empty-hint">
                            {" "}· {it.category}{it.guest_name ? ` · ${it.guest_name}` : ""}{it.created_at ? ` · заказ ${fmtOrderTime(it.created_at)}` : ""}
                            {it.paid ? " · оплачено с VIP" : ""}
                          </span>
                        </span>
                        <b>{statsMoney(it.price)}</b>
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            ))}
          </>
        )}
        <p className="empty-hint">Сутки клуба — с 08:00 до 08:00, как в «Сегодня» выше.</p>
      </section>

      {data && (
        <>
          <section style={showBlock("compare") ? undefined : { display: "none" }}>
            <h2>Сравнение с прошлым периодом</h2>
            <CategoryPlaceholderTable title="По категориям" head={["Категория","Сейчас","Было","Изменение"]} categories={categories} />
            <p className="empty-hint">Прошлый период: {cmp.previous_from} — {cmp.previous_to}</p>
            <StatsTable
              head={["", "Сейчас", "Было", "Изменение"]}
              rows={[
                ["Спето песен", cmp.current.sung, cmp.previous.sung, <StatsDelta current={cmp.current.sung} previous={cmp.previous.sung} />],
                ["Сумма", statsMoney(cmp.current.revenue), statsMoney(cmp.previous.revenue), <StatsDelta current={cmp.current.revenue} previous={cmp.previous.revenue} />],
                ["Гостей пело", cmp.current.guests, cmp.previous.guests, <StatsDelta current={cmp.current.guests} previous={cmp.previous.guests} />],
              ]}
            />
          </section>

          <section style={showBlock("guests") ? undefined : { display: "none" }}>
            <h2>Гости</h2>
            <CategoryPlaceholderTable title="По категориям" head={["Категория","Гостей"]} categories={categories} />
            <StatsTiles
              items={[
                { label: "Всего в базе", value: data.guests.total },
                { label: "VIP", value: data.guests.vip },
                { label: "Обычных", value: data.guests.regular },
                { label: "Были за период", value: data.guests.active_in_period },
                { label: "Новых", value: data.guests.new_in_period },
                { label: "Вернулись", value: data.guests.returning_in_period },
              ]}
            />
            <h3>Топ гостей по песням</h3>
            <StatsTable
              head={["Гость", "Песен", "Сумма"]}
              rows={data.guests.top_by_songs.map((g) => [g.name, g.songs, statsMoney(g.sum)])}
            />
            <h3>Топ гостей по сумме</h3>
            <StatsTable
              head={["Гость", "Песен", "Сумма"]}
              rows={data.guests.top_by_sum.map((g) => [g.name, g.songs, statsMoney(g.sum)])}
            />
            <h3>VIP, которых не было больше {data.guests.lapsed_vip_days} дней</h3>
            <StatsTable
              head={["Гость", "Последний визит", "Баланс"]}
              rows={data.guests.lapsed_vips.map((g) => [
                g.name,
                g.last_visit ? new Date(g.last_visit).toLocaleDateString("ru-RU") : "ни разу не заказывал",
                statsMoney(g.balance),
              ])}
              empty="Все VIP приходили недавно."
            />
          </section>

          <section style={showBlock("vip") ? undefined : { display: "none" }}>
            <h2>VIP</h2>
            <CategoryPlaceholderTable title="По категориям" head={["Категория","Сумма"]} categories={categories} />
            <StatsTiles
              items={[
                { label: "VIP-гостей", value: data.vip.count },
                { label: "На балансах сейчас", value: statsMoney(data.vip.balance_total) },
                { label: "Пополнено за период", value: statsMoney(data.vip.topups) },
                { label: "Потрачено за период", value: statsMoney(data.vip.spent) },
                { label: "Заявок стать VIP", value: data.vip.requests },
                { label: "Одобрено", value: data.vip.requests_approved },
              ]}
            />
          </section>

          <section style={showBlock("categories") ? undefined : { display: "none" }}>
            <h2>Песни по категориям</h2>
            <StatsTable
              head={["Категория", "Песен", "Сумма"]}
              rows={[
                ...data.songs.by_category.map((c) => [c.name, c.songs, statsMoney(c.sum)]),
                ...(data.songs.by_category.length > 0 ? [[<b>Итого</b>, <b>{ev.sung}</b>, <b>{statsMoney(ev.revenue)}</b>]] : []),
              ]}
            />
          </section>


        </>
      )}
    </main>
  );
}

// ДОБАВЛЕНО (2026-10, запрос пользователя): KJ управляет списками гостя
// над живой очередью — "История за час", "Популярные", "Новинки".
const SONG_ADMIN_TABS = [
  { key: "recent", label: "История за час" },
  { key: "popular", label: "Популярные" },
  { key: "new", label: "Новинки" },
  { key: "duet", label: "Дуэты" },
];

function SongListsAdminPanel({ token }) {
  const [tab, setTab] = useState("recent");
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newArtist, setNewArtist] = useState("");
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [bulkReport, setBulkReport] = useState(null);

  const load = useCallback(async () => {
    try {
      setData(await api.getSongListsAdmin(token));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }, [token]);

  useEffect(() => {
    load();
    window.addEventListener("kj-queue-start-saved", load);
    return () => window.removeEventListener("kj-queue-start-saved", load);
  }, [load]);

  async function run(action) {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function removeItem(song) {
    if (tab === "new" || tab === "duet") return run(() => api.setNewSong(token, song.song_title, song.artist, false, tab));
    if (tab === "popular") {
      return run(() => api.hideSongListItem(token, { kind: "popular", song_title: song.song_title, artist: song.artist || null }));
    }
    return run(() => api.hideSongListItem(token, { kind: "history", order_id: song.order_id }));
  }

  const items = (data && data[tab]) || [];
  const label = (s) => (s.artist ? `${shortSongText(s.song_title + " — " + s.artist)}` : s.song_title);

  return (
    <main className="app-main">
      <section>
        <h2>Списки для гостей</h2>
        <p className="empty-hint">
          То, что гость видит над активной очередью. Крестик убирает песню у гостей. В чеках и статистике ничего не меняется.
        </p>
        <div className="guest-type-filters">
          {SONG_ADMIN_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              className={`btn-link${tab === t.key ? " guest-type-filters__active" : ""}`}
              onClick={() => setTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
        {error && <div className="banner banner--error">{error}</div>}
        {!data && !error && <p className="empty-hint">Загрузка…</p>}
        {(tab === "new" || tab === "duet") && (
          <div className="song-admin__bulk">
            <button
              type="button"
              className="btn-link"
              disabled={busy}
              onClick={() => { setBulkOpen((v) => !v); setBulkReport(null); }}
            >
              {bulkOpen ? "Скрыть окно списком" : "Добавить списком"}
            </button>
            {bulkOpen && (
              <div>
                <textarea
                  rows={8}
                  style={{ width: "100%" }}
                  placeholder={"Название — Исполнитель\nкаждая песня с новой строки"}
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                />
                <button
                  type="button"
                  className="btn-link"
                  disabled={busy || !bulkText.trim()}
                  onClick={() => run(async () => {
                    const res = await api.bulkAddNewSongs(token, bulkText.split("\n"), tab);
                    setBulkReport(res);
                    if (res.added.length) setBulkText("");
                  })}
                >
                  {tab === "duet" ? "Добавить все в дуэты" : "Добавить все в новинки"}
                </button>
                {bulkReport && (
                  <p className="empty-hint">
                    Добавлено: {bulkReport.added.length}.
                    {bulkReport.skipped.length ? " Пропущено (уже есть в списках или повтор): " + bulkReport.skipped.join("; ") + "." : ""}
                  </p>
                )}
              </div>
            )}
          </div>
        )}
        {(tab === "new" || tab === "duet") && (
          <form
            className="song-admin__add"
            onSubmit={(e) => {
              e.preventDefault();
              if (!newTitle.trim()) return;
              run(async () => {
                await api.setNewSong(token, newTitle.trim(), newArtist.trim() || null, true, tab);
                setNewTitle("");
                setNewArtist("");
              });
            }}
          >
            <input type="text" placeholder="Название песни" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
            <input type="text" placeholder="Исполнитель" value={newArtist} onChange={(e) => setNewArtist(e.target.value)} />
            <button type="submit" className="btn-link" disabled={busy || !newTitle.trim()}>
              {tab === "duet" ? "Добавить в дуэты" : "Добавить в новинки"}
            </button>
          </form>
        )}
        {data && items.length === 0 && <p className="empty-hint">Список пуст.</p>}
        {items.length > 0 && (
          <ol className="song-admin__list">
            {items.map((s, i) => (
              <li key={`${tab}-${s.order_id ?? s.id ?? i}-${s.song_title}`} className="song-admin__row">
                <span>{label(s)}</span>
                {tab === "popular" && s.count ? <span className="empty-hint"> · {s.count} раз</span> : null}
                <button
                  type="button"
                  className="song-admin__remove"
                  title="Убрать у гостей"
                  disabled={busy}
                  onClick={() => removeItem(s)}
                >
                  ✕
                </button>
              </li>
            ))}
          </ol>
        )}
        {tab === "popular" && data && data.hidden_popular.length > 0 && (
          <>
            <h3>
              Скрытые из «Популярных»{" "}
              <button
                type="button"
                className="btn-link"
                disabled={busy}
                onClick={() => {
                  if (window.confirm("Удалить все скрытые песни из «Популярных» без возможности восстановления?")) {
                    run(() => api.clearPopularHidden(token));
                  }
                }}
              >
                Очистить
              </button>
            </h3>
            <ul className="song-admin__list">
              {data.hidden_popular.map((h) => (
                <li key={h.id} className="song-admin__row">
                  <span>{label(h)}</span>
                  <button type="button" className="btn-link" disabled={busy} onClick={() => run(() => api.unhideSongListItem(token, h.id))}>
                    Вернуть
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </main>
  );
}

// ДОБАВЛЕНО (2026-10): переключатель "Общий чат" (ссылка на группу в
// Telegram у гостя) — Вкл/Откл.
// ДОБАВЛЕНО (2026-10-15, запрос пользователя): справа от "Активная очередь
// VirtualDJ" — показывать ли живую очередь гостям. Меняет только
// guest_queue_visible (патч-семантика бэкенда, см. api.updateTableSettings).
function GuestQueueToggle({ token, clubId }) {
  const [visible, setVisible] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    api.getTableSettings(token, clubId)
      .then((data) => setVisible(data.guest_queue_visible !== false))
      .catch((err) => setError(err instanceof ApiError ? err.message : String(err)));
  }, [token, clubId]);

  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      const data = await api.updateTableSettings(token, clubId, { guest_queue_visible: !visible });
      setVisible(data.guest_queue_visible !== false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
      <button type="button" className="btn-link" disabled={busy || visible == null} onClick={toggle}>
        Показывать очередь гостям: {visible == null ? "…" : visible ? "Вкл" : "Выкл"}
      </button>
      {error && <span className="banner banner--error">{error}</span>}
    </span>
  );
}

function GroupApprovalToggle({ token, clubId }) {   const [enabled, setEnabled] = useState(null);   const [busy, setBusy] = useState(false);   const [error, setError] = useState(null);    useEffect(() => {     api.getTableSettings(token, clubId)       .then((data) => setEnabled(data.group_approval_required === true))       .catch((err) => setError(err instanceof ApiError ? err.message : String(err)));   }, [token, clubId]);    async function toggle() {     setBusy(true);     setError(null);     try {       const data = await api.updateTableSettings(token, clubId, { group_approval_required: !enabled });       setEnabled(data.group_approval_required === true);     } catch (err) {       setError(err instanceof ApiError ? err.message : String(err));     } finally {       setBusy(false);     }   }    return (     <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>       <button type="button" className="btn-link" disabled={busy || enabled == null} onClick={toggle}>         Одобрять присаживание за групповой стол: {enabled == null ? "…" : enabled ? "Вкл" : "Выкл"}       </button>       {error && <span className="banner banner--error">{error}</span>}     </span>   ); }  // ДОБАВЛЕНО (2026-11, запрос пользователя): общий чат включается сам, когда
// нужное количество столов (задаёт KJ, по умолчанию 5) сделали по 2 заказа за вечер.
function ChatAutoToggle({ token, clubId }) {
  const [enabled, setEnabled] = useState(null);
  const [tables, setTables] = useState("5");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    api.getTableSettings(token, clubId)
      .then((data) => {
        setEnabled(data.chat_auto_enabled === true);
        setTables(String(data.chat_auto_tables || 5));
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : String(err)));
  }, [token, clubId]);
  async function save(patch) {
    setBusy(true);
    setError(null);
    try {
      const data = await api.updateTableSettings(token, clubId, patch);
      setEnabled(data.chat_auto_enabled === true);
      setTables(String(data.chat_auto_tables || 5));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  function saveTables() {
    const n = Number(tables);
    if (!Number.isInteger(n) || n < 1 || n > 50) {
      setError("Введите число столов от 1 до 50");
      return;
    }
    save({ chat_auto_tables: n });
  }
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, marginLeft: 12, flexWrap: "wrap" }}>
      <button type="button" className="btn-link" disabled={busy || enabled == null} onClick={() => save({ chat_auto_enabled: !enabled })}>
        Автовключение чата: {enabled == null ? "…" : enabled ? "Вкл" : "Выкл"}
      </button>
      <span>при столах с 2 заказами:</span>
      <input type="number" min="1" max="50" value={tables} disabled={busy} onChange={(e) => setTables(e.target.value)} style={{ width: 60 }} />
      <button type="button" className="btn-link" disabled={busy} onClick={saveTables}>Сохранить</button>
      {error && <span className="banner banner--error">{error}</span>}
    </span>
  );
}

function GeneralChatToggle({ token, clubId }) {
  const [enabled, setEnabled] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    api.getGeneralChat(token)
      .then((data) => setEnabled(Boolean(data?.enabled)))
      .catch((err) => setError(err.message));
  }, [token]);
  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      const data = await api.setGeneralChat(token, !enabled);
      setEnabled(Boolean(data?.enabled));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="order-change-requests-panel general-chat-panel">
      <h2>Общий чат (Telegram): {enabled == null ? "…" : enabled ? "Вкл" : "Откл"}</h2>
      {error && <div className="banner banner--error">{error}</div>}
      <button type="button" className="btn-link" disabled={busy || enabled == null} onClick={toggle}>
        {enabled ? "Отключить" : "Включить"}
      </button>
      <ChatAutoToggle token={token} clubId={clubId} />
      <TelegramChannelTools token={token} />
    </section>
  );
}

// ДОБАВЛЕНО (2026-11, запрос пользователя): кнопки Telegram-канала клуба —
// проверка бота и публикация описания / закреплённого сообщения. Публикация
// только по нажатию кнопки и после подтверждения.
function TelegramChannelTools({ token }) {
  const [checkInfo, setCheckInfo] = useState(null);
  const [checkBusy, setCheckBusy] = useState(false);
  const [description, setDescription] = useState("");
  const [pinnedText, setPinnedText] = useState("");
  const [agentBusy, setAgentBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  function showError(err) {
    setMsg({ kind: "error", text: err instanceof ApiError ? err.message : String(err) });
  }

  async function checkBot() {
    setCheckBusy(true);
    setMsg(null);
    try {
      const data = await api.checkTelegramChannel(token);
      setCheckInfo(data);
      setMsg({
        kind: "ok",
        text: `Бот @${data.bot_username || "?"} подключён к каналу${data.channel_title ? ` «${data.channel_title}»` : ""}. Статус в канале: ${data.bot_status || "?"}.`,
      });
    } catch (err) {
      setCheckInfo(null);
      showError(err);
    } finally {
      setCheckBusy(false);
    }
  }

  async function connectAgent() {
    setAgentBusy(true);
    setMsg(null);
    try {
      const data = await api.connectTelegramAgent(token);
      const err = data.last_error_message ? " Ошибка Telegram: " + data.last_error_message : "";
      setMsg({ kind: data.last_error_message ? "error" : "ok", text: "Агент подключён к приёму сообщений." + err });
    } catch (err) {
      showError(err);
    } finally {
      setAgentBusy(false);
    }
  }

  async function publishDescription() {
    if (!window.confirm("Опубликовать это описание в Telegram-канале?")) return;
    setBusy(true);
    setMsg(null);
    try {
      await api.setTelegramChannelDescription(token, description.trim());
      setMsg({ kind: "ok", text: "Описание канала обновлено." });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  async function publishPinned() {
    if (!window.confirm("Отправить это сообщение в канал и закрепить его?")) return;
    setBusy(true);
    setMsg(null);
    try {
      await api.publishTelegramPinned(token, pinnedText.trim());
      setMsg({ kind: "ok", text: "Сообщение опубликовано и закреплено." });
    } catch (err) {
      showError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid rgba(255,255,255,0.12)" }}>
      <button type="button" className="btn-link" disabled={checkBusy} onClick={checkBot}>
        {checkBusy ? "Проверяем…" : "Проверить бота"}
      </button>
      {checkInfo && <div className="empty-hint" style={{ marginTop: 4 }}>Канал: t.me/voicevocalclub</div>}
      <button type="button" className="btn-link" disabled={agentBusy} onClick={connectAgent} style={{ marginLeft: 12 }}>
        {agentBusy ? "Подключаем…" : "Подключить агента к группе"}
      </button>

      <div style={{ marginTop: 14 }}>
        <div className="empty-hint">Описание канала (до 255 символов)</div>
        <textarea rows={3} maxLength={255} value={description} onChange={(e) => setDescription(e.target.value)} style={{ width: "100%" }} />
        <button type="button" className="btn-link" disabled={busy || !description.trim()} onClick={publishDescription}>
          Опубликовать описание
        </button>
      </div>

      <div style={{ marginTop: 14 }}>
        <div className="empty-hint">Закреплённое приветствие (до 4096 символов)</div>
        <textarea rows={5} maxLength={4096} value={pinnedText} onChange={(e) => setPinnedText(e.target.value)} style={{ width: "100%" }} />
        <button type="button" className="btn-link" disabled={busy || !pinnedText.trim()} onClick={publishPinned}>
          Опубликовать и закрепить
        </button>
      </div>

      {msg && <div className={msg.kind === "error" ? "banner banner--error" : "empty-hint"} style={{ marginTop: 10 }}>{msg.text}</div>}
    </div>
  );
}

// Плашка на экране входа гостя (запрос 2026-10-27): текст меняется здесь.
// Пустое поле — гость видит текст по умолчанию.
function EntryNoticeEditor({ token }) {
  const [text, setText] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  useEffect(() => {
    api.getEntryNotice(token)
      .then((data) => { const t = data?.text || ""; setText(t); setSaved(t); })
      .catch((err) => setError(err.message));
  }, [token]);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const data = await api.setEntryNotice(token, text);
      const t = data?.text || "";
      setText(t);
      setSaved(t);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="order-change-requests-panel entry-notice-panel">
      <h2>Плашка на экране входа гостя</h2>
      <textarea
        rows={5}
        value={text}
        maxLength={1000}
        onChange={(e) => setText(e.target.value)}
        placeholder="Пусто — покажется текст по умолчанию"
        style={{ width: "100%", boxSizing: "border-box" }}
      />
      {error && <div className="banner banner--error">{error}</div>}
      <button type="button" className="btn-link" disabled={busy || text === saved} onClick={save}>
        Сохранить плашку
      </button>
    </section>
  );
}

function AdminMessagesPanel({ token, clubId, socket }) {
  // ДОБАВЛЕНО (2026-10-03, запрос пользователя "в админке есть панель
  // управления KJ... сообщения приходят KJ в его панель сообщения. Но
  // они по умолчанию сверху и в приоритете" + "режим переписки 2 да
  // висеть пока не откроет да") — двусторонняя переписка с
  // администрацией, отдельная от чата с гостем (KjChatPanel ниже).
  const [messages, setMessages] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(null);

  async function reload() {
    try {
      const data = await api.listAdminMessages(token, clubId);
      setMessages(data);
      setLoadError(null);
      await api.markAdminMessagesRead(token, clubId);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : String(err));
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId]);

  useEffect(() => {
    if (!socket) return undefined;
    const onMessage = (message) => {
      setMessages((prev) => {
        const list = prev || [];
        return list.some((m) => m.id === message.id) ? list : [...list, message];
      });
      if (message.from_admin) {
        api.markAdminMessagesRead(token, clubId).catch(() => {});
      }
    };
    socket.on("admin_message", onMessage);
    return () => {
      socket.off("admin_message", onMessage);
    };
  }, [socket, token, clubId]);

  async function handleSend() {
    const text = draft.trim();
    if (!text) return;
    setSending(true);
    setSendError(null);
    try {
      await api.sendAdminMessage(token, clubId, text);
      setDraft("");
      await reload();
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  // ДОБАВЛЕНО (2026-10): удаление — насовсем, у KJ и у администрации.
  async function handleDelete(messageId) {
    try {
      await api.deleteAdminMessage(token, clubId, messageId);
      setMessages((prev) => (prev || []).filter((m) => m.id !== messageId));
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : String(err));
    }
  }

  async function handleClearAll() {
    if (!window.confirm("Удалить всю переписку с администрацией? Она пропадёт и у администрации.")) return;
    try {
      await api.clearAdminMessages(token, clubId);
      setMessages([]);
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : String(err));
    }
  }

  if (loadError) return <div className="banner banner--error">{loadError}</div>;

  return (
    <section className="order-change-requests-panel admin-messages-panel">
      <h2>📢 Сообщения от администрации</h2>
      {messages && messages.length > 0 && (
        <button type="button" className="btn-link" onClick={handleClearAll}>
          Очистить всё
        </button>
      )}
      {!messages ? (
        <p className="empty-hint">Загрузка…</p>
      ) : messages.length === 0 ? (
        <p className="empty-hint">Сообщений пока нет.</p>
      ) : (
        <ul className="vip-list">
          {messages.map((m) => (
            <li key={m.id} className={"vip-row chat-thread-row " + (m.from_admin ? "chat-msg--admin" : "chat-msg--kj")}>
              <span>{m.from_admin ? "Администрация" : "Вы"}:</span>
              <span>{m.message_text}</span>
              <button type="button" className="btn-link" title="Удалить сообщение" onClick={() => handleDelete(m.id)}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}
      {sendError && <div className="banner banner--error">{sendError}</div>}
      <div className="vip-row__actions chat-reply-row">
        <input
          className="vip-amount-input chat-reply-input"
          type="text"
          placeholder="Сообщение администрации…"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="button" className="btn btn--accent chat-reply-send" disabled={sending || !draft.trim()} onClick={handleSend}>
          Отправить
        </button>
      </div>
    </section>
  );
}

// ДОБАВЛЕНО (2026-10-09, запрос пользователя): KJ предлагает улучшение
// приложения. Уходит администрации отдельно от переписки; в ответ сразу
// приходит автоответ в "Сообщения от администрации".
function SuggestionPanel({ token, clubId }) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [sent, setSent] = useState(false);

  async function handleSend() {
    const text = draft.trim();
    if (!text) return;
    setSending(true);
    setError(null);
    setSent(false);
    try {
      await api.sendSuggestion(token, clubId, text);
      setDraft("");
      setSent(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="order-change-requests-panel suggestion-panel">
      <h2>💡 Предложить улучшение</h2>
      <p className="empty-hint">KJ, есть идея, как сделать приложение удобнее? Напишите — администрация её получит.</p>
      {error && <div className="banner banner--error">{error}</div>}
      {sent && <p className="suggestion-panel__sent">✅ Предложение отправлено администрации.</p>}
      <div className="suggestion-panel__form">
        <textarea
          className="suggestion-panel__input"
          rows={3}
          placeholder="Ваше предложение…"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setSent(false);
          }}
        />
        <button type="button" className="btn btn--accent" disabled={sending || !draft.trim()} onClick={handleSend}>
          {sending ? "Отправляем…" : "Отправить"}
        </button>
      </div>
    </section>
  );
}

// Имя гостя, присвоенное KJ, показываем везде вместо номера.
function useGuestNames(token, clubId) {
  const [names, setNames] = useState({});
  useEffect(() => {
    let cancelled = false;
    if (!token || !clubId) return undefined;
    api
      .listGuests(token, clubId)
      .then((list) => {
        if (cancelled) return;
        const map = {};
        for (const g of Array.isArray(list) ? list : []) {
          if (!g || !g.display_name) continue;
          if (g.guest_id != null) map[String(g.guest_id)] = g.display_name;
          if (g.telegram_user_id != null) map[String(g.telegram_user_id)] = g.display_name;
        }
        setNames(map);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [token, clubId]);
  return names;
}

function guestLabel(names, id) {
  return names[String(id)] || `#${id}`;
}

// Дежурные сообщения (запрос 2026-10-30): KJ выбирает гостя, затем готовую фразу.
// Список фраз KJ может менять здесь же; сохраняется на сервере по клубу.
function StandardMessagesPanel({ token, clubId }) {
  const [messages, setMessages] = useState(null);
  const [guests, setGuests] = useState([]);
  const [tableNo, setTableNo] = useState("");
  const [editing, setEditing] = useState(false);
  const [draftList, setDraftList] = useState([]);
  const [newText, setNewText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [sentNote, setSentNote] = useState(null);
  const [replaceIdx, setReplaceIdx] = useState(null);
  const [replaceText, setReplaceText] = useState("");
  // Занятые столы с сервера (даже если за столом нет гостя в списке гостей).
  const [occupiedNos, setOccupiedNos] = useState([]);

  useEffect(() => {
    let cancelled = false;
    api
      .listTableGroups(token, clubId)
      .then((data) => {
        if (!cancelled) setOccupiedNos(Array.isArray(data?.occupied_table_nos) ? data.occupied_table_nos : []);
      })
      .catch((err) => {
        if (!cancelled) setError("Не удалось загрузить список столов: " + (err instanceof ApiError ? err.message : String(err)));
      });
    api
      .getStandardMessages(token, clubId)
      .then((list) => {
        if (!cancelled) setMessages(Array.isArray(list) ? list : []);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : String(err));
      });
    api
      .listGuests(token, clubId)
      .then((list) => {
        if (!cancelled) setGuests(Array.isArray(list) ? list : []);
      })
      .catch((err) => {
        if (!cancelled) setError("Не удалось загрузить гостей: " + (err instanceof ApiError ? err.message : String(err)));
      });
    return () => {
      cancelled = true;
    };
  }, [token, clubId]);

  function tableOptionList() {
    return [...new Set([...occupiedNos, ...guests.map((g) => g.table_no)].filter((n) => n != null))].sort((a, b) => a - b);
  }

  async function sendPhrase(text) {
    const targets = guests.filter((g) => String(g.table_no) === tableNo);
    if (!tableNo) return;
    if (targets.length === 0) {
      setError("За столом " + tableLabel(Number(tableNo)) + " нет гостей, которым можно написать в приложение.");
      return;
    }
    setBusy(true);
    setError(null);
    setSentNote(null);
    try {
      await Promise.all(
        targets.map((g) => api.replyChat(token, clubId, String(g.guest_id ?? g.telegram_user_id), text))
      );
      setSentNote("Отправлено столу " + tableLabel(Number(tableNo)) + " (гостей: " + targets.length + "): «" + text + "»");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  function startEdit() {
    setDraftList(messages || []);
    setNewText("");
    setEditing(true);
  }

  function addDraft() {
    const text = newText.trim();
    if (!text) return;
    setDraftList([...draftList, text]);
    setNewText("");
  }

  async function saveEdit() {
    // ДОБАВЛЕНО (2026-12-03): фраза, которая набрана, но не добавлена кнопкой, тоже сохраняется.
    const pending = newText.trim();
    const toSave = pending && !draftList.includes(pending) ? [...draftList, pending] : draftList;
    setBusy(true);
    setError(null);
    try {
      const saved = await api.saveStandardMessages(token, clubId, toSave);
      setMessages(Array.isArray(saved) ? saved : []);
      setDraftList(Array.isArray(saved) ? saved : []);
      setNewText("");
      setEditing(false);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveList(list) {
    setBusy(true);
    setError(null);
    try {
      const saved = await api.saveStandardMessages(token, clubId, list);
      setMessages(Array.isArray(saved) ? saved : []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="order-change-requests-panel standard-messages-panel">
      <h2>📝 Дежурные сообщения</h2>
      {error && <div className="banner banner--error">{error}</div>}
      {messages === null ? (
        <p className="empty-hint">Загружаем…</p>
      ) : editing ? (
        <>
          <ul className="vip-list">
            {draftList.map((text, i) => (
              <li key={`${i}-${text}`} className="vip-row" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "nowrap", gap: 12 }}>
                <span>{text}</span>
                <span className="vip-row__actions">
                  <button
                    type="button"
                    className="btn-link btn-link--danger"
                    onClick={() => setDraftList(draftList.filter((_, k) => k !== i))}
                  >
                    ✕ Удалить
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <div className="vip-row__actions chat-reply-row">
            <input
              className="vip-amount-input chat-reply-input"
              type="text"
              placeholder="Новая фраза…"
              value={newText}
              onChange={(e) => setNewText(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addDraft(); } }}
            />
            <button type="button" className="btn chat-reply-send" disabled={!newText.trim()} onClick={addDraft}>
              Добавить
            </button>
          </div>
          <div className="vip-row__actions">
            <button type="button" className="btn btn--accent" disabled={busy} onClick={saveEdit}>
              Сохранить
            </button>
            <button type="button" className="btn-link" onClick={() => setEditing(false)}>
              Отмена
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="vip-row__actions">
            <select
              value={tableNo}
              onChange={(e) => {
                setTableNo(e.target.value);
                setSentNote(null);
              }}
            >
              <option value="">— выберите стол —</option>
              {tableOptionList().map((n) => (
                <option key={n} value={String(n)}>
                  Стол {tableLabel(n)}
                </option>
              ))}
            </select>
          </div>
          <ul className="vip-list">
            {messages.map((text, i) => (
              <li key={`${i}-${text}`} className="vip-row" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "nowrap", gap: 12 }}>
                {replaceIdx === i ? (
                  <>
                    <input className="vip-amount-input chat-reply-input" style={{ flex: 1, minWidth: 0 }} type="text" value={replaceText} onChange={(e) => setReplaceText(e.target.value)} />
                    <span className="vip-row__actions" style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                      <button type="button" className="btn btn--accent" disabled={busy || !replaceText.trim()} onClick={() => { const next = messages.map((m, k) => (k === i ? replaceText.trim() : m)); setReplaceIdx(null); saveList(next); }}>Сохранить</button>
                      <button type="button" className="btn-link" onClick={() => setReplaceIdx(null)}>Отмена</button>
                    </span>
                  </>
                ) : (
                  <>
                    <span style={{ flex: 1, minWidth: 0 }}>{text}</span>
                    <span className="vip-row__actions" style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
                      <button type="button" className="btn btn--accent" disabled={busy || !tableNo} onClick={() => sendPhrase(text)}>Отправить</button>
                      <button type="button" className="btn-link" disabled={busy} onClick={() => { setReplaceIdx(i); setReplaceText(text); }}>Заменить</button>
                      <button type="button" className="btn-link btn-link--danger" disabled={busy} onClick={() => saveList(messages.filter((_, k) => k !== i))}>✕ Удалить</button>
                    </span>
                  </>
                )}
              </li>
            ))}
          </ul>
          {messages.length === 0 && <p className="empty-hint">Фраз пока нет. Нажмите «Добавить новое дежурное сообщение».</p>}
          {sentNote && <p className="empty-hint">{sentNote}</p>}
          <div className="vip-row__actions">
            <button type="button" className="btn-link" onClick={startEdit}>
              Добавить новое дежурное сообщение
            </button>
          </div>
        </>
      )}
    </section>
  );
}

// ДОБАВЛЕНО (2026-11, запрос пользователя): у каждого гостя свой цвет — в списке, в переписке и на полоске слева.
const CHAT_COLORS = ["#60a5fa", "#f472b6", "#34d399", "#fbbf24", "#a78bfa", "#f87171", "#22d3ee", "#fb923c"];
function chatColorFor(id) {
  const s = String(id ?? "");
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return CHAT_COLORS[Math.abs(h) % CHAT_COLORS.length];
}

function KjChatPanel({ token, clubId, socket }) {
  const guestNames = useGuestNames(token, clubId);
  // ДОБАВЛЕНО (2026-10-01, запрос пользователя "кнопка Сообщения,
  // собирающая все обращения, включая личный чат с гостями") — сам чат
  // (ChatMessage, GET/POST /api/kj/chat) существовал на бэкенде уже
  // давно (см. models.ChatMessage, routes/kj.py::list_chat/reply_chat) и
  // был доступен гостю (Guest App::ChatPanel), но у KJ Panel до сих пор не
  // было экрана, чтобы это читать и отвечать — только эта панель.
  const [messages, setMessages] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [selectedGuestId, setSelectedGuestId] = useState(null);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(null);
  // ДОБАВЛЕНО (2026-10-04, запрос пользователя "нигде нет кнопки удаления
  // сообщений и очистки чата") — deletingId блокирует кнопку только у
  // своего сообщения, clearing — у кнопки "Очистить чат" целиком.
  const [deletingId, setDeletingId] = useState(null);
  const [clearing, setClearing] = useState(false);

  async function reload() {
    try {
      const data = await api.listChat(token, clubId);
      setMessages(data);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : String(err));
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId]);

  useEffect(() => {
    if (!socket) return undefined;
    const onMessage = (message) => {
      setMessages((prev) => {
        const list = prev || [];
        return list.some((m) => m.id === message.id) ? list : [...list, message];
      });
    };
    socket.on("chat_message", onMessage);
    return () => {
      socket.off("chat_message", onMessage);
    };
  }, [socket]);

  async function handleSend() {
    const text = draft.trim();
    if (!text || selectedGuestId == null) return;
    setSending(true);
    setSendError(null);
    try {
      await api.replyChat(token, clubId, selectedGuestId, text);
      setDraft("");
      await reload();
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setSending(false);
    }
  }

  async function handleDeleteMessage(messageId) {
    setDeletingId(messageId);
    setSendError(null);
    try {
      await api.deleteChatMessage(token, messageId);
      setMessages((prev) => (prev || []).filter((m) => m.id !== messageId));
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  }

  async function handleClearChat() {
    if (selectedGuestId == null) return;
    if (!window.confirm("Удалить всю переписку с этим гостем? Это действие нельзя отменить.")) return;
    setClearing(true);
    setSendError(null);
    try {
      await api.clearChat(token, clubId, selectedGuestId);
      setMessages((prev) => (prev || []).filter((m) => (m.guest_id ?? String(m.telegram_user_id)) !== selectedGuestId));
      setSelectedGuestId(null);
    } catch (err) {
      setSendError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setClearing(false);
    }
  }

  if (loadError) return <div className="banner banner--error">{loadError}</div>;
  if (!messages) return <p className="empty-hint">Загрузка…</p>;

  // Группируем по гостю — тот же приём, что докстринг list_chat на
  // бэкенде предполагает делать на фронтенде (данных в каждом сообщении
  // достаточно: telegram_user_id/table_no).
  const threads = new Map();
  for (const m of messages) {
    // guest_id — номер гостя строкой (см. ChatMessage.to_dict): числовой
    // telegram_user_id у больших номеров округляется в браузере.
    const key = m.guest_id ?? String(m.telegram_user_id);
    const existing = threads.get(key);
    if (!existing || m.created_at > existing.lastMessage.created_at) {
      threads.set(key, { guestId: key, tableNo: m.table_no, lastMessage: m });
    }
  }
  const threadList = [...threads.values()].sort(
    (a, b) => new Date(b.lastMessage.created_at) - new Date(a.lastMessage.created_at),
  );

  if (threadList.length === 0) return null;

  async function handleClearAll() {
    if (!window.confirm("Очистить все чаты? Удалится вся переписка со всеми гостями, включая скриншоты. Это действие нельзя отменить.")) return;
    setClearing(true);
    setSendError(null);
    try {
      await api.clearAllChats(token, clubId);
      setMessages([]);
      setSelectedGuestId(null);
    } catch (err) {
      window.alert(err instanceof ApiError ? err.message : String(err));
    } finally {
      setClearing(false);
    }
  }

  if (selectedGuestId == null) {
    return (
      <section className="order-change-requests-panel">
        <h2>💬 Сообщения от гостей ({threadList.length})</h2>
        <button type="button" className="btn-link btn-link--danger" disabled={clearing} onClick={handleClearAll} style={{ display: "block", marginLeft: "auto", marginBottom: 8 }}>
          {clearing ? "Очищаем…" : "🗑 Очистить все чаты"}
        </button>
        <ul className="vip-list">
          {threadList.map((t) => (
            <li key={t.guestId} className="vip-row" style={{ borderLeft: `4px solid ${chatColorFor(t.guestId)}`, paddingLeft: 8 }}>
              <span>
                {t.lastMessage.from_guest ? "🆕 " : ""}
                Стол {tableLabel(t.tableNo)} · <b style={{ color: chatColorFor(t.guestId) }}>гость {guestLabel(guestNames, t.guestId)}</b>: {t.lastMessage.message_text || (t.lastMessage.image_data_url ? "📷 Скриншот" : "")}
                {t.lastMessage.service_name ? ` (категория: ${t.lastMessage.service_name})` : ""}
              </span>
              <span className="vip-row__actions">
                <button type="button" className="btn-link" onClick={() => setSelectedGuestId(t.guestId)}>
                  Открыть
                </button>
              </span>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  const thread = messages
    .filter((m) => (m.guest_id ?? String(m.telegram_user_id)) === selectedGuestId)
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

  return (
    <section className="order-change-requests-panel kj-chat-panel">
      <h2>💬 Переписка — гость {guestLabel(guestNames, selectedGuestId)}</h2>
      <div className="chat-thread-header-actions">
        <button type="button" className="btn-link" onClick={() => setSelectedGuestId(null)}>
          ← Все сообщения
        </button>
        <button type="button" className="btn-link btn-link--danger" disabled={clearing} onClick={handleClearChat}>
          {clearing ? "Очищаем…" : "🗑 Очистить чат"}
        </button>
      </div>
      <ul className="vip-list">
        {thread.map((m) => (
          <li key={m.id} className="vip-row chat-thread-row">
            <span style={{ color: m.from_guest ? chatColorFor(selectedGuestId) : "#ffb020", fontWeight: 700 }}>{m.from_guest ? "Гость" : "Вы"}:</span>
            {m.service_name && <span className="chat-thread-row__category">Категория: {m.service_name}</span>}
            {m.image_data_url && (
              <ZoomableImage src={m.image_data_url} alt="Скриншот от гостя" className="chat-thread-row__image" />
            )}
            {m.message_text && <span>{m.message_text}</span>}
            <button
              type="button"
              className="btn-link btn-link--danger chat-thread-row__delete"
              disabled={deletingId === m.id}
              onClick={() => handleDeleteMessage(m.id)}
            >
              {deletingId === m.id ? "Удаляем…" : "✕ Удалить"}
            </button>
          </li>
        ))}
      </ul>
      {sendError && <div className="banner banner--error">{sendError}</div>}
      {/* ИЗМЕНЕНО (запрос пользователя 2026-10-01, "поле ввода длиннее,
      кнопка меньше") — раньше здесь переиспользовались .vip-row__actions/
      .vip-amount-input, которые другие места (пополнение баланса VIP,
      кэшбэк) используют с узким полем под несколько кнопок рядом. Для
      ответа гостю это неудобно — сделан отдельный класс-модификатор
      chat-reply-row/chat-reply-input/chat-reply-send, не трогающий те
      другие места. */}
      <div className="vip-row__actions chat-reply-row">
        <input
          className="vip-amount-input chat-reply-input"
          type="text"
          placeholder="Ответ гостю…"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="button" className="btn btn--accent chat-reply-send" disabled={sending || !draft.trim()} onClick={handleSend}>
          Отправить
        </button>
      </div>
    </section>
  );
}

function VipRequestsPanel({ token, clubId, socket }) {
  const guestNames = useGuestNames(token, clubId);
  // ДОБАВЛЕНО (2026-10-01, запрос пользователя "кнопка Сообщения,
  // собирающая все обращения") — вынесено из VipPanel в отдельную панель,
  // чтобы показывать вместе со всеми остальными обращениями гостей на
  // экране "Сообщения", а не прятать внутри вкладки VIP. Тот же паттерн
  // списка + сокет-событий, что и OrderChangeRequestsPanel выше.
  const [pending, setPending] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busyKey, setBusyKey] = useState(null);

  async function reload() {
    try {
      const data = await api.listVipRequests(token, clubId, "pending");
      setPending(data);
    } catch {
      // Тихо — как и в OrderChangeRequestsPanel выше.
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId]);

  useEffect(() => {
    if (!socket) return undefined;
    const onCreated = (vipRequest) => {
      setPending((prev) => {
        const list = prev || [];
        return list.some((r) => r.id === vipRequest.id) ? list : [...list, vipRequest];
      });
    };
    socket.on("vip_request_created", onCreated);
    return () => {
      socket.off("vip_request_created", onCreated);
    };
  }, [socket]);

  async function handleApprove(requestId) {
    setBusyKey(requestId);
    setActionError(null);
    try {
      await api.approveVipRequest(token, requestId);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleReject(requestId) {
    setBusyKey(requestId);
    setActionError(null);
    try {
      await api.rejectVipRequest(token, requestId);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  if (!pending || pending.length === 0) return null;

  return (
    <section className="order-change-requests-panel">
      <h2>⭐ Заявки на VIP ({pending.length})</h2>
      {actionError && <div className="banner banner--error">{actionError}</div>}
      <ul className="vip-list">
        {pending.map((r) => (
          <li key={r.id} className="vip-row">
            <span>Стол {tableLabel(r.table_no)} · гость {guestLabel(guestNames, r.telegram_user_id)}</span>
            <span className="vip-row__actions">
              <button
                type="button" className="btn btn--accent" disabled={busyKey === r.id}
                onClick={() => handleApprove(r.id)}
              >
                Одобрить
              </button>
              <button
                type="button" className="btn btn--reject" disabled={busyKey === r.id}
                onClick={() => handleReject(r.id)}
              >
                Отклонить
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function VipTopupRequestsPanel({ token, clubId, socket }) {
  const guestNames = useGuestNames(token, clubId);
  // ДОБАВЛЕНО (2026-10-01) — та же логика, что раньше жила внутри
  // VipPanel ("Запросы на пополнение баланса"), вынесена сюда по той же
  // причине, что и VipRequestsPanel выше.
  const [pending, setPending] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busyKey, setBusyKey] = useState(null);

  async function reload() {
    try {
      const data = await api.listVipTopupRequests(token, clubId);
      setPending(data);
    } catch {
      // Тихо — как и в остальных панелях списка заявок.
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId]);

  useEffect(() => {
    if (!socket) return undefined;
    const onCreated = (topupRequest) => {
      setPending((prev) => {
        const list = prev || [];
        return list.some((r) => r.id === topupRequest.id) ? list : [...list, topupRequest];
      });
    };
    const onDecided = (topupRequest) => {
      setPending((prev) => (prev || []).filter((r) => r.id !== topupRequest.id));
    };
    socket.on("vip_topup_request_created", onCreated);
    socket.on("vip_topup_request_decided", onDecided);
    return () => {
      socket.off("vip_topup_request_created", onCreated);
      socket.off("vip_topup_request_decided", onDecided);
    };
  }, [socket]);

  async function handleResolve(requestId) {
    setBusyKey(requestId);
    setActionError(null);
    try {
      await api.resolveVipTopupRequest(token, requestId);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  if (!pending || pending.length === 0) return null;

  return (
    <section className="order-change-requests-panel">
      <h2>💰 Запросы на пополнение баланса ({pending.length})</h2>
      {actionError && <div className="banner banner--error">{actionError}</div>}
      <ul className="vip-list">
        {pending.map((r) => (
          <li key={r.id} className="vip-row">
            <span>Гость {guestLabel(guestNames, r.guest_id)}</span>
            <span className="vip-row__actions">
              <button
                type="button" className="btn btn--accent" disabled={busyKey === r.id}
                onClick={() => handleResolve(r.id)}
              >
                Обработано
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ДОБАВЛЕНО (2026-10-04, запрос пользователя "бот и приложение — два
// отдельных инструмента, что в боте то и в приложении, во вкладку VIP надо
// добавить то, что есть в боте") — перенос handlers/kj.py::
// vip_description_edit старого бота: KJ сам пишет текст про преимущества
// VIP своего клуба, гость видит его в Guest App на вкладке VIP поверх
// фиксированного списка (пополнение/кешбек/повтор песен), см.
// guest-app App.jsx::VipPanel и backend/routes/kj.py::get_vip_settings/
// update_vip_settings. По образцу TableSettingsPanel выше — одна форма,
// одна кнопка "Сохранить", пустое поле = ничего не добавлено.
function VipDescriptionPanel({ token, clubId }) {
  const [draft, setDraft] = useState("");
  const [loadError, setLoadError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  async function reload() {
    try {
      const data = await api.getVipSettings(token, clubId);
      setDraft(data.vip_description || "");
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : String(err));
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId]);

  async function handleSave(event) {
    event.preventDefault();
    setBusy(true);
    setActionError(null);
    setSaved(false);
    try {
      const data = await api.updateVipSettings(token, clubId, draft);
      setDraft(data.vip_description || "");
      setSaved(true);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (loadError) return <div className="banner banner--error">{loadError}</div>;

  return (
    <section className="vip-description-panel">
      <h2>Описание VIP для гостей</h2>
      <p className="empty-hint">
        Этот текст увидит гость на кнопке «Стать VIP» — над стандартным списком (пополнение баланса,
        кешбек, повтор любимых песен). Оставьте поле пустым, если ничего добавлять не нужно.
      </p>
      {actionError && <div className="banner banner--error">{actionError}</div>}
      <form className="vip-description-form" onSubmit={handleSave}>
        <textarea
          rows={4}
          placeholder="Например: именинникам — бесплатный коктейль"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setSaved(false);
          }}
          disabled={busy}
        />
        <button type="submit" className="btn btn--accent" disabled={busy}>
          {busy ? "Сохраняем…" : "Сохранить"}
        </button>
      </form>
      {saved && <p className="empty-hint">Сохранено.</p>}
    </section>
  );
}

// ДОБАВЛЕНО (2026-10-18, запрос пользователя): плашка "Внимание" перед первым заказом гостя — вкл/выкл и текст.
function FirstOrderBannerPanel({ token, clubId }) {
  const [enabled, setEnabled] = useState(true);
  const [draft, setDraft] = useState("");
  const [loadError, setLoadError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api
      .getVipSettings(token, clubId)
      .then((data) => {
        setEnabled(data.first_order_banner_enabled !== false);
        setDraft(data.first_order_banner_text || "");
        setLoadError(null);
      })
      .catch((err) => setLoadError(err instanceof ApiError ? err.message : String(err)));
  }, [token, clubId]);

  async function save(nextEnabled, nextText) {
    setBusy(true);
    setActionError(null);
    setSaved(false);
    try {
      const data = await api.updateFirstOrderBanner(token, clubId, {
        first_order_banner_enabled: nextEnabled,
        first_order_banner_text: nextText,
      });
      setEnabled(data.first_order_banner_enabled !== false);
      setDraft(data.first_order_banner_text || "");
      setSaved(true);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (loadError) return <div className="banner banner--error">{loadError}</div>;

  return (
    <section className="vip-description-panel">
      <h2>Плашка «Внимание» перед первым заказом</h2>
      <p className="empty-hint">Гость увидит её один раз, перед первым заказом. Выключите переключатель, чтобы плашка не показывалась.</p>
      {actionError && <div className="banner banner--error">{actionError}</div>}
      <label className="empty-hint">
        <input type="checkbox" checked={enabled} disabled={busy} onChange={(e) => save(e.target.checked, draft)} /> Показывать плашку
      </label>
      <form
        className="vip-description-form"
        onSubmit={(e) => {
          e.preventDefault();
          save(enabled, draft);
        }}
      >
        <textarea
          rows={5}
          placeholder="Текст плашки"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setSaved(false);
          }}
          disabled={busy}
        />
        <button type="submit" className="btn btn--accent" disabled={busy}>
          {busy ? "Сохраняем…" : "Сохранить текст"}
        </button>
      </form>
      {saved && <p className="empty-hint">Сохранено.</p>}
    </section>
  );
}

function VipPanel({ token, clubId }) {
  const [clients, setClients] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busyKey, setBusyKey] = useState(null);
  const [amountDrafts, setAmountDrafts] = useState({});
  const [cashbackDrafts, setCashbackDrafts] = useState({});
  // Фото клиента (запрос пользователя 2026-10-01, "возможность должна
  // быть, но по желанию") — guestId того ряда, для которого сейчас идёт
  // загрузка, просто чтобы показать "Загружаем…" только на нужной кнопке.
  const [photoBusyId, setPhotoBusyId] = useState(null);

  async function reload() {
    try {
      const clientsData = await api.listVipClients(token, clubId);
      setClients(clientsData);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : String(err));
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId]);

  async function handleTopup(vipClientId) {
    const amount = Number(amountDrafts[vipClientId]);
    if (!amount || amount <= 0) return;
    setBusyKey(`amt-${vipClientId}`);
    setActionError(null);
    try {
      await api.topupVipBalance(token, vipClientId, amount);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDebit(vipClientId) {
    const amount = Number(amountDrafts[vipClientId]);
    if (!amount || amount <= 0) return;
    setBusyKey(`amt-${vipClientId}`);
    setActionError(null);
    try {
      await api.debitVipBalance(token, vipClientId, amount);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSetBalance(vipClientId) {
    const amount = Number(amountDrafts[vipClientId]);
    if (!Number.isFinite(amount) || amount < 0) return;
    setBusyKey(`amt-${vipClientId}`);
    setActionError(null);
    try {
      await api.setVipBalance(token, vipClientId, amount);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  // ДОБАВЛЕНО (2026-09-29, запрос пользователя "нужна кнопка обнулить
  // баланс или сбросить баланс") — раньше обнулить баланс можно было,
  // только вписав 0 в поле "Сумма" и нажав "Установить"; теперь то же
  // самое действие одним нажатием, без поля ввода. Использует тот же
  // серверный вызов setVipBalance(...,0), что и "Установить" = 0 — то же
  // самое действие, просто без ручного набора нуля.
  async function handleZeroBalance(vipClientId) {
    setBusyKey(`zero-${vipClientId}`);
    setActionError(null);
    try {
      await api.setVipBalance(token, vipClientId, 0);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleUpdateCashback(vipClientId) {
    const value = Number(cashbackDrafts[vipClientId]);
    if (!Number.isFinite(value) || value < 0 || value > 100) return;
    setBusyKey(`cb-${vipClientId}`);
    setActionError(null);
    try {
      await api.updateVipCashback(token, vipClientId, value);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  // ДОБАВЛЕНО (2026-09-23, запрос пользователя "нужно иметь возможность
  // блокировать вип") — раньше заблокировать VIP-гостя можно было, только
  // предварительно найдя его во вкладке "Гости" и открыв его карточку; сам
  // эндпоинт (POST /guests/<id>/block|unblock) уже существовал и не
  // менялся, здесь просто прямой доступ к нему из вкладки VIP.
  async function handleToggleBlock(client) {
    const key = `block-${client.id}`;
    setBusyKey(key);
    setActionError(null);
    try {
      if (client.is_blocked) {
        await api.unblockGuest(token, client.telegram_user_id);
      } else {
        await api.blockGuest(token, client.telegram_user_id);
      }
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  // ДОБАВЛЕНО (2026-09-23, запрос пользователя "нет кнопки удалить. это
  // означает перевести его в простые") — см. docstring
  // vip_service.remove_vip_client про то, почему это удаление строки
  // VipClient, а не отдельный флаг. ИЗМЕНЕНО (2026-09-29, решение
  // пользователя): перевод в простые теперь разрешён и с ненулевым
  // балансом — старая проверка VIP_BALANCE_NOT_ZERO (требовавшая сначала
  // обнулить баланс) убрана на сервере, поэтому упоминание "обнулите перед
  // понижением" ниже больше не актуально как обязательное условие.
  async function handleRemove(vipClientId) {
    setBusyKey(`remove-${vipClientId}`);
    setActionError(null);
    try {
      await api.removeVipClient(token, vipClientId);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleUploadPhoto(guestId, file) {
    setPhotoBusyId(guestId);
    setActionError(null);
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
      await api.setGuestPhoto(token, guestId, resized);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setPhotoBusyId(null);
    }
  }

  if (loadError) return <div className="banner banner--error">{loadError}</div>;
  if (!clients) return <p className="empty-hint">Загрузка…</p>;

  return (
    <div className="vip-panel">
      <VipDescriptionPanel token={token} clubId={clubId} />

      {actionError && <div className="banner banner--error">{actionError}</div>}

      <section>
        <h2>VIP-клиенты ({clients.length})</h2>
        {clients.length === 0 && <p className="empty-hint">VIP-клиентов пока нет.</p>}
        <ul className="vip-list">
          {clients.map((c) => (
            <li key={c.id} className="vip-row vip-row--client">
              <div className="vip-row__identity">
                {c.photo_data_url ? (
                  <img src={c.photo_data_url} alt="" className="vip-row__photo" />
                ) : (
                  <span className="vip-row__photo vip-row__photo--placeholder">👤</span>
                )}
                <span>
                  {c.display_name || `Гость #${c.telegram_user_id}`} · баланс <strong>{c.balance} MDL</strong>
                  {c.is_blocked && <span className="guest-type-badge guest-type-badge--blocked"> 🚫 Заблокирован</span>}
                </span>
              </div>
              <div className="vip-row__actions">
                <input
                  className="vip-amount-input"
                  type="number"
                  placeholder="Сумма"
                  value={amountDrafts[c.id] ?? ""}
                  onChange={(e) => setAmountDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))}
                />
                <button type="button" className="btn-link" disabled={busyKey === `amt-${c.id}`} onClick={() => handleTopup(c.id)}>
                  ➕ Начислить
                </button>
                <button type="button" className="btn-link" disabled={busyKey === `amt-${c.id}`} onClick={() => handleDebit(c.id)}>
                  ➖ Списать
                </button>
                <button type="button" className="btn-link" disabled={busyKey === `amt-${c.id}`} onClick={() => handleSetBalance(c.id)}>
                  🔄 Установить
                </button>
                <button type="button" className="btn-link" disabled={busyKey === `zero-${c.id}`} onClick={() => handleZeroBalance(c.id)}>
                  0️⃣ Обнулить баланс
                </button>
                {/* Фото клиента необязательное (запрос пользователя
                2026-10-01) — обычная label-обёртка над скрытым input,
                чтобы не городить отдельный модальный выбор файла. */}
                <label className="btn-link vip-photo-upload">
                  {photoBusyId === c.telegram_user_id ? "Загружаем…" : "📷 Фото"}
                  <input
                    type="file"
                    accept="image/*"
                    disabled={photoBusyId === c.telegram_user_id}
                    onChange={(e) => {
                      const file = e.target.files[0];
                      e.target.value = "";
                      if (file) handleUploadPhoto(c.telegram_user_id, file);
                    }}
                  />
                </label>
              </div>
              <div className="vip-row__actions">
                <input
                  className="vip-amount-input"
                  type="number"
                  placeholder="Кэшбэк %"
                  value={cashbackDrafts[c.id] ?? c.cashback_percent}
                  onChange={(e) => setCashbackDrafts((prev) => ({ ...prev, [c.id]: e.target.value }))}
                />
                <button type="button" className="btn-link" disabled={busyKey === `cb-${c.id}`} onClick={() => handleUpdateCashback(c.id)}>
                  Сохранить кэшбэк
                </button>
              </div>
              {/* ДОБАВЛЕНО (2026-09-23, запрос пользователя): блокировка и
              перевод обратно в простые — раньше во вкладке VIP не было ни
              того, ни другого. */}
              <div className="vip-row__actions">
                <button
                  type="button" className="btn btn--reject" disabled={busyKey === `block-${c.id}`}
                  onClick={() => handleToggleBlock(c)}
                >
                  {c.is_blocked ? "Разблокировать" : "🚫 Заблокировать"}
                </button>
                <button
                  type="button" className="btn btn--reject" disabled={busyKey === `remove-${c.id}`}
                  onClick={() => handleRemove(c.id)}
                  title="Перевести обратно в простые"
                >
                  {busyKey === `remove-${c.id}` ? "Переводим…" : "🗑 Удалить (в простые)"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

// Цвета категорий по умолчанию (запрос пользователя 2026-10-20): пока ведущий сам не выбрал цвет.
const CATEGORY_DEFAULT_COLORS = { "Караоке 35": "#2563eb", "Интернет 100": "#16a34a", "Крези": "#dc2626" };
const CATEGORY_PALETTE = ["#f59e0b", "#a855f7", "#0891b2", "#db2777", "#65a30d", "#ea580c"];
function defaultCategoryColor(category) {
  if (category.color) return category.color;
  if (CATEGORY_DEFAULT_COLORS[category.name]) return CATEGORY_DEFAULT_COLORS[category.name];
  return CATEGORY_PALETTE[(Number(category.id) || 0) % CATEGORY_PALETTE.length];
}

function CategoriesPanel({ token, clubId }) {
  const [categories, setCategories] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busyKey, setBusyKey] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [newDraft, setNewDraft] = useState({ name: "", description: "", price: "", isFree: false, section: "main" });
  // Переключатель "Вкл / Выкл" у каждой категории: выключенная не показывается гостям.
  async function handleToggleEnabled(category, checked) {
    setBusyKey(`enabled-${category.id}`);
    setActionError(null);
    try {
      await api.updateCategory(token, clubId, category.id, { is_enabled: checked });
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function reload() {
    try {
      const data = await api.listCategories(token, clubId);
      setCategories(data);
      setDrafts({});
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : String(err));
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId]);

  function draftFor(category) {
    return (
      drafts[category.id] || {
        name: category.name,
        description: category.description || "",
        price: String(category.price),
        isFree: category.is_free,
      }
    );
  }

  function updateDraft(categoryId, category, patch) {
    setDrafts((prev) => {
      const base =
        prev[categoryId] || {
          name: category.name,
          description: category.description || "",
          price: String(category.price),
          isFree: category.is_free,
        };
      return { ...prev, [categoryId]: { ...base, ...patch } };
    });
  }

  async function handleSave(category) {
    const draft = draftFor(category);
    setBusyKey(`save-${category.id}`);
    setActionError(null);
    try {
      await api.updateCategory(token, clubId, category.id, {
        name: draft.name,
        description: draft.description,
        price: draft.price,
        is_free: draft.isFree,
      });
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleDelete(categoryId) {
    setBusyKey(`del-${categoryId}`);
    setActionError(null);
    try {
      await api.deleteCategory(token, clubId, categoryId);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleTempHidden(category, checked) {
    setBusyKey(`hide-${category.id}`);
    setActionError(null);
    try {
      await api.updateCategory(token, clubId, category.id, { temp_hidden: checked });
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleChangeColor(category, color) {
    setBusyKey("color-" + category.id);
    setActionError(null);
    try {
      await api.updateCategory(token, clubId, category.id, { color });
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleChangeLinkDefault(category) {
    setBusyKey("link-" + category.id);
    setActionError(null);
    try {
      await api.updateCategory(token, clubId, category.id, { link_default: true });
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleChangeSection(category, section) {
    setBusyKey("section-" + category.id);
    setActionError(null);
    try {
      await api.updateCategory(token, clubId, category.id, { section });
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCreate(event) {
    event.preventDefault();
    if (!newDraft.name.trim() || newDraft.price === "") return;
    setBusyKey("create");
    setActionError(null);
    try {
      await api.createCategory(token, clubId, {
        name: newDraft.name.trim(),
        description: newDraft.description.trim(),
        price: newDraft.price,
        isFree: newDraft.isFree,
        section: newDraft.section,
      });
      setNewDraft({ name: "", description: "", price: "", isFree: false, section: "main" });
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  // KJ-02 "Бесплатный вечер" — по решению пользователя реализовано здесь же,
  // одной кнопкой поверх уже существующих галочек "бесплатно" у каждой
  // категории (is_free, KJ-07): "Выбрать все" одним действием проставляет
  // (или снимает) is_free сразу всем категориям клуба — так роль 2 включает
  // "весь вечер бесплатно" и выключает обратно, без отдельного клубного
  // переключателя.
  const allFree = categories != null && categories.length > 0 && categories.every((c) => c.is_free);

  async function handleToggleAllFree(checked) {
    setBusyKey("free-evening");
    setActionError(null);
    try {
      await Promise.all(
        categories
          .filter((c) => c.is_free !== checked)
          .map((c) => api.updateCategory(token, clubId, c.id, { is_free: checked }))
      );
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  if (loadError) return <div className="banner banner--error">{loadError}</div>;
  if (!categories) return <p className="empty-hint">Загрузка…</p>;

  return (
    <div className="categories-panel">
      {actionError && <div className="banner banner--error">{actionError}</div>}

      <section className="free-evening-banner">
        <h2>🎉 Бесплатный вечер</h2>
        <label className="category-row__free">
          <input
            type="checkbox"
            checked={allFree}
            disabled={busyKey === "free-evening"}
            onChange={(e) => handleToggleAllFree(e.target.checked)}
          />
          {busyKey === "free-evening" ? "Применяем…" : "Выбрать все — сделать все категории бесплатными"}
        </label>
      </section>

      {[["main", "Основные категории"], ["extra", "Дополнительные категории"]].map(([sectionKey, sectionTitle]) => {
        const sectionCats = categories.filter((c) => (c.section || "main") === sectionKey);
        return (
      <section key={sectionKey}>
        <h2>{sectionTitle} ({sectionCats.length})</h2>
        <ul className="categories-list">
          {sectionCats.map((category) => {
            const draft = draftFor(category);
            const saving = busyKey === `save-${category.id}`;
            const deleting = busyKey === `del-${category.id}`;
            return (
              <li key={category.id} className="category-row">
                <input
                  className="category-row__name"
                  type="text"
                  value={draft.name}
                  onChange={(e) => updateDraft(category.id, category, { name: e.target.value })}
                  disabled={saving || deleting}
                />
                <input
                  className="category-row__description"
                  type="text"
                  placeholder="Описание"
                  value={draft.description}
                  onChange={(e) => updateDraft(category.id, category, { description: e.target.value })}
                  disabled={saving || deleting}
                />
                <input
                  className="category-row__price"
                  type="number"
                  min="0"
                  value={draft.price}
                  onChange={(e) => updateDraft(category.id, category, { price: e.target.value })}
                  disabled={saving || deleting}
                />
                <label className="category-row__free">
                  <input
                    type="checkbox"
                    checked={draft.isFree}
                    onChange={(e) => updateDraft(category.id, category, { isFree: e.target.checked })}
                    disabled={saving || deleting}
                  />
                  Бесплатно
                </label>
                <label
                  className="category-row__free"
                  title="Пока галочка стоит, гости не видят эту категорию. Сбрасывается при закрытии вечера."
                >
                  <input
                    type="checkbox"
                    checked={!!category.temp_hidden}
                    onChange={(e) => handleToggleTempHidden(category, e.target.checked)}
                    disabled={saving || deleting || busyKey === `hide-${category.id}`}
                  />
                  Временно убрать
                </label>
                <label className="category-row__free" title="Выключенная категория не показывается гостям">
                  <input
                    type="checkbox"
                    checked={category.is_enabled !== false}
                    onChange={(e) => handleToggleEnabled(category, e.target.checked)}
                    disabled={saving || deleting || busyKey === `enabled-${category.id}`}
                  />
                  {category.is_enabled !== false ? "Вкл" : "Выкл"}
                </label>
                <label className="category-row__color" title="Цвет текста категории в очереди и у гостя">
                  <input
                    type="color"
                    value={defaultCategoryColor(category)}
                    onChange={(e) => handleChangeColor(category, e.target.value)}
                    disabled={saving || deleting || busyKey === "color-" + category.id}
                  />
                  Цвет
                </label>
                <label className="category-row__free" title="Эта категория подставляется, когда гость заказывает песню по ссылке. Только одна на клуб.">
                  <input
                    type="radio"
                    name="link-default-category"
                    checked={!!category.link_default}
                    onChange={() => handleChangeLinkDefault(category)}
                    disabled={saving || deleting || busyKey === "link-" + category.id}
                  />
                  Для заказов по ссылке
                </label>
                <label className="category-row__free" title="Отсек, в котором категория показывается гостю">
                  <select
                    value={category.section || "main"}
                    onChange={(e) => handleChangeSection(category, e.target.value)}
                    disabled={saving || deleting || busyKey === "section-" + category.id}
                  >
                    <option value="main">Основная</option>
                    <option value="extra">Дополнительная</option>
                  </select>
                </label>
                <div className="category-row__actions">
                  <button
                    type="button" className="btn-link" disabled={saving || deleting}
                    onClick={() => handleSave(category)}
                  >
                    {saving ? "Сохраняем…" : "💾 Сохранить"}
                  </button>
                  <button
                    type="button" className="btn btn--reject" disabled={saving || deleting}
                    onClick={() => handleDelete(category.id)}
                  >
                    {deleting ? "Удаляем…" : "🗑 Удалить"}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      </section>
        );
      })}

      <section>
        <h2>Добавить категорию</h2>
        <form className="category-add-form" onSubmit={handleCreate}>
          <select
            value={newDraft.section}
            onChange={(e) => setNewDraft((prev) => ({ ...prev, section: e.target.value }))}
            disabled={busyKey === "create"}
          >
            <option value="main">Основная</option>
            <option value="extra">Дополнительная</option>
          </select>
          <input
            type="text"
            placeholder="Название"
            value={newDraft.name}
            onChange={(e) => setNewDraft((prev) => ({ ...prev, name: e.target.value }))}
            disabled={busyKey === "create"}
          />
          <input
            type="text"
            placeholder="Описание (необязательно)"
            value={newDraft.description}
            onChange={(e) => setNewDraft((prev) => ({ ...prev, description: e.target.value }))}
            disabled={busyKey === "create"}
          />
          <input
            type="number"
            min="0"
            placeholder="Цена"
            value={newDraft.price}
            onChange={(e) => setNewDraft((prev) => ({ ...prev, price: e.target.value }))}
            disabled={busyKey === "create"}
          />
          <label className="category-row__free">
            <input
              type="checkbox"
              checked={newDraft.isFree}
              onChange={(e) => setNewDraft((prev) => ({ ...prev, isFree: e.target.checked }))}
              disabled={busyKey === "create"}
            />
            Бесплатно
          </label>
          <button
            type="submit" className="btn btn--accent"
            disabled={busyKey === "create" || !newDraft.name.trim() || newDraft.price === ""}
          >
            {busyKey === "create" ? "Добавляем…" : "➕ Добавить категорию"}
          </button>
        </form>
      </section>
    </div>
  );
}

// Настройки столов (доп. ТЗ "KJ Pro", KJ-04) — в старом боте это была
// настройка самого KJ (handlers/kj.py: tables_count_edit/
// tables_settings_save), не админа: у каждого клуба своё количество
// столов. Здесь тот же смысл — одно число, пустое значение (null) означает
// "не ограничено" (пока KJ явно не задал число, как было по умолчанию и в
// старом боте до первой настройки).
//
// 2026-09-17, запрос пользователя: рядом со столами появилось второе поле —
// сколько песен от одного стола может стоять в очереди одновременно.
// Оба поля сохраняются вместе, одной кнопкой (см. handleSave ниже) —
// это подстраховка от рассинхронизации бэкенда и фронтенда при раздельном
// деплое (backend/routes/kj.py::update_table_settings меняет только те
// ключи, что реально пришли в запросе, но раз оба поля тут в одной форме,
// они и уходят вместе одним PUT).
// ДОБАВЛЕНО (2026-09-24, запрос пользователя "нужно добавить варианты
// очереди"): значения того же поля Club.queue_mode, что и на бэкенде (см.
// services/table_board_service.py::QUEUE_MODE_MANUAL/QUEUE_MODE_SEQUENTIAL) —
// подписи для быстрого тумблера на вкладке "Столы". Режим меняет только
// отображение (порядок/номер на карточках KJ и номер очереди у гостя), а
// не саму механику постановки песни — KJ по-прежнему сам вручную ставит
// песню в VirtualDJ/"Добавить песню", когда сочтёт нужным.
const QUEUE_MODE_OPTIONS = [
  { value: "manual", label: "Как решает диджей", hint: "Порядок ведёт сам KJ, номера очереди не показываются" },
  { value: "sequential", label: "Последовательно", hint: "Круговой обход столов по номерам, CRAZY — всегда первой" },
];

// ДОБАВЛЕНО (2026-10, запрос пользователя): автозакрытие столов в заданное
// время по часам этого компьютера.
// ДОБАВЛЕНО (2026-10-13, запрос пользователя): доп. столы между обычными —
// "полная посадка, вынесли 2 доп. стола, их надо вставить в очередь".
// Блок "Дополнительные столы" внутри "Настроек столов": "Вставить между
// столом 7 и 8" + название (Vip) -> стол "7/1 (Vip)", следующий — "7/2".
// В круге очереди идут сразу после своего стола. Постоянные, пока KJ не удалит.
function ExtraTablesBlock({ token, clubId, tableCount }) {
  const [items, setItems] = useState([]);
  const [afterTable, setAfterTable] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function reload() {
    try {
      setItems(await api.listExtraTables(token, clubId));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, clubId]);

  const after = Number(afterTable);
  const afterValid = afterTable !== "" && Number.isInteger(after) && after >= 1 && (!tableCount || after <= tableCount);
  const nextTable = afterValid ? (tableCount && after >= tableCount ? 1 : after + 1) : "";
  const nextSub = afterValid ? items.filter((i) => i.after_table === after).length + 1 : null;
  const preview = afterValid ? `${after}/${nextSub}${name.trim() ? ` (${name.trim()})` : ""}` : "";

  async function handleAdd() {
    if (!afterValid) {
      setError(tableCount ? `Укажите стол от 1 до ${tableCount}` : "Укажите номер стола");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.createExtraTable(token, clubId, after, name.trim() || null);
      setAfterTable("");
      setName("");
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(item) {
    if (!window.confirm(`Удалить доп. стол ${item.title}?`)) return;
    setBusy(true);
    setError(null);
    try {
      await api.deleteExtraTable(token, clubId, item.table_no);
      await reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="extra-tables-block">
      <h3>Дополнительные столы</h3>
      <p className="empty-hint">
        Вынесли ещё стол — вставьте его между двумя столами. В очереди он пойдёт ровно на этом месте, гости выбирают его
        кнопкой при входе.
      </p>
      {error && <div className="banner banner--error">{error}</div>}
      <div className="table-settings-form">
        <label className="table-settings-field">
          <span>Вставить между столом</span>
          <input
            type="number"
            min="1"
            placeholder="7"
            value={afterTable}
            disabled={busy}
            onChange={(e) => setAfterTable(e.target.value)}
          />
        </label>
        <label className="table-settings-field">
          <span>и столом</span>
          <input type="number" placeholder="8" value={nextTable} readOnly disabled />
        </label>
        <label className="table-settings-field">
          <span>Название (необязательно)</span>
          <input
            type="text"
            maxLength={40}
            placeholder="Vip"
            value={name}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="table-settings-actions">
          <button type="button" className="btn btn--accent" disabled={busy || !afterValid} onClick={handleAdd}>
            ➕ Вставить стол{preview ? ` ${preview}` : ""}
          </button>
        </div>
      </div>
      {items.length > 0 && (
        <ul className="extra-tables-list">
          {items.map((item) => (
            <li key={item.table_no} className="extra-tables-list__row">
              <span>Стол {item.title}</span>
              <button type="button" className="btn-link" disabled={busy} onClick={() => handleDelete(item)}>
                🗑 Удалить
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ДОБАВЛЕНО (2026-12-07): не закрывать вечер, пока есть песни без категории (настройка клуба). По умолчанию включено.
function CloseGuardPanel({ token, clubId }) {
  const [block, setBlock] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    api.getCloseGuard(token, clubId).then((r) => setBlock(r.block_uncategorized)).catch(() => {});
  }, [token, clubId]);
  async function toggle() {
    const next = !block;
    setBlock(next);
    setError(null);
    try {
      const r = await api.setCloseGuard(token, clubId, next);
      setBlock(r.block_uncategorized);
    } catch (err) {
      setBlock(!next);
      setError(err instanceof ApiError ? err.message : String(err));
    }
  }
  return (
    <section>
      <h2>Закрытие вечера</h2>
      <label className="stats-date">
        <input type="checkbox" checked={block !== false} disabled={block === null} onChange={toggle} />{" "}
        Не закрывать вечер, пока есть песни без категории
      </label>
      {error && <div className="banner banner--error">{error}</div>}
    </section>
  );
}

function AutoClosePanel({ token }) {
  const [enabled, setEnabled] = useState(false);
  const [time, setTime] = useState("07:00");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.getAutoClose(token)
      .then((data) => {
        setEnabled(Boolean(data?.enabled));
        setTime(data?.time || "07:00");
        setLoaded(true);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : String(err)));
  }, [token]);

  async function save(nextEnabled, nextTime) {
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const data = await api.setAutoClose(token, nextEnabled, nextTime);
      setEnabled(Boolean(data?.enabled));
      setTime(data?.time || nextTime);
      setSaved(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="table-settings-panel">
      <section>
        <h2>Автозакрытие столов: {!loaded ? "…" : enabled ? "Вкл" : "Откл"}</h2>
        <p className="empty-hint">
          В указанное время все столы закроются сами — так же, как кнопкой «Закрыть все столы». Время — по часам этого
          компьютера. Если в последние 30 минут в клубе ещё заказывали или пели, закрытие подождёт, пока станет тихо.
        </p>
        {error && <div className="banner banner--error">{error}</div>}
        {/* Выровнено как "Настройки столов" выше (запрос пользователя 2026-10-09). */}
        <div className="table-settings-form">
          <label className="table-settings-field">
            <span>Время закрытия</span>
            <input type="time" value={time} disabled={!loaded || busy} onChange={(e) => setTime(e.target.value)} />
          </label>
          <div className="table-settings-actions">
            <button type="button" className="btn btn--accent" disabled={!loaded || busy || !time} onClick={() => save(enabled, time)}>
              Сохранить время
            </button>
            <button type="button" className="btn" disabled={!loaded || busy || !time} onClick={() => save(!enabled, time)}>
              {enabled ? "Отключить" : "Включить"}
            </button>
          </div>
        </div>
        {saved && <p className="empty-hint">Сохранено.</p>}
      </section>
    </div>
  );
}

function TableSettingsPanel({ token, clubId }) {
  const [tableCountDraft, setTableCountDraft] = useState("");
  const [songsPerTableDraft, setSongsPerTableDraft] = useState("");
  const [crazyAfterDraft, setCrazyAfterDraft] = useState("");
  const [queueMode, setQueueMode] = useState("manual");
  const [queueModeBusy, setQueueModeBusy] = useState(false);
  const [queueModeError, setQueueModeError] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  async function reload() {
    try {
      const data = await api.getTableSettings(token, clubId);
      setTableCountDraft(data.table_count == null ? "" : String(data.table_count));
      setSongsPerTableDraft(data.songs_per_table == null ? "" : String(data.songs_per_table));
      setCrazyAfterDraft(data.crazy_after_queue == null ? "" : String(data.crazy_after_queue));
      setQueueMode(data.queue_mode || "manual");
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : String(err));
    }
  }

  // Быстрый тумблер (запрос пользователя: "Быстрый тумблер на вкладке
  // Столы") — сохраняется сразу по клику, отдельно от формы
  // table_count/songs_per_table ниже и её кнопки "Сохранить"; шлёт только
  // { queue_mode }, не трогая остальные настройки (патч-семантика бэкенда,
  // см. api.js::updateTableSettings).
  async function handleQueueModeChange(nextMode) {
    if (nextMode === queueMode) return;
    const previous = queueMode;
    setQueueMode(nextMode);
    setQueueModeBusy(true);
    setQueueModeError(null);
    try {
      const data = await api.updateTableSettings(token, clubId, { queue_mode: nextMode });
      setQueueMode(data.queue_mode || "manual");
    } catch (err) {
      setQueueMode(previous);
      setQueueModeError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setQueueModeBusy(false);
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId]);

  function parseDraft(draft) {
    const trimmed = draft.trim();
    if (trimmed === "") return { ok: true, value: null };
    const value = Number(trimmed);
    if (!Number.isInteger(value) || value < 1) return { ok: false, value: null };
    return { ok: true, value };
  }

  async function handleSave(event) {
    event.preventDefault();
    const tableCount = parseDraft(tableCountDraft);
    const songsPerTable = parseDraft(songsPerTableDraft);
    const crazyAfter = parseDraft(crazyAfterDraft);
    if (!tableCount.ok || !songsPerTable.ok || !crazyAfter.ok) return;

    setBusy(true);
    setActionError(null);
    setSaved(false);
    try {
      const data = await api.updateTableSettings(token, clubId, {
        table_count: tableCount.value,
        songs_per_table: songsPerTable.value,
        crazy_after_queue: crazyAfter.value,
      });
      setTableCountDraft(data.table_count == null ? "" : String(data.table_count));
      setSongsPerTableDraft(data.songs_per_table == null ? "" : String(data.songs_per_table));
      setCrazyAfterDraft(data.crazy_after_queue == null ? "" : String(data.crazy_after_queue));
      setSaved(true);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (loadError) return <div className="banner banner--error">{loadError}</div>;

  return (
    <div className="table-settings-panel">
      <section>
        <h2>Режим очереди</h2>
        <p className="empty-hint">
          Как показывать порядок исполнения на карточках столов и номер очереди у гостя. Ни один из режимов
          не мешает KJ вручную поставить любую песню в VirtualDJ в любой момент.
        </p>
        {queueModeError && <div className="banner banner--error">{queueModeError}</div>}
        <div className="queue-mode-toggle">
          {QUEUE_MODE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`queue-mode-toggle__btn ${queueMode === option.value ? "queue-mode-toggle__btn--active" : ""}`}
              disabled={queueModeBusy}
              onClick={() => handleQueueModeChange(option.value)}
              title={option.hint}
            >
              {option.label}
            </button>
          ))}
        </div>
      </section>
      <section>
        <h2>Настройки столов</h2>
        <p className="empty-hint">
          Сколько столов в клубе. Гость не сможет выбрать номер больше этого при входе, KJ — при ручном
          добавлении песни. Оставьте поле пустым, если ограничивать не нужно.
        </p>
        {actionError && <div className="banner banner--error">{actionError}</div>}
        <form className="table-settings-form" onSubmit={handleSave}>
          <label className="table-settings-field">
            <span>Столов в клубе</span>
            <input
              type="number"
              min="1"
              placeholder="Без ограничения"
              value={tableCountDraft}
              onChange={(e) => {
                setTableCountDraft(e.target.value);
                setSaved(false);
              }}
              disabled={busy}
            />
          </label>
          <label className="table-settings-field">
            <span>Песен на стол одновременно</span>
            <input
              type="number"
              min="1"
              placeholder="Не задано"
              value={songsPerTableDraft}
              onChange={(e) => {
                setSongsPerTableDraft(e.target.value);
                setSaved(false);
              }}
              disabled={busy}
            />
          </label>
          <label className="table-settings-field">
            <span>ПЛАШКА КРЕЙЗИ: после N песен в очереди</span>
            <input
              type="number"
              min="1"
              placeholder="Выключено"
              value={crazyAfterDraft}
              onChange={(e) => {
                setCrazyAfterDraft(e.target.value);
                setSaved(false);
              }}
              disabled={busy}
            />
          </label>
          <button type="submit" className="btn btn--accent" disabled={busy}>
            {busy ? "Сохраняем…" : "Сохранить"}
          </button>
        </form>
        {saved && <p className="empty-hint">Сохранено.</p>}
        <ExtraTablesBlock
          token={token}
          clubId={clubId}
          tableCount={Number(tableCountDraft) > 0 ? Number(tableCountDraft) : null}
        />
      </section>
    </div>
  );
}

// Экран "Гости" (запрос пользователя 2026-09): сортировка/фильтр гостей по
// типу VIP/Простой/Без стола, переход в карточку гостя, блокировка и
// снятие со стола (реально действующие — см. backend/auth.py::
// require_guest и models.py::GuestStatus, а не просто отметка в интерфейсе),
// статистика по вечеру/неделе/месяцу, избранные песни гостя видны в карточке.
const GUEST_TYPE_FILTERS = [
  { key: "", label: "Все" },
  { key: "vip", label: "⭐ VIP" },
  { key: "client", label: "🙂 Простой" },
  { key: "no_table", label: "🚪 Без стола" },
];

const GUEST_TYPE_BADGE = {
  vip: "⭐ VIP",
  client: "🙂 Простой",
  no_table: "🚪 Без стола",
};

// Уменьшение фото перед отправкой (до 300px по большей стороне, JPEG) —
// общая функция для VipPanel и GuestCard (карточка гостя, запрос
// пользователя 2026-10: KJ сам загружает фото гостя).
function resizeImageToDataUrl(file) {
  return new Promise((resolve, reject) => {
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
}

function GuestCard({ token, clubId, guestId, onBack, onChanged }) {
  const [guest, setGuest] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [kjNameDraft, setKjNameDraft] = useState("");
  const [nameBusy, setNameBusy] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState(null);
  const [historyError, setHistoryError] = useState(null);
  const [historyPeriod, setHistoryPeriod] = useState("week"); // today|week|month|year|custom
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  // ДОБАВЛЕНО (2026-10, запрос пользователя: "нет кнопки Написать гостю,
  // KJ должен иметь возможность связи с гостем") — переписка с этим гостем
  // прямо в его карточке; та же переписка, что и на экране "Сообщения".
  const [chatOpen, setChatOpen] = useState(false);
  const [chatMessages, setChatMessages] = useState(null);
  const [chatDraft, setChatDraft] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const [chatError, setChatError] = useState(null);
  const [favSelected, setFavSelected] = useState([]);
  const [favBusy, setFavBusy] = useState(false);

  async function reload() {
    try {
      const data = await api.getGuest(token, clubId, guestId);
      setGuest(data);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : String(err));
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guestId]);

  useEffect(() => {
    if (guest) setNameDraft(guest.display_name || "");
      if (guest) setKjNameDraft(guest.kj_name || "");
  }, [guest]);

  function toggleFavSelected(favId, checked) {
    setFavSelected((prev) => (checked ? [...prev.filter((x) => x !== favId), favId] : prev.filter((x) => x !== favId)));
  }

  async function handleQueueFavorites() {
    if (favSelected.length === 0) return;
    setFavBusy(true);
    setActionError(null);
    try {
      const res = await api.queueGuestFavorites(token, guestId, favSelected);
      if (res && res.stopped_by) {
        setActionError("Добавлено " + res.added + " из " + res.requested + (res.stopped_by === "limit" ? ": достигнут лимит активных песен. Остальные не добавлены." : ": не хватает баланса VIP. Остальные не добавлены."));
      }
      setFavSelected([]);
      await reload();
      onChanged?.();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setFavBusy(false);
    }
  }

  async function handleToggleTrusted(next) { setBusy(true); setActionError(null); try { await api.setGuestTrusted(token, guestId, next); await reload(); onChanged?.(); } catch (err) { setActionError(err instanceof ApiError ? err.message : String(err)); } finally { setBusy(false); } }   async function handleToggleBlock() {
    setBusy(true);
    setActionError(null);
    try {
      if (guest.is_blocked) {
        await api.unblockGuest(token, guestId);
      } else {
        await api.blockGuest(token, guestId);
      }
      await reload();
      onChanged?.();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveTable() {
    setBusy(true);
    setActionError(null);
    try {
      await api.removeGuestFromTable(token, guestId);
      await reload();
      onChanged?.();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  // ИЗМЕНЕНО (2026-09-29, жалоба пользователя: нажал "Закрыть стол",
  // ожидая только освободить стол, а гостя заодно молча заблокировало —
  // "Заблокировать и Закрыть Стол. Это две отдельные кнопки"): раньше
  // (с 2026-09-19) это был один клик, который убирал гостя со стола И
  // блокировал его сразу. Теперь это только освобождает стол и отклоняет
  // ещё непроигранное с него (см. guest_status_service.close_table) —
  // блокировка сюда больше не входит, "🚫 Заблокировать" ниже полностью
  // отдельная кнопка, как и было до 2026-09-19.
  async function handleCloseTable() {
    setBusy(true);
    setActionError(null);
    try {
      await api.closeGuestTable(token, guestId);
      await reload();
      onChanged?.();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function loadChat() {
    try {
      const data = await api.listChat(token, clubId, guestId);
      setChatMessages(data);
      setChatError(null);
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : String(err));
    }
  }

  useEffect(() => {
    if (chatOpen) loadChat();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatOpen, guestId]);

  async function handleSendChat() {
    const text = chatDraft.trim();
    if (!text) return;
    setChatBusy(true);
    setChatError(null);
    try {
      await api.replyChat(token, clubId, String(guestId), text);
      setChatDraft("");
      await loadChat();
    } catch (err) {
      setChatError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setChatBusy(false);
    }
  }

  async function handleSaveKjName() {
    setActionError(null);
    try {
      await api.setGuestKjName(token, clubId, guestId, kjNameDraft.trim());
      await reload();
      onChanged?.();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    }
  }

  async function handleSaveName() {
    const name = nameDraft.trim();
    if (!name) return;
    setNameBusy(true);
    setActionError(null);
    try {
      await api.renameGuest(token, guestId, name);
      await reload();
      onChanged?.();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setNameBusy(false);
    }
  }

  async function handleUploadPhoto(file) {
    setPhotoBusy(true);
    setActionError(null);
    try {
      // Тот же приём уменьшения фото перед отправкой, что и в VipPanel
      // (canvas.toDataURL("image/jpeg", 0.8)) — переиспользуем ту же логику.
      const resized = await resizeImageToDataUrl(file);
      await api.setGuestPhoto(token, guestId, resized);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setPhotoBusy(false);
    }
  }

  function periodToRange(period) {
    const now = new Date();
    const toIso = (d) => d.toISOString().slice(0, 10);
    if (period === "today") return { from: toIso(now), to: toIso(now) };
    if (period === "week") {
      const from = new Date(now); from.setDate(from.getDate() - 6);
      return { from: toIso(from), to: toIso(now) };
    }
    if (period === "month") {
      const from = new Date(now); from.setDate(from.getDate() - 29);
      return { from: toIso(from), to: toIso(now) };
    }
    if (period === "year") {
      const from = new Date(now); from.setFullYear(from.getFullYear() - 1);
      return { from: toIso(from), to: toIso(now) };
    }
    return { from: customFrom || undefined, to: customTo || undefined };
  }

  async function loadHistory() {
    setHistoryError(null);
    try {
      const range = periodToRange(historyPeriod);
      const data = await api.getGuestHistory(token, clubId, guestId, range);
      setHistory(data);
    } catch (err) {
      setHistoryError(err instanceof ApiError ? err.message : String(err));
    }
  }

  useEffect(() => {
    if (historyOpen) loadHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyOpen, historyPeriod, customFrom, customTo]);

  return (
    <div className="guest-card">
      <button type="button" className="btn-link" onClick={onBack}>← К списку гостей</button>

      {loadError && <div className="banner banner--error">{loadError}</div>}
      {!guest && !loadError && <p className="empty-hint">Загрузка…</p>}

      {guest && (
        <>
          <h2>
            {guest.display_name || `Гость #${guest.guest_id}`}{" "}
            <span className="guest-type-badge">{GUEST_TYPE_BADGE[guest.guest_type] || guest.guest_type}</span>
            {guest.is_blocked && <span className="guest-type-badge guest-type-badge--blocked">🚫 Заблокирован</span>}
          </h2>
          {/* Имя — самоназвание гостя (запрос пользователя 2026-09), ID
          показываем отдельно всегда, чтобы не терять однозначную ссылку на
          гостя, если имя выглядит неоднозначно (совпадает у двух гостей). */}
          {guest.display_name && <p className="empty-hint">ID гостя: {guest.guest_id}</p>}
          {guest.email && <p className="empty-hint">Почта: {guest.email}</p>}
          <p className="empty-hint">
            Стол: {tableLabel(guest.table_no)}
            {guest.last_song_title && (
              <> · последняя песня ({guest.last_song_sung ? "✅ спета" : "⏳ ещё не спета"}): {shortSongText(guest.last_song_title + (guest.last_artist ? " — " + guest.last_artist : ""))}</>
            )}
          </p>
          {Array.isArray(guest.orders) && guest.orders.length > 0 && (
            <div className="guest-all-orders">
              <p className="empty-hint">Все песни гостя за месяц ({guest.orders.length}):</p>
              <ul>
                {[...guest.orders].sort((x, y) => String(x.created_at || "").localeCompare(String(y.created_at || ""))).map((o) => (
                  <li key={o.order_id}>
                    {shortSongText(o.song_title + (o.artist ? " — " + o.artist : ""))}{" · "}{o.created_at ? fmtOrderTime(o.created_at) : ""}{" · "}{({queued: "в очереди", pending: "ожидает решения", processing: "в обработке", playing: "играет сейчас", completed: "сыграна", rejected: "отклонена", error: "ошибка", order_change_pending: "ждёт решения по замене"})[o.status] || o.status}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="guest-kj-name">
            <p className="empty-hint">Имя от ведущего (работает и без входа через Google): {guest.kj_name || "не задано"}</p>
            <div className="order-form">
              <input value={kjNameDraft} onChange={(e) => setKjNameDraft(e.target.value)} placeholder="Например: Петя, стол у бара" maxLength={64} />
              <button type="button" className="btn-link" onClick={handleSaveKjName} disabled={!kjNameDraft.trim()}>Сохранить имя</button>
            </div>
          </div>

          {guest.vip_balance != null && (
            <p className="empty-hint">
              Баланс: <strong>{guest.vip_balance} MDL</strong> · кэшбэк {guest.vip_cashback_percent}%
            </p>
          )}

          <div className="vip-stat-row"><span>Заказов за вечер</span><strong>{guest.orders_evening}</strong></div>
          <div className="vip-stat-row"><span>Заказов за неделю</span><strong>{guest.orders_week}</strong></div>
          <div className="vip-stat-row"><span>Заказов за месяц</span><strong>{guest.orders_month}</strong></div>

          {actionError && <div className="banner banner--error">{actionError}</div>}

          <label className="empty-hint" style={{ display: "block", marginTop: 8 }}><input type="checkbox" checked={!!guest.trusted} disabled={busy} onChange={(e) => handleToggleTrusted(e.target.checked)} /> Доверяем</label> <div className="vip-row__actions" style={{ marginTop: 10 }}>
            <button type="button" className="btn btn--reject" disabled={busy} onClick={handleToggleBlock}>
              {guest.is_blocked ? "Разблокировать" : "🚫 Заблокировать"}
            </button>
            {guest.table_no != null && (
              <button type="button" className="btn-link" disabled={busy} onClick={handleRemoveTable}>
                Снять со стола
              </button>
            )}
            {guest.table_no != null && (
              <button type="button" className="btn btn--complete" disabled={busy} onClick={handleCloseTable}>
                🚪 Закрыть стол
              </button>
            )}
          </div>

          {guest.guest_type !== "vip" && (
            <div style={{ marginTop: 12 }}>
              <button
                type="button"
                className="btn btn--accept"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  setActionError(null);
                  try {
                    await api.makeGuestVip(token, guestId);
                    await reload();
                    if (onChanged) onChanged();
                  } catch (err) {
                    setActionError(err instanceof ApiError ? err.message : String(err));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                ⭐ Сделать VIP
              </button>
            </div>
          )}

          <div className="guest-card__chat" style={{ marginTop: 12 }}>
            <button type="button" className="btn btn--accent" onClick={() => setChatOpen((v) => !v)}>
              ✉️ Написать гостю
            </button>
            {chatOpen && (
              <div className="guest-card__chat-box" style={{ marginTop: 10 }}>
                {chatError && <div className="banner banner--error">{chatError}</div>}
                {chatMessages === null && !chatError && <p className="empty-hint">Загрузка…</p>}
                {chatMessages && chatMessages.length === 0 && (
                  <p className="empty-hint">Переписки с этим гостем пока нет.</p>
                )}
                {chatMessages && chatMessages.length > 0 && (
                  <ul className="vip-list">
                    {chatMessages.slice(-10).map((m) => (
                      <li key={m.id} className={"vip-row chat-thread-row " + (m.from_guest ? "chat-msg--guest" : "chat-msg--kj")}>
                        <span>{m.from_guest ? "Гость" : "Вы"}:</span>
                        {m.image_data_url && (
                          <ZoomableImage src={m.image_data_url} alt="Скриншот от гостя" className="chat-thread-row__image" />
                        )}
                        {m.message_text && <span>{m.message_text}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                <div className="vip-row__actions chat-reply-row">
                  <input
                    className="vip-amount-input chat-reply-input"
                    type="text"
                    placeholder="Сообщение гостю…"
                    value={chatDraft}
                    onChange={(e) => setChatDraft(e.target.value)}
                    disabled={chatBusy}
                  />
                  <button
                    type="button"
                    className="btn btn--accent chat-reply-send"
                    disabled={chatBusy || !chatDraft.trim()}
                    onClick={handleSendChat}
                  >
                    Отправить
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="guest-card__identity-edit" style={{ marginTop: 12 }}>
            {guest.photo_data_url ? (
              <img src={guest.photo_data_url} alt="" className="vip-row__photo" />
            ) : (
              <span className="vip-row__photo vip-row__photo--placeholder">👤</span>
            )}
            <label className="btn-link vip-photo-upload">
              {photoBusy ? "Загружаем…" : "📷 Фото"}
              <input
                type="file" accept="image/*" disabled={photoBusy}
                onChange={(e) => {
                  const file = e.target.files[0];
                  e.target.value = "";
                  if (file) handleUploadPhoto(file);
                }}
              />
            </label>
            <input
              type="text" className="vip-amount-input" placeholder="Имя гостя"
              value={nameDraft} onChange={(e) => setNameDraft(e.target.value)} disabled={nameBusy}
            />
            <button type="button" className="btn-link" disabled={nameBusy || !nameDraft.trim()} onClick={handleSaveName}>
              💾 Сохранить имя
            </button>
          </div>

          <h3 style={{ marginTop: 16 }}>
            <button type="button" className="btn-link" onClick={() => setHistoryOpen((v) => !v)}>
              {historyOpen ? "▾" : "▸"} История спетых песен
            </button>
          </h3>
          {historyOpen && (
            <div className="guest-history">
              <div className="order-history-periods">
                {[
                  { key: "today", label: "Сегодня" },
                  { key: "week", label: "Неделя" },
                  { key: "month", label: "Месяц" },
                  { key: "year", label: "Год" },
                  { key: "custom", label: "Свой период" },
                ].map((p) => (
                  <button
                    key={p.key} type="button"
                    className={`link-btn${historyPeriod === p.key ? " order-history-periods__active" : ""}`}
                    onClick={() => setHistoryPeriod(p.key)}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              {historyPeriod === "custom" && (
                <div className="guest-history__calendar">
                  <input type="date" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
                  <span> — </span>
                  <input type="date" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
                </div>
              )}
              {historyError && <div className="banner banner--error">{historyError}</div>}
              {!history && !historyError && <p className="empty-hint">Загрузка…</p>}
              {history && (
                <>
                  <p className="empty-hint">
                    Всего песен за период: <strong>{history.song_count}</strong>
                    {history.total_amount > 0 && <> · на сумму {history.total_amount} MDL</>}
                  </p>
                  {history.days.length === 0 && <p className="empty-hint">За этот период ничего не спето.</p>}
                  {history.days.map((day) => (
                    <div key={day.date} className="guest-history__day">
                      <div className="guest-history__day-header">
                        {new Date(day.date).toLocaleDateString()} — {day.count} песен, {day.sum} MDL
                      </div>
                      <ul className="song-search__results">
                        {day.songs.map((s) => (
                          <li key={s.order_id} style={{ padding: "6px 12px" }}>
                            {s.artist ? `${shortSongText(s.song_title + " — " + s.artist)}` : s.song_title}
                            {s.category ? ` · ${s.category}` : ""} · стол {tableLabel(s.table_no)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </>
              )}
            </div>
          )}

          <h3 style={{ marginTop: 16 }}>Избранные песни ({guest.favorites.length})</h3>
          {guest.favorites.length > 0 && (
            <button type="button" onClick={handleQueueFavorites} disabled={favBusy || favSelected.length === 0} style={{ margin: "8px 0" }}>
              Отправить в очередь ({favSelected.length})
            </button>
          )}
          {guest.favorites.length === 0 && <p className="empty-hint">Пока ничего не добавлено.</p>}
          {guest.favorites.length > 0 && (
            <ul className="song-search__results">
              {guest.favorites.map((f) => (
                <li key={f.id} style={{ padding: "8px 12px" }}>
                  <input type="checkbox" checked={favSelected.includes(f.id)} disabled={favBusy} onChange={(e) => toggleFavSelected(f.id, e.target.checked)} style={{ marginRight: 8 }} />
                  {f.artist ? `${shortSongText(f.song_title + " — " + f.artist)}` : f.song_title}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

// Карточка стола (запрос пользователя 2026-09-28) — открывается кликом по
// заголовку карточки стола на доске "Заказы по столам" (см. OrdersBoard
// ниже), в отличие от клика по отдельному месту (уводит сразу в карточку
// ОДНОГО гостя, см. onOpenGuest у OrdersBoardSlot). Здесь — полный состав
// компании за столом (TableGroupMember, а не только те, у кого сейчас
// активный заказ), с той же GuestCard внутри при клике на участника (тот
// же паттерн вложенности, что и в GuestsPanel ниже — свой собственный
// selectedGuestId, back просто гасит его), плюс два действия сразу на весь
// стол: закрыть (тем же груповым сервисом, что и подтверждение заявки
// гостя, backend/services/table_close_service.py::close_table_directly —
// просто KJ подтверждает от своего имени сразу, без заявки) и перенести на
// новый номер (переезжают участники, их заказы за эту сессию и живая
// очередь сама подхватит новый номер — см. докстринг table_group_service.
// move_table на бэкенде).
function TableGroupCard({ token, clubId, tableNo, onBack, onTableNoChanged, autoMove }) {
  const guestNames = useGuestNames(token, clubId);
  const [group, setGroup] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [selectedGuestId, setSelectedGuestId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(null);
  // По умолчанию чек гостю НЕ показываем; показываем только при галочке «Показать чек».
  const [showReceipt, setShowReceipt] = useState(false);
  // Чеки стола за вечер (2026-10-13) — видны даже если стол уже свободен.
  const [evening, setEvening] = useState(null);
  const [eveningError, setEveningError] = useState(null);
  // Пречек (2026-10-13): каким будет чек, если закрыть стол сейчас.
  const [precheck, setPrecheck] = useState(null);
  const [precheckOpen, setPrecheckOpen] = useState(false);
  const [precheckError, setPrecheckError] = useState(null);
  // Категории для выбора в пречеке и блокировка на время сохранения.
  const [precheckCategories, setPrecheckCategories] = useState(null);
  const [precheckBusy, setPrecheckBusy] = useState(false);
  // Запрещённые гостям этого стола категории на сегодняшний вечер (ставит ведущий).
  const [blockedCategoryIds, setBlockedCategoryIds] = useState([]);
  const [blockCategories, setBlockCategories] = useState([]);
  const [blockBusyId, setBlockBusyId] = useState(null);
  const [blockError, setBlockError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    api.listCategories(token, clubId).then((list) => {
      if (!cancelled) setBlockCategories((Array.isArray(list) ? list : []).filter((c) => !c.kj_only));
    }).catch(() => {});
    api.getTableCategoryBlocks(token, clubId, tableNo).then((ids) => {
      if (!cancelled) setBlockedCategoryIds(Array.isArray(ids) ? ids : []);
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tableNo]);

  async function handleToggleCategoryBlock(serviceId, blocked) {
    setBlockBusyId(serviceId);
    setBlockError(null);
    try {
      await api.setTableCategoryBlock(token, clubId, tableNo, serviceId, blocked);
      setBlockedCategoryIds((prev) => (blocked ? [...prev, serviceId] : prev.filter((x) => x !== serviceId)));
    } catch (err) {
      setBlockError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBlockBusyId(null);
    }
  }

  async function handleTogglePrecheck() {
    if (precheckOpen) {
      setPrecheckOpen(false);
      return;
    }
    setPrecheckOpen(true);
    setPrecheck(null);
    setPrecheckError(null);
    if (!precheckCategories) {
      api.listCategories(token, clubId).then(setPrecheckCategories).catch(() => {});
    }
    try {
      setPrecheck(await api.getTablePrecheck(token, clubId, tableNo));
    } catch (err) {
      setPrecheckError(err instanceof ApiError ? err.message : String(err));
    }
  }
  async function loadEvening() {
    try {
      setEvening(await api.getEveningReceipts(token, clubId));
      setEveningError(null);
    } catch (err) {
      setEveningError(err instanceof ApiError ? err.message : String(err));
    }
  }
  useEffect(() => {
    loadEvening();
  }, [tableNo]);
  const tableReceipts = (evening?.receipts || []).filter((r) => r.table_no === tableNo);
  async function handleChangePrecheckCategory(orderId, value) {
    setPrecheckBusy(true);
    setPrecheckError(null);
    try {
      await api.updateTableOrderCategory(token, clubId, tableNo, orderId, value === "" ? null : Number(value), getSkipConsent());
      setPrecheck(await api.getTablePrecheck(token, clubId, tableNo));
    } catch (err) {
      setPrecheckError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setPrecheckBusy(false);
    }
  }
  // ДОБАВЛЕНО (2026-10-18): отмена ожидающей смены категории из пречека.
  async function handleCancelPrecheckCategoryChange(orderId) {
    setPrecheckBusy(true);
    setPrecheckError(null);
    try {
      await api.cancelOrderCategoryChange(token, orderId);
      setPrecheck(await api.getTablePrecheck(token, clubId, tableNo));
    } catch (err) {
      setPrecheckError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setPrecheckBusy(false);
    }
  }

  // ДОБАВЛЕНО (2026-10-19): частичное закрытие — рассчитать только сыгранные песни.
  async function handleCloseSungOrders() {
    if (!window.confirm("Закрыть сыгранные песни и выписать чек? Неспетые останутся в очереди.")) return;
    setPrecheckBusy(true);
    setPrecheckError(null);
    try {
      await api.closeSungOrders(token, clubId, tableNo);
      setPrecheck(await api.getTablePrecheck(token, clubId, tableNo));
    } catch (err) {
      setPrecheckError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setPrecheckBusy(false);
    }
  }

  const [priorityError, setPriorityError] = useState(null);
  const [queueBusyId, setQueueBusyId] = useState(null);
  async function togglePriority(order, flag) {
    setPriorityError(null);
    try {
      await api.setOrderPriority(token, order.id, flag);
      await reload();
    } catch (err) {
      setPriorityError(err instanceof ApiError ? err.message : String(err));
    }
  }
  // Перемещение одного гостя за другой стол (запрос 2026-10-28): гость
  // ошибся столом. Его неигранные песни уезжают вместе с ним.
  const [memberMoveId, setMemberMoveId] = useState(null);
  const [memberMoveNo, setMemberMoveNo] = useState("");
  const [memberMoveBusy, setMemberMoveBusy] = useState(false);
  const [memberMoveError, setMemberMoveError] = useState(null);
  async function moveMemberToTable(guestId) {
    const newNo = parseTableInput(memberMoveNo);
    if (!Number.isInteger(newNo) || newNo < 1) {
      setMemberMoveError("Укажите номер стола");
      return;
    }
    setMemberMoveBusy(true);
    setMemberMoveError(null);
    try {
      await api.moveTableMember(token, clubId, tableNo, guestId, newNo);
      setMemberMoveId(null);
      setMemberMoveNo("");
      await reload();
    } catch (err) {
      setMemberMoveError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setMemberMoveBusy(false);
    }
  }
  // Оператор сам убирает песню из очереди стола (запрос 2026-10-27):
  // тот же PUT /order/<id>/reject, что и "🗑 Убрать" на доске заказов.
  async function removeFromTableQueue(orderId) {
    setQueueBusyId(orderId);
    setPriorityError(null);
    try {
      await api.rejectOrder(token, orderId);
      await reload();
    } catch (err) {
      setPriorityError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setQueueBusyId(null);
    }
  }
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState("");
  const [freeTables, setFreeTables] = useState(null);

  async function reload() {
    try {
      const data = await api.getTableGroup(token, clubId, tableNo);
      setGroup(data);
      setLoadError(null);
    } catch (err) {
      setGroup(null);
      setLoadError(err instanceof ApiError && err.code === "TABLE_EMPTY" ? "empty" : (err instanceof ApiError ? err.message : String(err)));
    }
  }

  // Смена категории прямо из "Очереди стола" и "Сыгранных песен": как и везде,
  // смена НЕ применяется сразу — гость получает запрос «Да / Удалить песню».
  const [queueCategories, setQueueCategories] = useState([]);
  const [queueCatBusyId, setQueueCatBusyId] = useState(null);
  const [queueCatError, setQueueCatError] = useState(null);
  useEffect(() => {
    api.listCategories(token, clubId).then(setQueueCategories).catch(() => {});
  }, [token, clubId]);

  async function handleQueueCategoryChange(orderId, value) {
    setQueueCatBusyId(orderId);
    setQueueCatError(null);
    try {
      await api.updateOrderCategory(token, orderId, value === "" ? null : Number(value), getSkipConsent());
      await reload();
    } catch (err) {
      setQueueCatError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setQueueCatBusyId(null);
    }
  }

  async function handleQueueCategoryCancel(orderId) {
    setQueueCatBusyId(orderId);
    setQueueCatError(null);
    try {
      await api.cancelOrderCategoryChange(token, orderId);
      await reload();
    } catch (err) {
      setQueueCatError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setQueueCatBusyId(null);
    }
  }

  function renderQueueCategory(o) {
    if (queueCategories.length === 0) return null;
    return (
      <>
        {" "}
        <select
          className="queue-row__category-select"
          value={o.service_id ?? ""}
          disabled={queueCatBusyId === o.id}
          onChange={(e) => handleQueueCategoryChange(o.id, e.target.value)}
        >
          {o.service_id == null && <option value="">Без категории</option>}
          {queueCategories.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
        {o.pending_category_at && (
          <>
            {" "}<span className="empty-hint">⏳ ждём ответа гостя</span>{" "}
            <button type="button" className="link-btn" disabled={queueCatBusyId === o.id} onClick={() => handleQueueCategoryCancel(o.id)}>
              Отменить смену
            </button>
          </>
        )}
      </>
    );
  }

  useEffect(() => {
    reload();
    setSelectedGuestId(null);
    setMoveOpen(false);
    setActionError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tableNo]);

  // Карточку открыли кнопкой "⇄ Переместить" прямо с доски заказов (autoMove)
  // — сразу показываем выбор нового стола, как только компания загрузилась.
  const groupLoaded = group != null;
  useEffect(() => {
    if (autoMove && groupLoaded) handleOpenMove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoMove, groupLoaded]);

  async function handleOpenMove() {
    setMoveOpen(true);
    setMoveTarget("");
    setActionError(null);
    try {
      const data = await api.listTableGroups(token, clubId);
      if (data.table_count) {
        const occupied = new Set(data.occupied_table_nos);
        // Доп. столы (2026-10-13) — сразу после своего стола.
        const all = [];
        for (let n = 1; n <= data.table_count; n += 1) {
          all.push(n);
          (data.extra_tables || []).filter((e) => e.after_table === n).forEach((e) => all.push(e.table_no));
        }
        setFreeTables(all.filter((n) => n !== tableNo && !occupied.has(n)));
      } else {
        setFreeTables(null);
      }
    } catch {
      // Форма переноса просто покажет обычное числовое поле вместо списка —
      // сам перенос всё равно перепроверит занятость на бэкенде.
      setFreeTables(null);
    }
  }

  async function handleClose() {
    setBusy(true);
    setActionError(null);
    try {
      await api.closeTableGroup(token, clubId, tableNo, !showReceipt);
      onBack();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  // ДОБАВЛЕНО (запрос пользователя 2026-09-30, кнопка "Вернуть" на карточке
  // стола): песню, уже отмеченную сыгранной (mark_played — кнопка "Готово"
  // на карточке заказа, или в будущем автоматически по истории VirtualDJ),
  // можно передумать и вернуть обратно в любой момент, пока стол ещё не
  // закрыт — например, если мост или сам KJ ошибся с песней. Это тот же
  // самый PUT /order/<id>/reject, что и "🗑 Убрать" на доске заказов — он
  // теперь принимает и уже сыгранные (STATUS_PLAYING) заказы (см. докстринг
  // reject_order в backend/services/vdj_service.py). Деньги нигде не
  // трогаются: весь расчёт происходит одной суммой при закрытии стола, а
  // отклонённый заказ в этот расчёт просто не попадает.
  async function handleRevertPlayed(orderId) {
    setBusy(true);
    setActionError(null);
    try {
      await api.rejectOrder(token, orderId);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function handleMove(event) {
    event.preventDefault();
    const newTableNo = parseTableInput(moveTarget);
    if (!Number.isInteger(newTableNo) || newTableNo < 1) {
      setActionError("Укажите корректный номер стола");
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      await api.moveTableGroup(token, clubId, tableNo, newTableNo);
      onTableNoChanged(newTableNo);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  if (selectedGuestId != null) {
    return (
      <div className="table-group-card">
        <GuestCard
          token={token}
          clubId={clubId}
          guestId={selectedGuestId}
          onBack={() => setSelectedGuestId(null)}
          onChanged={reload}
        />
      </div>
    );
  }

  return (
    <div className="table-group-card">
      <button type="button" className="btn-back-board" onClick={onBack}>← К столам</button>
      {/* ИЗМЕНЕНО (2026-10, запрос пользователя: "кнопку Переместить стол —
      рядом с именем стола"): кнопка и форма переноса теперь сразу у
      заголовка карточки, а не внизу под списком компании. */}
      <h2 className="table-group-card__title">
        Стол {tableLabel(tableNo)}
        {group && !moveOpen && (
          <button type="button" className="btn btn--accent" disabled={busy} onClick={handleOpenMove}>
            ⇄ Переместить стол
          </button>
        )}
      </h2>
      {group && (
        <>
          {moveOpen && (
            <form className="table-group-card__move" onSubmit={handleMove}>
              {freeTables ? (
                <select value={moveTarget} onChange={(e) => setMoveTarget(e.target.value)} required>
                  <option value="" disabled>Новый номер стола…</option>
                  {freeTables.map((n) => (
                    <option key={n} value={n}>{tableLabel(n)}</option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Новый номер стола"
                  value={moveTarget}
                  onChange={(e) => setMoveTarget(e.target.value)}
                  required
                />
              )}
              <button type="submit" className="btn btn--accept" disabled={busy}>Перенести</button>
              <button type="button" className="btn-link" disabled={busy} onClick={() => setMoveOpen(false)}>
                Отмена
              </button>
            </form>
          )}
          {moveOpen && actionError && <div className="banner banner--error">{actionError}</div>}
        </>
      )}

      {loadError && loadError !== "empty" && <div className="banner banner--error">{loadError}</div>}
      {!group && !loadError && <p className="empty-hint">Загрузка…</p>}
      <div className="precheck">
        <h3>🧾 Чеки стола {tableLabel(tableNo)} за вечер</h3>
        {eveningError && <div className="banner banner--error">{eveningError}</div>}
        {!evening && !eveningError && <p className="empty-hint">Загрузка…</p>}
        {evening && (
          <>
            {tableReceipts.length === 0 && <p className="empty-hint">По этому столу за вечер чеков нет.</p>}
            {tableReceipts.map((r) => (
              <div key={r.id} className="receipt-item">
                <div>
                  <b style={{ color: receiptTimeColor(r.id) }}>
                    {new Date(r.decided_at).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}
                  </b>
                  {" · "}песен: <b>{r.receipt?.song_count ?? 0}</b>
                  {" · "}итого: <b>{statsMoney(r.receipt?.total ?? 0)}</b>
                  {" · "}к оплате на месте: <b>{statsMoney(r.receipt?.payable_total ?? 0)}</b>
                  {payableNote(r.receipt?.total ?? 0, r.receipt?.payable_total ?? 0)}
                  {r.hide_receipt ? " · гостю не показан" : ""}
                </div>
                {r.receipt?.items && r.receipt.items.length > 0 && (
                  <ul className="precheck__items">
                    {r.receipt.items.map((it, idx) => (
                      <li key={idx} className="precheck__item">
                        <span>
                          {shortSongText(it.song_title + (it.artist ? " — " + it.artist : ""))}
                          <span className="empty-hint">
                            {" "}· {it.category}{it.guest_name ? ` · ${it.guest_name}` : ""}{it.created_at ? ` · заказ ${fmtOrderTime(it.created_at)}` : ""}
                            {it.paid ? " · оплачено с VIP" : ""}
                          </span>
                        </span>
                        <b>{statsMoney(it.price)}</b>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </>
        )}
      </div>

      {group && (
        <>
          {/* Приоритет песни за столом (2026-10): вся очередь стола по порядку. */}
          <div className="table-queue">
            <h4>Очередь стола</h4>
            <TableAddSong token={token} tableNo={tableNo} />
            <SkipConsentCheckbox />
            {priorityError && <div className="banner banner--error">{priorityError}</div>}
            {(group.table_orders || []).length === 0 ? (
              <p className="empty-hint">За этим столом пока нет песен в очереди.</p>
            ) : (
              <ol>
                {group.table_orders.map((o, index) => (
                  <li key={o.id}>
                    <label>
                      <input
                        type="checkbox"
                        checked={o.priority_slot != null}
                        onChange={(e) => togglePriority(o, e.target.checked)}
                      />{" "}
                      Приоритет
                    </label>{" "}
                    {shortSongText(o.song_title + (o.artist ? " — " + o.artist : ""))}{" "}
                    <span className="empty-hint">#{index + 1}</span>
                    {o.created_at && <span className="empty-hint">{" "}· заказ {fmtOrderTime(o.created_at)}</span>}
                    {o.priority_requested && (
                      <>
                        {" "}<span className="guest-type-badge">гость просит приоритет</span>{" "}
                        <button type="button" className="link-btn" onClick={() => togglePriority(o, true)}>Подтвердить</button>{" "}
                        <button type="button" className="link-btn" onClick={() => togglePriority(o, false)}>Отклонить</button>
                      </>
                    )}
                    {" "}
                    <button
                      type="button"
                      className="link-btn"
                      disabled={queueBusyId === o.id}
                      onClick={() => removeFromTableQueue(o.id)}
                    >
                      🗑 Убрать из очереди
                    </button>
                    {renderQueueCategory(o)}
                    {queueCatError && <div className="banner banner--error">{queueCatError}</div>}
                  </li>
                ))}
              </ol>
            )}
          </div>
          <ul className="vip-list">
            {group.members.map((member) => (
              <li key={member.guest_id} className="vip-row vip-row--client">
                <div>
                  {member.display_name || `Гость #${member.guest_id}`}{" "}
                  {member.is_admin && <span className="guest-type-badge">админ стола</span>}
                  {/* Вход без Google (2026-10): гость без постоянного профиля. */}
                  {member.no_login && <span className="guest-type-badge">без входа</span>}
                  {member.is_blocked && <span className="guest-type-badge guest-type-badge--blocked">🚫 Заблокирован</span>}
                  <br />
                  <span className="empty-hint">
                    ID {member.guest_id} · за вечер {member.orders_evening} · за неделю {member.orders_week} · за месяц {member.orders_month}
                  </span>
                </div>
                <div className="vip-row__actions">
                  {memberMoveId === member.guest_id ? (
                    <div>
                      <input
                        type="number"
                        min="1"
                        placeholder="Новый стол"
                        value={memberMoveNo}
                        onChange={(e) => setMemberMoveNo(e.target.value)}
                      />{" "}
                      <button type="button" className="btn-link" disabled={memberMoveBusy} onClick={() => moveMemberToTable(member.guest_id)}>
                        Переместить
                      </button>{" "}
                      <button type="button" className="btn-link" onClick={() => { setMemberMoveId(null); setMemberMoveError(null); }}>
                        Отмена
                      </button>
                      {memberMoveError && <div className="banner banner--error">{memberMoveError}</div>}
                    </div>
                  ) : (
                    <button type="button" className="btn-link" onClick={() => { setMemberMoveId(member.guest_id); setMemberMoveNo(""); setMemberMoveError(null); }}>
                      ⇄ На другой стол
                    </button>
                  )}{" "}
                  <button type="button" className="btn-link" onClick={() => setSelectedGuestId(member.guest_id)}>
                    Открыть карточку →
                  </button>
                </div>
              </li>
            ))}
          </ul>

          {/* ДОБАВЛЕНО (запрос пользователя 2026-09-30): песни этой сессии
          стола, уже отмеченные сыгранными, но ещё не списанные — списание
          происходит одной суммой только при закрытии стола. "Вернуть"
          убирает песню из будущего чека, если она попала сюда по ошибке. */}
          {group.played_orders && group.played_orders.length > 0 && (
            <details className="table-group-card__played">
              <summary style={{ cursor: "pointer", fontWeight: 600, margin: "8px 0" }}>Сыгранные песни этого стола</summary>
              <ul className="vip-list">
                {group.played_orders.map((order) => (
                  <li key={order.id} className="vip-row vip-row--client">
                    <div>
                      {shortSongText(order.song_title)}
                      {order.artist && <span> — {order.artist}</span>}
                      <br />
                      <span className="empty-hint">Гость {guestLabel(guestNames, order.telegram_user_id)}</span>
                      {renderQueueCategory(order)}
                    </div>
                    <div className="vip-row__actions">
                      <button
                        type="button"
                        className="btn btn--reject"
                        disabled={busy}
                        onClick={() => handleRevertPlayed(order.id)}
                      >
                        ↩ Вернуть
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {actionError && <div className="banner banner--error">{actionError}</div>}

          {precheckOpen && (
            <div className="precheck">
              <h3>🧾 Пречек стола {tableLabel(tableNo)}</h3>
              <SkipConsentCheckbox />
              <p className="empty-hint">Так будет выглядеть чек, если закрыть стол сейчас. Стол не закрывается.</p>
              {precheckError && <div className="banner banner--error">{precheckError}</div>}
              {!precheck && !precheckError && <p className="empty-hint">Загрузка…</p>}
              {precheck && (
                <>
                  {precheck.items.length === 0 ? (
                    <p className="empty-hint">Песен пока нет.</p>
                  ) : (
                    <ul className="precheck__items">
                      {precheck.items.map((it) => (
                        <li key={it.order_id} className="precheck__item">
                          <span>
                            {it.sung ? "✅" : "⏳"} {shortSongText(it.song_title + (it.artist ? " — " + it.artist : ""))}
                            <span className="empty-hint">
                              {" "}· {it.category}{it.guest_name ? ` · ${it.guest_name}` : ""}{it.created_at ? ` · заказ ${fmtOrderTime(it.created_at)}` : ""}
                              {it.paid ? " · оплачено с VIP" : ""}
                            </span>
                          </span>
                          {it.pending_category_at && (
                            <span className="empty-hint">
                              ⏳ ждём ответа гостя{" "}
                              <button
                                type="button"
                                className="btn-link"
                                disabled={precheckBusy}
                                onClick={() => handleCancelPrecheckCategoryChange(it.order_id)}
                              >
                                Отменить смену
                              </button>
                            </span>
                          )}
                          {!it.paid && precheckCategories && (
                            <select
                              className="queue-row__category-select"
                              value={it.service_id ?? ""}
                              disabled={precheckBusy}
                              onChange={(e) => handleChangePrecheckCategory(it.order_id, e.target.value)}
                            >
                              <option value="">Без категории</option>
                              {precheckCategories.map((c) => (
                                <option key={c.id} value={c.id}>{c.name}</option>
                              ))}
                            </select>
                          )}
                          <b>{statsMoney(it.price)}</b>
                        </li>
                      ))}
                    </ul>
                  )}
                  {precheck.items.some((it) => it.sung) && (
                    <>
                      <h4>По категориям (спето)</h4>
                      <StatsTable
                        head={["Категория", "Спето", "Сумма"]}
                        rows={(() => {
                          const byCat = new Map();
                          for (const it of precheck.items) {
                            if (!it.sung) continue;
                            const key = it.category || "Без категории";
                            const cur = byCat.get(key) || { count: 0, sum: 0 };
                            cur.count += 1;
                            cur.sum += Number(it.price || 0);
                            byCat.set(key, cur);
                          }
                          const rowsOut = [...byCat.entries()].map(([name, v]) => [name, v.count, statsMoney(v.sum)]);
                          const sum = [...byCat.values()].reduce((a, v) => ({ count: a.count + v.count, sum: a.sum + v.sum }), { count: 0, sum: 0 });
                          rowsOut.push([<b>Итого</b>, <b>{sum.count}</b>, <b>{statsMoney(sum.sum)}</b>]);
                          return rowsOut;
                        })()}
                      />
                    </>
                  )}
                  {precheck.items.some((it) => it.sung && !it.paid) && (
                    <button
                      type="button"
                      className="btn btn--accent"
                      disabled={precheckBusy}
                      onClick={handleCloseSungOrders}
                    >
                      Закрыть сыгранные песни (чек)
                    </button>
                  )}
                  <div className="precheck__totals">
                    <div>Песен: <b>{precheck.song_count}</b></div>
                    <div>Итого: <b>{statsMoney(precheck.total)}</b></div>
                    <div>
                      К оплате на месте: <b>{statsMoney(precheck.payable_total)}</b>
                      {payableNote(precheck.total, precheck.payable_total)}
                    </div>
                  </div>
                  <p className="empty-hint">✅ — уже спета, ⏳ — ещё не спета (при закрытии стола тоже попадёт в чек).</p>
                </>
              )}
            </div>
          )}

          {blockCategories.length > 0 && (
            <details className="table-category-blocks" style={{ margin: "12px 0", padding: "10px 12px", border: "1px solid #ddd", borderRadius: 8 }}>
              <summary style={{ cursor: "pointer", fontWeight: 600, marginBottom: 6 }}>🚫 Категории, закрытые для гостей этого стола (на сегодня)</summary>
              <div style={{ fontSize: 13, color: "#666", marginBottom: 8 }}>
                Отмеченные категории гости этого стола не видят и не могут заказать. Ведущий может назначать их сам.
              </div>
              {blockCategories.map((c) => (
                <label key={c.id} style={{ display: "block", marginBottom: 4 }}>
                  <input
                    type="checkbox"
                    checked={blockedCategoryIds.includes(c.id)}
                    disabled={blockBusyId === c.id}
                    onChange={(e) => handleToggleCategoryBlock(c.id, e.target.checked)}
                  />{" "}
                  {c.name}
                </label>
              ))}
              {blockError && <p className="empty-hint" style={{ color: "#b00" }}>{blockError}</p>}
            </details>
          )}

          <div className="table-group-card__actions">
            <button type="button" className="btn" disabled={busy} onClick={handleTogglePrecheck}>
              {precheckOpen ? "Скрыть пречек" : "🧾 Пречек"}
            </button>
            <label className="table-close-hide-receipt">
              <input type="checkbox" checked={showReceipt} onChange={(e) => setShowReceipt(e.target.checked)} />
              Показать чек
            </label>
            <button type="button" className="btn btn--reject" disabled={busy} onClick={handleClose}>
              🔒 Закрыть стол
            </button>
          </div>

        </>
      )}
    </div>
  );
}

function GuestsPanel({ token, clubId }) {
  const [typeFilter, setTypeFilter] = useState("");
  const [guests, setGuests] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [showSongLists, setShowSongLists] = useState(false);
  const [selectedGuestId, setSelectedGuestId] = useState(null);

  async function reload() {
    try {
      const data = await api.listGuests(token, clubId, typeFilter || undefined);
      setGuests(data);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : String(err));
    }
  }

  useEffect(() => {
    reload();
    // Статус "онлайн" меняется сам по себе (гость открыл/закрыл приложение) —
    // обновляем список раз в 30 секунд, пока экран открыт.
    const id = setInterval(reload, 30000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId, typeFilter]);

  const onlineGuests = (guests || []).filter((g) => g.is_online);
  const otherGuests = (guests || []).filter((g) => !g.is_online);
  // "Остальные" свёрнуты по умолчанию (запрос пользователя 2026-10: "их
  // может быть сотни и тысячи") — раскрываются нажатием на заголовок.
  const [othersOpen, setOthersOpen] = useState(false);

  if (selectedGuestId != null) {
    return (
      <div className="guests-panel">
        <GuestCard
          token={token}
          clubId={clubId}
          guestId={selectedGuestId}
          onBack={() => setSelectedGuestId(null)}
          onChanged={reload}
        />
      </div>
    );
  }

  return (
    <div className="guests-panel">
      <section>
        <button type="button" className="btn-link" onClick={() => setShowSongLists((v) => !v)}>
          🎵 Списки песен гостей {showSongLists ? "▲" : "▼"}
        </button>
        {showSongLists && (
          <div className="guests-lists">
            <SongListsAdminPanel token={token} />
          </div>
        )}
        <button
          type="button"
          className="btn-link"
          onClick={async () => {
            if (!window.confirm("Удалить гостей без стола, у которых нет заказов, баланса и VIP? Отменить будет нельзя.")) return;
            try {
              const r = await api.cleanupNoTableGuests(token, clubId);
              window.alert(`Удалено гостей: ${r.removed}`);
              reload();
            } catch (err) {
              window.alert(err instanceof ApiError ? err.message : String(err));
            }
          }}
        >
          🗑 Удалить гостей без стола
        </button>
        <div className="guest-type-filters">
          {GUEST_TYPE_FILTERS.map((f) => (
            <button
              key={f.key || "all"}
              type="button"
              className={`btn-link${typeFilter === f.key ? " guest-type-filters__active" : ""}`}
              onClick={() => setTypeFilter(f.key)}
            >
              {f.label}
            </button>
          ))}
        </div>

        {loadError && <div className="banner banner--error">{loadError}</div>}
        {!guests && !loadError && <p className="empty-hint">Загрузка…</p>}
        {guests && guests.length === 0 && <p className="empty-hint">Гостей пока нет.</p>}

        {guests && guests.length > 0 && (
          <>
            <h3 className="guests-section-title guests-section-title--online">
              🟢 Онлайн — сейчас в клубе ({onlineGuests.length})
            </h3>
            {onlineGuests.length === 0 && <p className="empty-hint">Сейчас никого нет.</p>}
            {onlineGuests.length > 0 && (
          <ul className="vip-list">
            {onlineGuests.map((guest) => (
              <li key={guest.guest_id} className="vip-row vip-row--client">
                <div>
                  {guest.kj_name && <>{guest.kj_name} (ведущий) · </>}{guest.display_name || `Гость #${guest.guest_id}`} · {GUEST_TYPE_BADGE[guest.guest_type] || guest.guest_type}
                  {guest.is_blocked && <span className="guest-type-badge guest-type-badge--blocked"> 🚫 Заблокирован</span>}
                  <br />
                  <span className="empty-hint">
                    {guest.display_name && <>ID {guest.guest_id} · </>}
                    Стол: {tableLabel(guest.table_no)} · за вечер {guest.orders_evening} · за неделю {guest.orders_week} · за месяц {guest.orders_month}
                    {guest.vip_balance != null && <> · баланс {guest.vip_balance} MDL</>}
                    {guest.app_open && <> · 📱 приложение открыто</>}
                  </span>
                </div>
                <div className="vip-row__actions">
                  <button type="button" className="btn-link" onClick={() => setSelectedGuestId(guest.guest_id)}>
                    Открыть карточку →
                  </button>
                </div>
              </li>
            ))}
          </ul>
            )}
            <h3 className="guests-section-title">
              <button type="button" className="btn-link" onClick={() => setOthersOpen((v) => !v)}>
                {othersOpen ? "▾" : "▸"} Остальные ({otherGuests.length})
              </button>
            </h3>
            {othersOpen && otherGuests.length > 0 && (
          <ul className="vip-list">
            {otherGuests.map((guest) => (
              <li key={guest.guest_id} className="vip-row vip-row--client">
                <div>
                  {guest.kj_name && <>{guest.kj_name} (ведущий) · </>}{guest.display_name || `Гость #${guest.guest_id}`} · {GUEST_TYPE_BADGE[guest.guest_type] || guest.guest_type}
                  {guest.is_blocked && <span className="guest-type-badge guest-type-badge--blocked"> 🚫 Заблокирован</span>}
                  <br />
                  <span className="empty-hint">
                    {guest.display_name && <>ID {guest.guest_id} · </>}
                    Стол: {tableLabel(guest.table_no)} · за вечер {guest.orders_evening} · за неделю {guest.orders_week} · за месяц {guest.orders_month}
                    {guest.vip_balance != null && <> · баланс {guest.vip_balance} MDL</>}
                    {guest.app_open && <> · 📱 приложение открыто</>}
                  </span>
                </div>
                <div className="vip-row__actions">
                  <button type="button" className="btn-link" onClick={() => setSelectedGuestId(guest.guest_id)}>
                    Открыть карточку →
                  </button>
                </div>
              </li>
            ))}
          </ul>
            )}
          </>
        )}
      </section>
    </div>
  );
}

// Доп. ТЗ "KJ Pro", запрос пользователя 2026-09-18 — обсуждение перед
// реализацией, см. backend/services/table_board_service.py за полным
// докстрингом механики. Место на карточке, которое ждёт решения KJ (ещё
// не подтверждено/отклонено, включая "error" — не удалось добавить в
// VirtualDJ, KJ может нажать "Принять" ещё раз, чтобы попробовать снова),
// показывает две маленькие кнопки прямо на себе, а не как раньше — списком
// заявок с drag-and-drop (см. OrderCard выше, из которого этот список
// подтверждения на экране "Заказы" теперь убран целиком, по решению
// пользователя "только на карточке").
const BOARD_SLOT_NEEDS_DECISION = new Set(["pending", "processing", "error"]);

function OrdersBoardSlot({ slot, categories, busy, onAccept, onReject, onComplete, onChangeCategory, onOpenGuest, onPushToVdj }) {
  if (slot == null) {
    return <div className="table-slot table-slot--empty">Свободен</div>;
  }
  const needsDecision = BOARD_SLOT_NEEDS_DECISION.has(slot.status);
  // Запрос пользователя 2026-09-18: подтверждение заказа больше не ставит
  // песню в VirtualDJ само (KJ ставит сам, вручную) — "queued" здесь значит
  // "KJ принял заказ", а не "песня реально в очереди VirtualDJ". Место
  // освобождается только явной кнопкой "Готово" (см. mark_played() в
  // backend/services/vdj_service.py), а не само по себе.
  const isQueued = slot.status === "queued";
  const category = categories.find((c) => c.id === slot.service_id);
  const categoryName = category?.name;
  // ИСПРАВЛЕНО (2026-09-19, жалоба пользователя "не сделано изменение
  // категории песни"): смена категории у уже принятого заказа была только
  // в QueueTable (строки живой очереди VirtualDJ) — но после отвязки
  // confirm_order() от VirtualDJ (см. коммит выше) заказ обычно сидит в
  // статусе "queued" на этой самой карточке места ЗАДОЛГО до того, как KJ
  // нажмёт "Готово" и он попадёт в живую очередь. До этой правки сменить
  // категорию в этот промежуток было нельзя — на карточке было только
  // название категории текстом, без выбора. Бэкенд (PUT
  // /order/<id>/category, см. update_order_category в vdj_service.py)
  // всегда это позволял для queued-заказов — не хватало только кнопки
  // здесь. QueueTable и её выпадающий список остаются как есть — тот
  // экран отвечает уже за позиции в самой очереди VirtualDJ (после
  // "Готово" или чужие, добавленные мимо приложения).
  const canEditCategory = isQueued && categories.length > 0;
  // ИЗМЕНЕНО (запрос пользователя 2026-09-30, полная отмена кнопки
  // "Готово" в старом виде — она списывала деньги и потому была только у
  // VIP): теперь кнопка "Готово" ничего не списывает, только убирает
  // карточку с экрана (mark_played на бэкенде, освобождает место так же,
  // как раньше это делало списание). Деньги (и с VIP, и с обычных гостей)
  // считаются одной суммой при закрытии стола — поэтому кнопка теперь
  // нужна у ЛЮБОГО заказа, а не только у VIP.
  const canComplete = isQueued;
  return (
    <div className={`table-slot table-slot--${needsDecision ? "pending" : "queued"}`}>
      <button type="button" className="table-slot__body" onClick={() => onOpenGuest(slot.guest_id)}>
        {/* ДОБАВЛЕНО (2026-09-24, режим очереди "Последовательно" — вкладка
        "Столы"): номер места в общем круговом порядке клуба. Приходит с
        бэкенда только когда у клуба включён sequential (см. docstring
        services/table_board_service.py::_slot_dict) — в режиме "Как решает
        диджей" (manual) этого поля нет вовсе, и бейдж не рисуется. */}
        {slot.queue_position != null && (
          <div className="table-slot__queue-position">№{slot.queue_position}</div>
        )}
        {slot.created_at && (
          <div style={{ fontSize: 12, opacity: 0.7, marginBottom: 2 }}>
            {new Date(slot.created_at).toLocaleString("ru-RU", { timeZone: "Europe/Chisinau", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" })}
          </div>
        )}
        <div className="table-slot__song">{shortSongText(slot.song_title)}</div>
        {slot.artist && <div className="table-slot__artist">{slot.artist}</div>}
        {slot.is_karaoke ? <div className="tone-badge">Караоке</div> : null}
        {slot.tone ? (
          <div className="tone-badge">🎚 Тон {slot.tone > 0 ? `+${slot.tone}` : slot.tone}</div>
        ) : null}
        {slot.song_url ? (
          <span
            className="table-slot__youtube"
            role="link"
            tabIndex={0}
            title="Открыть ссылку YouTube"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              window.open(slot.song_url, "_blank", "noopener");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                window.open(slot.song_url, "_blank", "noopener");
              }
            }}
          >
            ▶ ссылка YouTube
          </span>
        ) : null}
        {!canEditCategory && categoryName && (
          <div className="table-slot__category" style={{ color: defaultCategoryColor(category) }}>{categoryName}</div>
        )}
        {slot.status === "error" && slot.error_message && (
          <div className="table-slot__error">{slot.error_message}</div>
        )}
      </button>
      {canEditCategory && (
        <select
          className="table-slot__category-select"
          value={slot.service_id ?? categories[0]?.id ?? ""}
          disabled={busy}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => onChangeCategory(slot.order_id, Number(event.target.value))}
        >
          {categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </select>
      )}
      {needsDecision && (
        <div className="table-slot__actions">
          <button
            type="button"
            className="btn btn--accept"
            disabled={busy}
            onClick={() => {
              // Гость прислал ссылку YouTube — после "Принять" она сразу
              // открывается в новой вкладке (запрос пользователя 2026-10-09).
              if (slot.song_url) window.open(slot.song_url, "_blank", "noopener");
              onAccept(slot.order_id);
            }}
          >
            ✅ Принять
          </button>
          <button type="button" className="btn btn--reject" disabled={busy} onClick={() => onReject(slot.order_id)}>
            ❌ Отклонить
          </button>
        </div>
      )}
      {/* ДОБАВЛЕНО (2026-09-20, жалоба пользователя "нет возможности удалить"
      — то же самое, что и в Guest App "Мои заказы"): раньше у уже принятого
      (queued) заказа не было способа убрать его по отдельности — только
      "Готово" (просто убирает карточку, деньги не трогает) или разом
      "Закрыть стол" со всей карточки гостя. Кнопка ниже вызывает тот же
      PUT /order/<id>/reject, что и "❌ Отклонить" выше для pending —
      backend (vdj_service.reject_order) теперь явно разрешает это и для
      STATUS_QUEUED (см. её докстринг), деньги не списывает и не возвращает,
      потому что списание происходит только в момент "Готово". */}
      {isQueued && (
        <div className="table-slot__actions">
          {/* ДОБАВЛЕНО (запрос пользователя 2026-10, жалоба "мой заказ не
          подсвечивается зелёным" в Guest App): единственный прежний способ
          попасть в живую очередь VirtualDJ ("➕ Добавить песню") создаёт
          заказ без привязки к гостю — поэтому подсветка VIP/Крейзи/"моя
          песня" никогда не срабатывала. Эта кнопка ставит именно ЭТОТ,
          уже принятый заказ гостя в очередь VirtualDJ, сохраняя его
          личность (см. push_order_to_queue() в backend). Показывается,
          пока песня ещё не поставлена (vdj_item_id пуст) — после этого
          место само освобождается кнопкой "Готово", как и раньше. */}
          {/* Кнопка "🎵 В очередь VDJ" убрана (2026-10): принятый заказ сразу
          стоит в живой очереди, а с песней в VirtualDJ склеивается по
          названию или кнопкой "🔗 Это одна песня" (см. QueueTable). */}
          {canComplete && (
            <button type="button" className="btn btn--complete" disabled={busy} onClick={() => onComplete(slot.order_id)}>
              🏁 Готово
            </button>
          )}
          <button type="button" className="btn btn--reject" disabled={busy} onClick={() => onReject(slot.order_id)}>
            🗑 Убрать
          </button>
        </div>
      )}
    </div>
  );
}

// Поле «Добавить песню» прямо в карточке стола (перенесено с отдельного экрана «Добавить»):
// песня сразу попадает в заказы этого стола.
function TableAddSong({ token, tableNo }) {
  const [songTitle, setSongTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function handleSubmit(event) {
    event.preventDefault();
    if (!songTitle.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.addManualOrder(token, { songTitle: songTitle.trim(), artist: artist.trim(), tableNo });
      setSongTitle("");
      setArtist("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="manual-add-form table-card__add" onSubmit={handleSubmit}>
      <input type="text" placeholder="Название песни" value={songTitle} onChange={(e) => setSongTitle(e.target.value)} disabled={busy} />
      <input type="text" placeholder="Исполнитель (необязательно)" value={artist} onChange={(e) => setArtist(e.target.value)} disabled={busy} />
      <button type="submit" className="btn btn--accent" disabled={busy || !songTitle.trim()}>
        {busy ? "Добавляем…" : "➕ Добавить песню"}
      </button>
      {error && <div className="banner banner--error">{error}</div>}
    </form>
  );
}

function OrdersBoard({ token, clubId, socket, onOpenGuest, onOpenTable }) {
  const [board, setBoard] = useState(null);
  const [categories, setCategories] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [busyOrderId, setBusyOrderId] = useState(null);

  // ДОБАВЛЕНО (запрос пользователя: поле выбора стола начала очереди —
  // рядом с закрытием столов, в той же строке) — то же самое поле "Начало
  // очереди", что и на вкладке "Столы" (см. TableSettingsPanel выше),
  // продублировано здесь, чтобы KJ мог задать его прямо с экрана заказов.
  // Показывается всегда: с 2026-09-30 принять заказ нельзя, пока это поле
  // не задано, независимо от режима очереди (см. backend/routes/kj.py::confirm).
  const [queueStartTableDraft, setQueueStartTableDraft] = useState("1");
  const [queueStartTableBusy, setQueueStartTableBusy] = useState(false);
  const [queueStartTableError, setQueueStartTableError] = useState(null);
  const [queueStartTableSaved, setQueueStartTableSaved] = useState(false);
  const [queueStartTableSet, setQueueStartTableSet] = useState(false);
  const queueStartRef = useRef(null);
  const [queueMode, setQueueMode] = useState(null);
  const [queueStartBlink, setQueueStartBlink] = useState(false);
  const [queueStartPlate, setQueueStartPlate] = useState(false);
  const acceptAttemptsRef = useRef(0);

  async function loadQueueSettings() {
    try {
      const data = await api.getTableSettings(token, clubId);
      setQueueStartTableDraft(String(data.queue_start_table || 1));
      setQueueStartTableSet(Boolean(data.queue_start_table));
      setQueueMode(data.queue_mode || null);
    } catch {
      // Не критично для этого экрана — просто не покажем поле.
    }
  }

  useEffect(() => {
    loadQueueSettings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, clubId]);

  async function handleSaveQueueStartTable(event) {
    event.preventDefault();
    const trimmed = queueStartTableDraft.trim();
    const value = Number(trimmed);
    if (!Number.isInteger(value) || value < 1) {
      setQueueStartTableError("Введите номер стола — целое число не меньше 1");
      return;
    }
    setQueueStartTableBusy(true);
    setQueueStartTableError(null);
    setQueueStartTableSaved(false);
    try {
      const data = await api.updateTableSettings(token, clubId, { queue_start_table: value });
      setQueueStartTableDraft(String(data.queue_start_table || 1));
      setQueueStartTableSaved(true);
      setQueueStartTableSet(true);
      window.dispatchEvent(new Event("kj-queue-start-saved"));
    } catch (err) {
      setQueueStartTableError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setQueueStartTableBusy(false);
    }
  }

  async function reload() {
    try {
      const data = await api.getOrdersBoard(token, clubId);
      setBoard(data);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : String(err));
    }
  }

  useEffect(() => {
    reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clubId]);

  useEffect(() => {
    api
      .listCategories(token, clubId)
      .then(setCategories)
      .catch(() => {
        // Не критично — просто не покажем название категории в этот раз
        // (см. тот же приём в QueueTable выше).
      });
  }, [token, clubId]);

  // Живые обновления — те же события, что уже используются на этом экране
  // для списка заявок и живой очереди VirtualDJ (см. эффект в App() ниже);
  // здесь просто целиком перезапрашиваем доску, тем же приёмом, что и
  // handleConfirm/handleReject в App() при ошибке.
  useEffect(() => {
    if (!socket) return undefined;
    socket.on("order_created", reload);
    socket.on("order_updated", reload);
    socket.on("order_confirmed", reload);
    socket.on("order_rejected", reload);
    socket.on("queue_updated", reload);
    socket.on("order_priority_requested", reload);
    // ДОБАВЛЕНО (карточка стола, перенос стола 2026-09-28): перенос меняет
    // table_no сразу у пачки заказов через bulk UPDATE на сервере (см.
    // table_group_service.move_table), минуя обычные order_updated/
    // order_rejected по одному заказу — без этого слушателя открытая доска
    // "Заказы по столам" продолжала бы показывать заказы под старым номером
    // стола до следующего ручного действия.
    socket.on("table_group_moved", reload);
    return () => {
      socket.off("order_created", reload);
      socket.off("order_updated", reload);
      socket.off("order_confirmed", reload);
      socket.off("order_rejected", reload);
      socket.off("queue_updated", reload);
      socket.off("table_group_moved", reload);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [socket]);

  async function handleAccept(orderId) {
    const needsStartTable = queueMode === "sequential" && !queueStartTableSet;
    if (needsStartTable) {
      // Первое нажатие — поле мигает и получает фокус; повторное — плашка.
      acceptAttemptsRef.current += 1;
      if (acceptAttemptsRef.current >= 2) {
        setQueueStartPlate(true);
        return;
      }
      setActionError("Сначала укажите стол, с которого начинается очередь");
      setQueueStartBlink(true);
      setTimeout(() => setQueueStartBlink(false), 6000);
      queueStartRef.current?.focus();
      return;
    }
    acceptAttemptsRef.current = 0;
    setBusyOrderId(orderId);
    setActionError(null);
    try {
      await api.confirmOrder(token, orderId);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
      await reload();
    } finally {
      setBusyOrderId(null);
    }
  }

  async function handleReject(orderId) {
    setBusyOrderId(orderId);
    setActionError(null);
    try {
      await api.rejectOrder(token, orderId);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
      await reload();
    } finally {
      setBusyOrderId(null);
    }
  }

  // Запрос пользователя 2026-09-18: единственный способ освободить занятое
  // место на карточке для принятого (не через VirtualDJ) заказа — та же
  // схема busy/reload, что и у handleAccept/handleReject выше.
  async function handleComplete(orderId) {
    setBusyOrderId(orderId);
    setActionError(null);
    try {
      await api.markPlayed(token, orderId);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
      await reload();
    } finally {
      setBusyOrderId(null);
    }
  }

  // Запрос пользователя 2026-10: ставит уже принятый заказ в живую очередь
  // VirtualDJ, сохраняя его личность (см. onPushToVdj в OrdersBoardSlot) —
  // та же схема busy/reload, что и у остальных действий на доске.
  async function handlePushToVdj(orderId) {
    setBusyOrderId(orderId);
    setActionError(null);
    try {
      await api.pushOrderToVdj(token, orderId);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
      await reload();
    } finally {
      setBusyOrderId(null);
    }
  }

  // ДОБАВЛЕНО (2026-09-19, жалоба пользователя "не сделано изменение
  // категории песни"): смена категории прямо на карточке места, пока заказ
  // ещё "queued" (см. onChangeCategory в OrdersBoardSlot выше) — та же
  // схема busy/reload, что и у остальных действий на доске.
  async function handleChangeCategory(orderId, serviceId) {
    setBusyOrderId(orderId);
    setActionError(null);
    try {
      await api.updateOrderCategory(token, orderId, serviceId, getSkipConsent());
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
      await reload();
    } finally {
      setBusyOrderId(null);
    }
  }

  // ДОБАВЛЕНО (запрос пользователя 2026-09-29, "кнопка. Закрыть все столы.
  // просто закрывает вечер когда все ушли с караоке.") — конец вечера одним
  // нажатием вместо закрытия каждого занятого стола по отдельности с его
  // карточки (см. TableGroupCard::handleClose). Тот же самый api-вызов
  // closeTableGroup для каждого стола сразу, см. backend/services/
  // table_close_service.py::close_all_tables.
  const [closingAll, setClosingAll] = useState(false);
  // ДОБАВЛЕНО (запрос пользователя: закрытие всех столов через двойное
  // подтверждение, чтобы случайно не закрыть все одним нажатием) — первое
  // нажатие только "взводит" кнопку на несколько секунд, реально закрывает
  // столы только повторное нажатие. Не нажали второй раз — кнопка сама
  // возвращается в обычный вид.
  const [closeAllArmed, setCloseAllArmed] = useState(false);
  const closeAllArmedTimeoutRef = useRef(null);

  useEffect(() => {
    return () => {
      if (closeAllArmedTimeoutRef.current) clearTimeout(closeAllArmedTimeoutRef.current);
    };
  }, []);

  async function handleCloseAllTables() {
    setClosingAll(true);
    setActionError(null);
    try {
      await api.closeAllTableGroups(token, clubId);
      await reload();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : String(err));
      // Песни без категории: сразу открываем карточку стола, где эта песня.
      const nos = err?.data?.table_nos;
      if (err?.code === "UNCATEGORIZED_SONGS" && Array.isArray(nos) && nos.length > 0 && onOpenTable) {
        onOpenTable(nos[0]);
      }
    } finally {
      setClosingAll(false);
    }
  }

  function handleCloseAllClick() {
    if (!closeAllArmed) {
      setCloseAllArmed(true);
      closeAllArmedTimeoutRef.current = setTimeout(() => setCloseAllArmed(false), 4000);
      return;
    }
    clearTimeout(closeAllArmedTimeoutRef.current);
    setCloseAllArmed(false);
    handleCloseAllTables();
  }

  if (loadError) {
    return <div className="banner banner--error">{loadError}</div>;
  }
  if (board == null) {
    return <p className="empty-hint">Загрузка…</p>;
  }
  if (board.length === 0) {
    return <p className="empty-hint">Сначала задайте число столов клуба на вкладке "Столы".</p>;
  }

  return (
    <div className="orders-board">
      {queueStartPlate ? (
        <div role="dialog" aria-modal="true" style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000 }}>
          <div style={{ background: "#1e1e1e", border: "1px solid #ffb020", borderRadius: 12, padding: 20, maxWidth: 360, margin: 16 }}>
            <div style={{ fontWeight: 700, fontSize: 18, marginBottom: 10 }}>Укажите начало очереди</div>
            <div style={{ marginBottom: 16 }}>Заказ не принимается, пока не указан стол, с которого начинается очередь. Введите номер в поле «Начало очереди (стол)».</div>
            <button type="button" className="btn btn--accent" onClick={() => { setQueueStartPlate(false); setQueueStartBlink(true); setTimeout(() => setQueueStartBlink(false), 6000); queueStartRef.current?.focus(); }}>Понятно</button>
          </div>
        </div>
      ) : null}
      <div className="orders-board__header">
        <SkipConsentCheckbox />
        {queueMode === "sequential" ? (
        <form className="table-settings-form orders-board__queue-start" onSubmit={handleSaveQueueStartTable}>
          <label className="table-settings-field">
            <span>Начало очереди (стол)</span>
            <input
              type="number"
              min="1"
              ref={queueStartRef}
              className={queueStartBlink ? "queue-start-blink" : undefined}
              value={queueStartTableDraft}
              onChange={(e) => {
                setQueueStartTableDraft(e.target.value);
                setQueueStartTableSaved(false);
              }}
              disabled={queueStartTableBusy}
            />
          </label>
          <button type="submit" className="btn btn--accent" disabled={queueStartTableBusy}>
            {queueStartTableBusy ? "Сохраняем…" : "Сохранить"}
          </button>
          {queueStartTableSaved && <span className="empty-hint">Сохранено.</span>}
          {queueStartTableError && <span className="banner banner--error">{queueStartTableError}</span>}
        </form>
        ) : null}
        <button
          type="button"
          className="btn btn--danger"
          disabled={closingAll}
          onClick={handleCloseAllClick}
        >
          🌙 {closingAll ? "Закрываем…" : closeAllArmed ? "Точно? Нажмите ещё раз" : "Закрыть все столы"}
        </button>
      </div>
      {actionError && <div className="banner banner--error">{actionError}</div>}
      <div className="orders-board__grid">
        {board.map((table) => {
          // ДОБАВЛЕНО (запрос пользователя 2026-09-29: "поменяем цвет
          // описания стола, если он хоть кем-то занят") — раньше заголовок
          // "Стол N" был одного цвета всегда, занятость было видно только
          // по надписям в самих местах ("Свободен"/название песни) ниже.
          // "Занят хоть кем-то" = хотя бы одно место не пустое (slot !=
          // null — пустое место рендерится как null, см. OrdersBoardSlot).
          const occupied = table.occupied ?? table.slots.some((slot) => slot != null);
          return (
          <div className="table-card" key={table.table_no}>
            <button
              type="button"
              className={
                "table-card__title table-card__title--clickable" +
                (occupied ? " table-card__title--occupied" : "")
              }
              onClick={() => onOpenTable(table.table_no)}
            >
              Стол {table.label || table.table_no}{table.name ? ` (${table.name})` : ""}
            </button>
            {/* ДОБАВЛЕНО (2026-10, запрос пользователя: кнопка "Переместить стол"
            рядом с именем стола) — у занятого стола, прямо на доске. */}
            {occupied && (
              <button
                type="button"
                className="btn-link table-card__move"
                title="Переместить стол на другой номер"
                onClick={() => onOpenTable(table.table_no, true)}
              >
                ⇄ Переместить стол
              </button>
            )}
            <div className="table-card__slots">
              {table.slots.map((slot, index) => (
                <OrdersBoardSlot
                  // order_id не подходит на ключ — свободное место (null)
                  // повторяется у каждого стола, номер места стабилен
                  key={index}
                  slot={slot}
                  categories={categories}
                  busy={slot != null && busyOrderId === slot.order_id}
                  onAccept={handleAccept}
                  onReject={handleReject}
                  onComplete={handleComplete}
                  onChangeCategory={handleChangeCategory}
                  onOpenGuest={onOpenGuest}
                  onPushToVdj={handlePushToVdj}
                />
              ))}
            </div>
          </div>
          );
        })}
      </div>
    </div>
  );
}

// 2026-09: "доступ KJ Pro определяется Google-аккаунтом клуба" — основной
// способ входа (см. docstring KJOperator в models.py и auth.py::
// issue_kj_google_token), показывается только когда resolveToken() не
// нашёл токен ни в ссылке, ни в localStorage. Ссылка от бота (/kjpanel)
// по-прежнему сама кладёт токен в localStorage при первом же открытии
// (см. resolveToken) и минует этот экран целиком — она остаётся резервным
// способом, полностью равноценным по правам после входа.
const HELP_SECTIONS = [
  {
    title: "Как устроена панель",
    intro: "Главный экран — «Заказы». Сверху есть кнопки переходов. Новые заказы и изменения приходят сами, обновлять страницу не нужно. Цветные кружки в верхней части показывают связь: гость с KJ, сервер с мостом и мост с VirtualDJ.",
    items: [
      { name: "← Заказы", text: "главный экран: доска заказов по столам." },
      { name: "➕ Добавить", text: "ручное добавление песни за любой стол." },
      { name: "✉️ Сообщения", text: "сообщения от гостей, сообщения от администрации и дежурные ответы." },
      { name: "⚙️ Настройки клуба", text: "столы, категории, VIP, гости и остальные настройки клуба." },
      { name: "🔔 Включить уведомления", text: "разрешает браузеру показывать сигнал о новом заказе." },
    ],
  },
  {
    title: "Заказы (доска по столам)",
    intro: "Каждый стол — карточка. На ней видно места: в каждом месте песня гостя, его категория и статус.",
    items: [
      { name: "Принять", text: "подтвердить заказ. Песня попадает в очередь стола." },
      { name: "Отклонить / Убрать", text: "убрать заказ, если песню нельзя спеть. Гость увидит отказ." },
      { name: "В очередь VDJ", text: "поставить песню в живую очередь VirtualDJ, если она ещё не там." },
      { name: "Готово", text: "отметить песню как спетую. Только после этого она считается в чеке, а у VIP списываются деньги." },
      { name: "Смена категории", text: "поменять категорию песни. Если стоит «Без согласия гостя», смена сразу; иначе гость получит запрос." },
      { name: "Открыть карточку →", text: "открыть карточку гостя с его историей и переписками." },
      { name: "Переместить стол", text: "у занятого стола: поменять номер стола целиком." },
      { name: "Закрыть стол", text: "закрыть стол: гость уходит, в чеке остаются спетые песни." },
      { name: "🌙 Закрыть все столы", text: "закрыть все столы клуба сразу. Используйте в конце вечера. Личные чаты этих столов, включая скриншоты, удаляются. То же самое происходит при автозакрытии в 07:00." },
      { name: "Понятно", text: "закрыть напоминание о том, что пора начинать очередь." },
      { name: "Начало очереди (стол) + Сохранить", text: "с какого стола начинается очередь. Сохраните после изменения." },
      { name: "Без согласия гостя", text: "галочка: смена категории у песни без подтверждения гостя." },
    ],
  },
  {
    title: "Очередь стола и чеки",
    intro: "Внутри карточки стола видно всю очередь этого стола и чеки за вечер.",
    items: [
      { name: "Приоритет", text: "поставить песню первой за столом. «Подтвердить» и «Отклонить» — если гость сам просит приоритет." },
      { name: "Убрать из очереди", text: "убрать песню из очереди стола." },
      { name: "Перенести / ⇄ Переместить", text: "перенести одного гостя на другой стол. Если стол пустой, гость станет его ведущим." },
      { name: "На другой стол", text: "в карточке гостя: перенос гостя на другой номер стола." },
      { name: "Пречек стола", text: "посмотреть, какой будет чек, если закрыть стол сейчас. Стол при этом не закрывается." },
      { name: "Показать чек / Скрыть пречек", text: "показать или спрятать пречек." },
      { name: "Чеки стола за вечер", text: "все чеки, которые уже были сохранены за вечер по этому столу." },
    ],
  },
  {
    title: "Добавить песню",
    intro: "Экран для песен, которые KJ ставит сам, минуя гостя.",
    items: [
      { name: "Поля песни и исполнителя", text: "название и исполнитель. Без исполнителя заказ тоже сохранится." },
      { name: "Стол", text: "номер стола, за который ставим песню." },
      { name: "➕ Добавить в очередь", text: "добавить песню в очередь стола." },
    ],
  },
  {
    title: "Сообщения",
    intro: "Здесь приходят все сообщения и заявки.",
    items: [
      { name: "💬 Сообщения от гостей", text: "переписка с гостями. Можно ответить гостю." },
      { name: "🗑 Очистить все чаты", text: "удалить всю переписку со всеми гостями, включая скриншоты. Дежурные сообщения при этом остаются." },
      { name: "📢 Сообщения от администрации", text: "сообщения, которые отправляет администрация клуба." },
      { name: "📝 Дежурные сообщения", text: "готовые ответы, которые можно отправлять в один клик." },
      { name: "💡 Предложить улучшение", text: "написать предложение по работе панели." },
      { name: "🔔 Заявки от гостей", text: "гость попросил изменить заказ. Подтвердите или откажите." },
      { name: "🔒 Заявки на закрытие стола", text: "гость просит закрыть стол. Подтвердите или откажите." },
    ],
  },
  {
    title: "Настройки клуба: Столы",
    intro: "Ежедневные настройки клуба. Здесь то, что меняют чаще всего.",
    items: [
      { name: "Режим очереди", text: "как ставятся песни в очередь: вручную или по кругу по столам." },
      { name: "Столов в клубе", text: "сколько столов есть в клубе." },
      { name: "Песен на стол одновременно", text: "сколько песен одного стола может стоять в очереди сразу. Пусто — без ограничения." },
      { name: "ПЛАШКА КРЕЙЗИ", text: "после скольких песен в очереди гостю показывать напоминание. Пусто — выключено." },
      { name: "Дополнительные столы", text: "добавить столы сверх основных, например VIP-комнаты. Их можно удалить." },
      { name: "Автозакрытие столов", text: "включить автоматическое закрытие столов и выбрать время." },
      { name: "Закрытие вечера: песни без категории", text: "если включено, вечер не закроется, пока у сыгранных песен нет категории. Система назовёт эти песни: назначьте им категорию, и вечер можно будет закрыть. Если выключено, вечер закроется сразу, а песни без категории не попадут в статистику. По умолчанию включено." },
      { name: "Показывать очередь гостям", text: "если выключено, гость не видит очередь и не получает напоминаний о ней." },
      { name: "Одобрять присаживание за групповой стол", text: "если включено, чтобы сесть за чужой стол, гость должен получить разрешение от ведущего (админа) этого стола. Без разрешения сесть нельзя." },
      { name: "Автовключение чата", text: "общий чат клуба включится сам, когда за столами будет нужное число заказов." },
      { name: "Общий чат (Telegram)", text: "включить общий чат гостей." },
      { name: "Плашка на экране входа и «Внимание» перед первым заказом", text: "тексты, которые видит гость." },
    ],
  },
  {
    title: "Категории",
    intro: "Категории песен и их цены.",
    items: [
      { name: "Добавить категорию", text: "создать новую категорию песен." },
      { name: "🎉 Бесплатный вечер", text: "в этот вечер песни не платные." },
      { name: "Другая категория", text: "для песен, которые не подходят ни к одной категории." },
    ],
  },
  {
    title: "VIP",
    intro: "Работа с VIP-гостями.",
    items: [
      { name: "⭐ Заявки на VIP", text: "гость попросил стать VIP. Подтвердите или откажите." },
      { name: "💰 Запросы на пополнение баланса", text: "гость просит пополнить VIP-баланс." },
      { name: "VIP-клиенты: пополнить, списать, установить баланс, обнулить, кешбэк", text: "ручные операции с балансом VIP-гостя." },
      { name: "Описание VIP для гостей", text: "текст, который гость видит на кнопке «Стать VIP»." },
    ],
  },
  {
    title: "Гости",
    intro: "Список гостей клуба и их карточки.",
    items: [
      { name: "Открыть карточку", text: "карточка гостя: история, избранные песни, переписка." },
      { name: "Сохранить имя", text: "поменять имя гостя." },
      { name: "Доверяем", text: "галочка для постоянных гостей." },
      { name: "🎵 Списки песен гостей (нажмите ▼, чтобы открыть)", text: "вкладки: «История за час» — недавние заказы; «Популярные» — частые песни; «Новинки» и «Дуэты» — сюда добавляем песни вручную: название и исполнитель, затем кнопка «Добавить в новинки» или «Добавить в дуэты». Кнопка «Добавить списком» позволяет добавить сразу несколько песен, по одной в строке. Эти списки гость видит в своём приложении." },
    ],
  },
  {
    title: "Мост и VirtualDJ",
    intro: "Три кружка наверху показывают связь.",
    items: [
      { name: "Гость → KJ", text: "зелёный — гости подключены к панели." },
      { name: "Сервер → Мост", text: "зелёный — программа моста на компьютере KJ подключена к серверу. Серый или красный — мост не на связи, заказы до VirtualDJ не дойдут." },
      { name: "Мост → VirtualDJ", text: "зелёный — VirtualDJ отвечает. Серый — мост ещё не сообщил о VirtualDJ. Красный — VirtualDJ не отвечает: проверьте, что программа открыта." },
    ],
  },
  {
    title: "Частые вопросы",
    intro: "Короткие ответы на то, что чаще всего спрашивают.",
    items: [
      { name: "Гость не может сесть за стол", text: "если включено «Одобрять присаживание за групповой стол», нужно разрешение ведущего этого стола." },
      { name: "Гость не видит очередь", text: "проверьте переключатель «Показывать очередь гостям» в настройках столов." },
      { name: "Перенос гостя на пустой стол", text: "в карточке стола нажмите «На другой стол» и укажите номер. Гость станет ведущим этого стола." },
      { name: "Песни в чеке идут не по порядку", text: "в чеке песни идут по времени заказа." },
    ],
  },
  {
    title: "Гость: вход и стол",
    intro: "Как гость попадает в приложение и садится за стол.",
    items: [
      { name: "Номер стола", text: "гость вводит номер стола, который написан на бумажке на столе, или спрашивает у диджея." },
      { name: "Стол закрыт", text: "если ведущий закрыл стол, гость видит «Ваш стол закрыт». После нажатия ОК выбирает стол заново." },
      { name: "Вход через Google", text: "можно войти через Google. Тогда избранное и история сохраняются на телефоне гостя." },
      { name: "Вход без Google", text: "вход по номеру стола без регистрации. Заказывать можно и так." },
      { name: "Язык", text: "переключатель RU / RO / EN / UA вверху приложения." },
    ],
  },
  {
    title: "Гость: заказ песни",
    intro: "Как гость заказывает песню.",
    items: [
      { name: "Название и исполнитель", text: "гость вводит песню. Без исполнителя приложение попросит его добавить." },
      { name: "Петь караоке", text: "обычное караоке, 35 лей." },
      { name: "Слушать песню", text: "песня по ссылке YouTube, 100 лей. Гость открывает YouTube в браузере, копирует адрес песни и вставляет его в поле." },
      { name: "Интеллектуальный поиск / Простой поиск", text: "интеллектуальный поиск сам подбирает песню, простой ищет по названию." },
      { name: "Скриншот", text: "гость загружает скриншот песни. Потом выбирает «Петь караоке» или «Слушать музыку». Кнопка «Назад» возвращает к скриншоту." },
      { name: "Ваш заказ отправлен", text: "после заказа появляется окно «Ваш заказ отправлен». Нажмите ОК, и вы вернётесь к выбору песни." },
      { name: "Категория", text: "выбирается кнопкой. «Другая категория» возвращает весь список." },
      { name: "Тон", text: "галочка, чтобы поменять тональность песни." },
      { name: "Мои заказы", text: "все заказы гостя и их статус: принято, в очереди, спето. Виден номер в очереди." },
    ],
  },
  {
    title: "Гость: избранное и история",
    intro: "Избранное и повтор песен.",
    items: [
      { name: "Избранное", text: "песни, которые можно заказать в один клик. Гость отмечает галочками несколько песен, нажимает «Заказать» у нужной и выбирает категорию. После «Петь караоке» список остаётся открытым, остальные песни можно заказать дальше." },
      { name: "В избранное", text: "кнопка под заказом, чтобы сохранить песню в избранное." },
      { name: "История", text: "заказы за прошлые дни, из них можно повторить песню." },
      { name: "Удалить все не спетые", text: "удаляет все ваши заказы, которые ещё не спеты, одним нажатием." },
    ],
  },
  {
    title: "Гость: чат, VIP и групповой стол",
    intro: "Общение, VIP и сидение за общим столом.",
    items: [
      { name: "Чат с ведущим", text: "написать ведущему. Ответ придёт в этом же окне." },
      { name: "Общий чат клуба", text: "общение гостей клуба." },
      { name: "Стать VIP", text: "заявка на VIP. VIP платит за песню сразу после того, как ведущий отметил её «Готово»." },
      { name: "Групповой стол", text: "присаживание за стол, за которым уже сидят. Если у клуба включено одобрение, нужно разрешение ведущего этого стола." },
      { name: "Переместить", text: "гость может попросить перейти на другой стол." },
      { name: "Профиль", text: "имя гостя и его фото." },
    ],
  },
];

// ДОБАВЛЕНО (2026-11-26, запрос пользователя): раздел помощи по панели KJ.
// ДОБАВЛЕНО (2026-11-27, запрос пользователя): помощь повторяет кнопки панели KJ и панели гостя.
const HELP_GROUPS = [
  {
    key: "kj",
    label: "🧾 Панель KJ",
    subs: [
      { key: "orders", label: "← Заказы", sections: ["Заказы (доска по столам)", "Очередь стола и чеки"] },
      { key: "msg", label: "✉️ Сообщения", sections: ["Сообщения"] },
      {
        key: "settings",
        label: "⚙️ Настройки клуба",
        subs: [
          { key: "tables", label: "🪑 Столы", sections: ["Настройки клуба: Столы"] },
          { key: "categories", label: "🎚 Категории", sections: ["Категории"] },
          { key: "vip", label: "⭐ VIP", sections: ["VIP"] },
          { key: "guests", label: "👥 Гости", sections: ["Гости"] },
        ],
      },
      { key: "general", label: "📘 Как устроена панель", sections: ["Как устроена панель"] },
      { key: "bridge", label: "🔌 Мост и VirtualDJ", sections: ["Мост и VirtualDJ"] },
      { key: "faq", label: "❓ Частые вопросы", sections: ["Частые вопросы"] },
    ],
  },
  {
    key: "guest",
    label: "📱 Панель Гость",
    subs: [
      { key: "gstart", label: "Вход и стол", sections: ["Гость: вход и стол"] },
      { key: "gorder", label: "Заказ песни", sections: ["Гость: заказ песни"] },
      { key: "gfav", label: "Избранное и история", sections: ["Гость: избранное и история"] },
      { key: "gmore", label: "Чат, VIP и групповой стол", sections: ["Гость: чат, VIP и групповой стол"] },
    ],
  },
];

const WHATS_NEW = [
  { date: "2026-12-22", text: "Новая красная кнопка «Очистить все чаты» в разделе «Сообщения»." },
  { date: "2026-12-22", text: "Закрытие столов (в том числе автозакрытие в 07:00) удаляет личные чаты этих столов." },
  { date: "2026-12-22", text: "Скриншот гостя открывается сразу на весь экран; дублирующее всплывающее сообщение убрано." },
  { date: "2026-12-22", text: "Гостю при закрытии стола показывается «Ваш стол закрыт» с кнопкой ОК." },
];

function recentWhatsNew() {
  const cut = Date.now() - 14 * 24 * 60 * 60 * 1000;
  return WHATS_NEW.filter((x) => new Date(x.date + "T00:00:00").getTime() >= cut);
}

function helpLevels(path) {
  const levels = [];
  let list = HELP_GROUPS;
  let depth = 0;
  let sections = [];
  while (list) {
    const pick = list.find((x) => x.key === path[depth]) || list[0];
    levels.push({ list, pick });
    if (pick.sections) sections = pick.sections;
    list = pick.subs || null;
    depth += 1;
  }
  return { levels, sections };
}

function HelpPanel() {
  const [path, setPath] = useState(["kj"]);
  const { levels, sections } = helpLevels(path);
  const shown = HELP_SECTIONS.filter((sec) => sections.includes(sec.title));
  // ДОБАВЛЕНО (2026-11-28): две главные кнопки помощи разного цвета — оранжевая «Панель KJ», синяя «Панель Гость».
  const topColor = (key) => (key === "guest" ? "#4da3ff" : "#ffb020");
  const topTint = (key) => (key === "guest" ? "rgba(77, 163, 255, 0.16)" : "rgba(255, 176, 32, 0.16)");
  return (
    <div className="help-panel">
      <h2>❓ Помощь</h2>
      {recentWhatsNew().length ? (
        <div style={{ background: "#242835", border: "1px solid #ffb020", borderRadius: 10, padding: 10, marginBottom: 12 }}>
          <b>🆕 Что нового</b>
          {recentWhatsNew().map((x, i) => (
            <div key={i} style={{ marginTop: 6 }}>• {x.text}</div>
          ))}
        </div>
      ) : null}
      {levels.map((lv, depth) => (
        <div
          key={depth}
          style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 10, paddingLeft: depth * 12 }}
        >
          {lv.list.map((x) => (
            <button
              key={x.key}
              type="button"
              className="btn"
              style={depth === 0 ? { borderColor: topColor(x.key), color: x.key === lv.pick.key ? "#1a1400" : topColor(x.key), background: x.key === lv.pick.key ? topColor(x.key) : topTint(x.key), fontWeight: 700, padding: "10px 16px", fontSize: 15 } : x.key === lv.pick.key ? { borderColor: "#e8eaed", fontWeight: 700 } : undefined}
              onClick={() => setPath([...path.slice(0, depth), x.key])}
            >
              {x.label}
            </button>
          ))}
        </div>
      ))}
      {shown.map((sec) => (
        <section key={sec.title} className="help-section">
          <h3>{sec.title}</h3>
          {sec.intro && <p className="empty-hint">{sec.intro}</p>}
          {sec.items.length > 0 && (
            <ul className="help-list">
              {sec.items.map((it) => (
                <li key={it.name}><b>{it.name}</b> — {it.text}</li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

function KjLoginScreen({ onLoggedIn }) {
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const buttonRef = useRef(null);

  async function handleGoogleCredential(response) {
    setBusy(true);
    setError(null);
    try {
      const { token } = await api.loginWithGoogle({ id_token: response.credential });
      storeToken(token);
      onLoggedIn(token);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!window.google?.accounts?.id || !buttonRef.current) {
      setError("Не удалось загрузить вход через Google — проверьте подключение к интернету и обновите страницу");
      return;
    }
    window.google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: handleGoogleCredential,
    });
    window.google.accounts.id.renderButton(buttonRef.current, {
      theme: "outline", size: "large", text: "signin_with", locale: "ru", width: 280,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="app-shell centered">
      <h1>KJ Panel</h1>
      <p>Войдите через Google-аккаунт клуба — основной способ входа.</p>
      {error && <p className="error-text">{error}</p>}
      <div ref={buttonRef} />
      {busy && <p>Входим…</p>}
      <p className="app-header__subtitle">
        Резервный способ: ссылка из команды /kjpanel в Telegram-боте.
      </p>
    </div>
  );
}

// Панель обзора связи (запрос пользователя 2026-09-17: "небольшая панель
// обзора для kj, везде ли есть подключение"). Три звена одной цепочки
// "гость заказал -> KJ увидел -> песня попала в VirtualDJ" — раньше KJ
// узнавал о разрыве где-то в середине только когда песня просто не
// появлялась в очереди, без единой подсказки, где именно оборвалось.
// Каждый кружок кликабелен — по клику разворачивается пояснение обычными
// словами, без терминов вроде "WebSocket"/"namespace" (KJ не техник).
const OVERVIEW_ITEMS = [
  {
    key: "guest_kj",
    label: "Гость → KJ",
    explain: (ok, unknown) =>
      unknown
        ? "Проверяем связь панели с сервером…"
        : ok
        ? "Ваша панель на связи с сервером — новые заказы гостей и обновления очереди приходят сразу, без задержки."
        : "Панель потеряла связь с сервером — заказы гостей могут не появляться сами собой. Обновите страницу (F5).",
  },
  {
    key: "kj_bridge",
    label: "Сервер → Мост",
    explain: (ok, unknown) =>
      unknown
        ? "Проверяем, подключена ли программа-мост к серверу…"
        : ok
        ? "Программа-мост (на компьютере, где стоит VirtualDJ) на связи с сервером — подтверждённые заказы могут доходить до VirtualDJ."
        : "Программа-мост не подключена к серверу. Откройте программу-мост на компьютере с VirtualDJ и нажмите «Подключиться» — иначе подтверждённые заказы не попадут в очередь VirtualDJ.",
  },
  {
    key: "bridge_vdj",
    label: "Мост → VirtualDJ",
    explain: (ok, unknown) =>
      unknown
        ? "Мост ещё не проверил связь с VirtualDJ — подождите несколько секунд после подключения."
        : ok
        ? "Мост видит VirtualDJ на своём компьютере — песни должны добавляться в очередь нормально."
        : "Мост не видит VirtualDJ. Проверьте на компьютере с VirtualDJ: сама VirtualDJ запущена и в ней включён Network Control Plugin (в настройках VirtualDJ).",
  },
];

function OverviewDot({ state }) {
  // state: true (зелёный) | false (красный) | "unknown" (серый — ещё не знаем)
  const cls =
    state === "unknown" ? "overview-dot--unknown" : state ? "overview-dot--ok" : "overview-dot--off";
  return <span className={`overview-dot ${cls}`} aria-hidden="true" />;
}

function ConnectionOverviewPanel({ connected, bridgeStatus }) {
  const [openKey, setOpenKey] = useState(null);

  // bridgeStatus === null — ещё не пришёл ни разу (первые мгновения после
  // входа, пока не отработал ни начальный GET, ни первое событие сокета).
  const bridgeConnectedState = bridgeStatus == null ? "unknown" : bridgeStatus.connected;
  const vdjReachableState =
    bridgeStatus == null || !bridgeStatus.connected || bridgeStatus.vdj_reachable == null
      ? "unknown"
      : bridgeStatus.vdj_reachable;

  const states = {
    guest_kj: connected,
    kj_bridge: bridgeConnectedState,
    bridge_vdj: vdjReachableState,
  };

  return (
    <div className="overview-panel">
      <div className="overview-panel__row">
        {OVERVIEW_ITEMS.map((item) => (
          <button
            key={item.key}
            type="button"
            className={`overview-item${openKey === item.key ? " overview-item--open" : ""}`}
            onClick={() => setOpenKey((prev) => (prev === item.key ? null : item.key))}
          >
            <OverviewDot state={states[item.key]} />
            <span className="overview-item__label">{item.label}</span>
            <span className="overview-item__info" aria-hidden="true">ⓘ</span>
          </button>
        ))}
      </div>
      {openKey && (
        <div className="overview-panel__explain">
          {(() => {
            const item = OVERVIEW_ITEMS.find((i) => i.key === openKey);
            const state = states[openKey];
            return item.explain(state === true, state === "unknown");
          })()}
        </div>
      )}
    </div>
  );
}

// ДОБАВЛЕНО (2026-10-13, запрос пользователя "сообщения легко пропустить"):
// новое сообщение (от администрации или от гостя) всплывает окном поверх
// любого экрана, пока KJ его не закроет или не откроет "Сообщения".
function MessagePopups({ items, onOpen, onClose }) {
  if (!items.length) return null;
  const item = items[items.length - 1];
  return (
    <div className="msg-popup-overlay" role="alertdialog" aria-live="assertive">
      <div className="msg-popup">
        <div className="msg-popup__title">
          {item.kind === "admin"
            ? "📢 Сообщение от администрации"
            : item.kind === "priority"
              ? "⭐ Гость просит приоритет" + (item.table ? ", стол " + tableLabel(item.table) : "")
              : "💬 Гость" + (item.table ? ", стол " + tableLabel(item.table) : "")}
          {items.length > 1 && <span className="msg-popup__count"> · ещё {items.length - 1}</span>}
        </div>
        <div className="msg-popup__text">{item.text || (item.hasImage ? "📷 Фото" : "")}</div>
        <div className="msg-popup__actions">
          <button type="button" className="btn btn--accent" onClick={onOpen}>
            Открыть сообщения
          </button>
          <button type="button" className="btn" onClick={() => onClose(item)}>
            Закрыть
          </button>
        </div>
      </div>
    </div>
  );
}

export default function App() {
  const [token, setToken] = useState(() => resolveToken());
  const [me, setMe] = useState(null);
  const [queue, setQueue] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [connected, setConnected] = useState(false);
  // Панель обзора связи (запрос пользователя 2026-09-17) — null, пока не
  // пришёл ни начальный GET /api/kj/bridge/status, ни первое сокет-событие
  // "bridge_status"; дальше обновляется живым сокетом без поллинга (тот же
  // принцип, что и остальные live-обновления панели).
  const [bridgeStatus, setBridgeStatus] = useState(null);
  const [manualAddBusy, setManualAddBusy] = useState(false);
  const [manualAddError, setManualAddError] = useState(null);
  // Мигание кнопки "Сообщения" (запрос пользователя 2026-10-01) — true, пока
  // есть хоть одна новая непрочитанная заявка/сообщение любого вида,
  // собранных на экране "Сообщения"; сбрасывается в false, когда KJ
  // открывает этот экран (см. onClick кнопки ниже).
  const [hasNewMessages, setHasNewMessages] = useState(false);
  // Всплывающие уведомления о новых сообщениях (2026-10-13).
  const [popups, setPopups] = useState([]);
  const pushPopup = useCallback((popup) => {
    setPopups((prev) => (prev.some((p) => p.key === popup.key) ? prev : [...prev, popup]));
  }, []);
  // Разрешение на системные уведомления (2026-10-13): "default" — ещё не спрашивали,
  // "granted" / "denied" — ответ браузера, "unsupported" — браузер не умеет.
  const [notifPerm, setNotifPerm] = useState(() =>
    typeof Notification === "undefined" ? "unsupported" : Notification.permission
  );
  // Мигание заголовка вкладки браузера, если KJ сейчас не смотрит в панель
  // (другая вкладка браузера или свёрнуто — запрос пользователя 2026-10:
  // "можно чтоб новое сообщение или новый заказ моргали в браузере если
  // KJ находится на другой вкладке") — отдельно от мигания кнопки
  // "Сообщения" выше: та кнопка про заявки/чат, эта про ЛЮБОЙ новый заказ
  // тоже, и реагирует на видимость вкладки браузера (Page Visibility API),
  // а не на то, какой экран открыт внутри самой панели.
  const [hasNewOrder, setHasNewOrder] = useState(false);
  const pageTitleRef = useRef(typeof document !== "undefined" ? document.title : "KJ Panel");
  // 'orders' | 'vip' | 'categories' | 'tables' | 'guests' | 'manual' —
  // переключение верхнеуровневых экранов (Block D KJ Pro; 'categories'/
  // 'tables' добавлены доп. ТЗ "KJ Pro", KJ-01/03/07 и KJ-04 соответственно;
  // 'guests' — запрос пользователя 2026-09, список гостей VIP/Простой/Без
  // стола с карточкой; 'manual' — запрос пользователя 2026-09-18: форма
  // "Добавить песню" перенесена с экрана "Заказы" в свой собственный экран,
  // чтобы разгрузить панель столов).
  const [view, setView] = useState("orders");
  const [msgTile, setMsgTile] = useState(null);
  const [guestChatUnread, setGuestChatUnread] = useState(false);
  // ДОБАВЛЕНО (2026-11-26): какой раздел помощи открыть по знаку ❓.
  const [helpTarget, setHelpTarget] = useState(null);
  function openHelp(target) {
    setHelpTarget(target);
    setView("help");
  }
  // Доп. ТЗ "KJ Pro", запрос пользователя 2026-09-18: клик по месту на
  // карточке стола проваливается в подробности о гости, тем же компонентом
  // GuestCard, что и вкладка "Гости" (см. GuestsPanel::selectedGuestId
  // выше) — здесь свой собственный стейт, потому что это разные экраны.
  const [boardGuestId, setBoardGuestId] = useState(null);
  // Запрос пользователя 2026-09-28: клик по самой карточке стола (не по
  // месту гостя) проваливается в полную карточку стола — состав компании,
  // закрытие/перенос стола (см. TableGroupCard выше) — отдельный от
  // boardGuestId стейт, т.к. это разные экраны и открываются независимо.
  const [boardTableNo, setBoardTableNo] = useState(null);
  // true — карточку стола открыли кнопкой "⇄ Переместить стол" с доски.
  const [boardTableMove, setBoardTableMove] = useState(false);
  // Реф нужен эффекту ниже (disconnect в cleanup без пересоздания подписок),
  // а socketInstance в state — чтобы VipPanel мог реагировать на появление
  // сокета как на обычный проп (читать socketRef.current прямо в JSX во
  // время рендера запрещено правилами React — оно не гарантирует ре-рендер).
  const socketRef = useRef(null);
  const [socketInstance, setSocketInstance] = useState(null);

  useEffect(() => {
    if (!token) return;

    let cancelled = false;

    async function bootstrap() {
      let meData;
      try {
        meData = await api.me(token);
        if (cancelled) return;
        setMe(meData);

        const queueData = await api.getQueue(token, meData.club_id);
        if (cancelled) return;
        setQueue(queueData);
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof ApiError ? err.message : String(err));
        return;
      }

      // Отдельно от основной загрузки (см. докстринг GET /api/kj/bridge/
      // status в routes/kj.py) — только чтобы показать правильное
      // состояние ДО первого сокет-события, а не после него. Не критично,
      // если не удастся: панель обзора просто покажет "проверяем…", пока
      // не придёт первое событие "bridge_status".
      try {
        const status = await api.getBridgeStatus(token, meData.club_id);
        if (!cancelled) setBridgeStatus(status);
      } catch {
        // см. комментарий выше — не критично.
      }

      // Мигание кнопки "Сообщения" сразу при открытии панели, если
      // непрочитанное уже накопилось до того, как KJ зашёл (а не только
      // после первого же сокет-события после этого) — одним запросом
      // проверяем все виды заявок/сообщений, которые собирает экран
      // "Сообщения".
      try {
        const [changeReqs, closeReqs, vipReqs, topupReqs, chatMsgs, adminMsgs] = await Promise.all([
          api.listOrderChangeRequests(token, meData.club_id),
          api.listTableCloseRequests(token, meData.club_id),
          api.listVipRequests(token, meData.club_id, "pending"),
          api.listVipTopupRequests(token, meData.club_id),
          api.listChat(token, meData.club_id),
          api.listAdminMessages(token, meData.club_id),
        ]);
        const latestByGuest = new Map();
        for (const m of chatMsgs || []) {
          const prev = latestByGuest.get(m.telegram_user_id);
          if (!prev || m.created_at > prev.created_at) latestByGuest.set(m.telegram_user_id, m);
        }
        const chatNeedsReply = [...latestByGuest.values()].some((m) => m.from_guest);
        // ДОБАВЛЕНО (2026-10-03) — непрочитанное сообщение от администрации
        // тоже должно сразу зажигать мигающую кнопку "Сообщения".
        const hasUnreadAdminMessage = (adminMsgs || []).some((m) => m.from_admin && !m.is_read_by_kj);
        // Непрочитанные сообщения администрации — сразу всплывают поверх экрана.
        if (!cancelled) {
          (adminMsgs || [])
            .filter((m) => m.from_admin && !m.is_read_by_kj)
            .forEach((m) => pushPopup({ key: `admin-${m.id}`, kind: "admin", text: m.message_text }));
        }
        if (!cancelled) {
          setHasNewMessages(
            changeReqs.length > 0 || closeReqs.length > 0 || vipReqs.length > 0 || topupReqs.length > 0 || chatNeedsReply || hasUnreadAdminMessage,
          );
        }
      } catch {
        // Не критично — просто не замигает сразу при открытии, подхватит
        // первое же сокет-событие ниже.
      }
    }

    bootstrap();

    const socket = connectSocket(token);
    socketRef.current = socket;

    socket.on("connect", () => {
      setConnected(true);
      // Публикуем инстанс в state здесь, а не синхронно в теле эффекта —
      // избегаем каскадного ре-рендера прямо во время монтирования
      // (oxlint react(set-state-in-effect)); VipPanel в любом случае не
      // рендерится раньше первого успешного connect.
      setSocketInstance(socket);
    });
    socket.on("disconnect", () => setConnected(false));

    // Панель обзора связи: сервер сам рассылает это событие в комнату
    // клуба при каждом изменении состояния моста (подключился/отключился/
    // отчитался о VirtualDJ) — см. sockets.py::handle_bridge_connect/
    // handle_bridge_disconnect/handle_bridge_vdj_status. Никакого поллинга
    // не нужно, ровно как и для остальных live-обновлений этой панели.
    socket.on("bridge_status", (payload) => setBridgeStatus(payload));

    // order_created/order_updated/order_confirmed/order_rejected раньше
    // поддерживали здесь список заявок на подтверждение — он убран с этого
    // экрана целиком (доп. ТЗ "KJ Pro", запрос пользователя 2026-09-18:
    // "только на карточке"), теперь эти же события слушает сама OrdersBoard
    // ниже, у себя.

    socket.on("queue_updated", (payload) => {
      setQueue(payload.queue || []);
    });

    // Мигание кнопки "Сообщения" (запрос пользователя 2026-10-01) — любое из
    // этих событий означает новую заявку/сообщение на экране "Сообщения";
    // гасится кликом по самой кнопке (сброс hasNewMessages в onClick ниже).
    socket.on("order_created", () => setHasNewOrder(true));
    socket.on("order_change_request_created", () => setHasNewMessages(true));
    socket.on("table_close_request_created", () => setHasNewMessages(true));
    socket.on("vip_request_created", () => setHasNewMessages(true));
    socket.on("vip_topup_request_created", () => setHasNewMessages(true));
    socket.on("chat_message", (message) => {
      if (message.from_guest) {
        setHasNewMessages(true);
        setGuestChatUnread(true);
        if (!message.image_data_url) pushPopup({
          key: `chat-${message.id}`,
          kind: "chat",
          text: message.message_text,
          hasImage: Boolean(message.image_data_url),
          table: message.table_no,
        });
        if (!message.image_data_url) notifyBrowser(
          message.table_no ? `Сообщение от гостя, стол ${tableLabel(message.table_no)}` : "Сообщение от гостя",
          message.message_text || (message.image_data_url ? "Фото" : ""),
          `chat-${message.id}`
        );
      }
    });
    socket.on("order_priority_requested", (order) => {
      if (!order || !order.priority_requested) return;
      setHasNewMessages(true);
      pushPopup({
        key: "priority-" + order.id,
        kind: "priority",
        text: [order.artist, order.song_title].filter(Boolean).join(" — "),
        table: order.table_no,
      });
      notifyBrowser(
        order.table_no ? "Просьба о приоритете, стол " + tableLabel(order.table_no) : "Просьба о приоритете",
        order.song_title || "",
        "priority-" + order.id
      );
    });
    socket.on("admin_message", (message) => {
      if (message.from_admin) {
        setHasNewMessages(true);
        pushPopup({ key: `admin-${message.id}`, kind: "admin", text: message.message_text });
        notifyBrowser("Сообщение от администрации", message.message_text || "", `admin-${message.id}`);
      }
    });

    return () => {
      cancelled = true;
      socket.disconnect();
      setSocketInstance(null);
    };
  }, [token]);

  useEffect(() => {
    if (!(hasNewMessages || hasNewOrder)) return undefined;
    const base = pageTitleRef.current;
    let flip = false;
    const id = setInterval(() => {
      if (!document.hidden) {
        document.title = base;
        return;
      }
      document.title = flip ? base : "🔔 Новое — KJ Panel";
      flip = !flip;
    }, 1000);
    return () => {
      clearInterval(id);
      document.title = base;
    };
  }, [hasNewMessages, hasNewOrder]);

  useEffect(() => {
    function handleVisibility() {
      if (!document.hidden) setHasNewOrder(false);
    }
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, []);

  const refreshQueue = useCallback(async () => {
    if (!me) return;
    try {
      const queueData = await api.getQueue(token, me.club_id);
      setQueue(queueData);
    } catch {
      // Живая очередь — не критично, если один опрос не удался, следующий
      // тик через POLL_QUEUE_MS подтянет актуальное состояние (тот же
      // подход, что и в Guest App).
    }
  }, [token, me]);

  useEffect(() => {
    if (!me) return undefined;
    const id = setInterval(refreshQueue, POLL_QUEUE_MS);
    return () => clearInterval(id);
  }, [me, refreshQueue]);

  async function handleAddManualSong({ songTitle, artist, tableNo }) {
    setManualAddBusy(true);
    setManualAddError(null);
    try {
      // Сокет "queue_updated" (см. emit_queue_updated в add_manual_song(),
      // backend/services/vdj_service.py) обновит очередь сам, почти сразу
      // после ответа сервера — отдельно перерисовывать её здесь не нужно.
      await api.addManualOrder(token, { songTitle, artist, tableNo });
      return true;
    } catch (err) {
      setManualAddError(err instanceof ApiError ? err.message : String(err));
      return false;
    } finally {
      setManualAddBusy(false);
    }
  }

  if (!token) {
    return <KjLoginScreen onLoggedIn={setToken} />;
  }

  if (loadError) {
    return (
      <div className="app-shell centered">
        <h1>KJ Panel</h1>
        <p className="error-text">{loadError}</p>
      </div>
    );
  }

  if (!me) {
    return (
      <div className="app-shell centered">
        <p>Загрузка…</p>
      </div>
    );
  }

  return (
    <div className="app-shell">
      <MessagePopups
        items={popups}
        onOpen={() => {
          if (popups.some((p) => p.kind === "admin")) api.markAdminMessagesRead(token, me.club_id).catch(() => {});
          setPopups([]);
          setHasNewMessages(false);
          setView("messages");
        }}
        onClose={(item) => {
          if (item.kind === "admin") api.markAdminMessagesRead(token, me.club_id).catch(() => {});
          setPopups((prev) => prev.filter((p) => p.key !== item.key && !(item.kind === "admin" && p.kind === "admin")));
        }}
      />
      <header className="app-header">
        <div>
          <h1>{me.club_name || `Клуб #${me.club_id}`}</h1>
          <span className="app-header__subtitle">{me.display_name || "KJ"}</span>
        </div>
        <span className={`conn-badge ${connected ? "conn-badge--ok" : "conn-badge--off"}`}>
          {connected ? "● online" : "○ переподключение…"}
        </span>
        {notifPerm === "default" && (
          <button
            type="button"
            className="btn-link"
            onClick={() => {
              Notification.requestPermission()
                .then((perm) => setNotifPerm(perm))
                .catch(() => setNotifPerm("denied"));
            }}
          >
            🔔 Включить уведомления
          </button>
        )}
        <div className="app-header__nav">
          {view !== "orders" && (
            <button type="button" className="btn-link" onClick={() => setView("orders")}>
              ← Заказы
            </button>
          )}
          {view !== "manual" && (
            <button type="button" className="btn-link" onClick={() => setView("manual")}>
              ➕ Добавить
            </button>
          )}
          {view !== "messages" && (
            <button
              type="button"
              className={hasNewMessages ? "btn-link btn-link--blink" : "btn-link"}
              onClick={() => {
                setHasNewMessages(false);
                setView("messages");
              }}
            >
              ✉️ Сообщения
            </button>
          )}
          {!SETTINGS_TABS.some((t) => t.key === view) && (
            <button type="button" className="btn-link" onClick={() => setView("tables")}>
              ⚙️ Настройки клуба
            </button>
          )}
          {SETTINGS_TABS.some((t) => t.key === view) && (
            <div className="settings-subnav">
              {SETTINGS_TABS.filter((t) => STATS_ENABLED || t.key !== "stats").map((t) => (
                <button
                  key={t.key}
                  type="button"
                  className={view === t.key ? "btn-link settings-subnav__active" : "btn-link"}
                  onClick={() => setView(t.key)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>

      <ConnectionOverviewPanel connected={connected} bridgeStatus={bridgeStatus} />

      <NewOrderBanner socket={socketInstance} />
      <ChangeRequestAlert token={token} clubId={me.club_id} socket={socketInstance} />
      <GuestMessageAlert socket={socketInstance} onOpen={() => { setMsgTile("chat"); setGuestChatUnread(false); setView("messages"); }} />

      {view === "messages" ? (
        <main className="app-main">
          {msgTile === null ? (
            <>
              <OrderChangeRequestsPanel token={token} clubId={me.club_id} socket={socketInstance} />
              <TableCloseRequestsPanel token={token} clubId={me.club_id} socket={socketInstance} />
              <VipRequestsPanel token={token} clubId={me.club_id} socket={socketInstance} />
              <VipTopupRequestsPanel token={token} clubId={me.club_id} socket={socketInstance} />
              <style>{"@keyframes blinkTile { 50% { opacity: 0.35; } }"}</style>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 12, marginTop: 12, maxWidth: 480, marginLeft: "auto", marginRight: "auto" }}>
                {[
                  { key: "chat", label: "💬 Сообщения от гостей" },
                  { key: "admin", label: "🏢 Администрация" },
                  { key: "suggest", label: "💡 Улучшения" },
                  { key: "general", label: "📢 Общий чат" },
                  { key: "entry", label: "🪧 Плашка входа" },
                  { key: "standard", label: "📝 Дежурные сообщения" },
                ].map((tile) => (
                  <button key={tile.key} type="button" onClick={() => { setMsgTile(tile.key); if (tile.key === "chat") setGuestChatUnread(false); }} style={{ width: "100%", aspectRatio: "1 / 1", padding: 12, animation: tile.key === "chat" && guestChatUnread ? "blinkTile 1s infinite" : undefined, borderRadius: 12, border: "1px solid #3a3f4b", background: "#1d1f25", color: "#fff", cursor: "pointer", fontSize: 16, fontWeight: 600 }}>
                    {tile.label}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <>
              <button type="button" className="btn-link" onClick={() => setMsgTile(null)}>← Назад к сообщениям</button>
              {msgTile === "chat" && <KjChatPanel token={token} clubId={me.club_id} socket={socketInstance} />}
              {msgTile === "admin" && <AdminMessagesPanel token={token} clubId={me.club_id} socket={socketInstance} />}
              {msgTile === "suggest" && <SuggestionPanel token={token} clubId={me.club_id} />}
              {msgTile === "general" && <GeneralChatToggle token={token} clubId={me.club_id} />}
              {msgTile === "entry" && <EntryNoticeEditor token={token} />}
              {msgTile === "standard" && <StandardMessagesPanel token={token} clubId={me.club_id} />}
            </>
          )}
        </main>
      ) : view === "vip" ? (
        <VipPanel token={token} clubId={me.club_id} socket={socketInstance} />
      ) : view === "categories" ? (
        <CategoriesPanel token={token} clubId={me.club_id} />
      ) : view === "tables" ? (
        <>
          <TableSettingsPanel token={token} clubId={me.club_id} />
          <FirstOrderBannerPanel token={token} clubId={me.club_id} />
          <CloseGuardPanel token={token} clubId={me.club_id} />
          <AutoClosePanel token={token} />
        </>
      ) : view === "guests" ? (
        <GuestsPanel token={token} clubId={me.club_id} />
      ) : view === "song-lists" ? (
        <SongListsAdminPanel token={token} />
      ) : view === "stats" && STATS_ENABLED ? (
        <StatsPanel token={token} clubId={me.club_id} />
      ) : view === "help" ? (
        <HelpPanel target={helpTarget} />
      ) : view === "manual" ? (
        <main className="app-main">
          <section>
            <h2>Добавить песню</h2>
            <AddManualSongForm
              onSubmit={handleAddManualSong}
              busy={manualAddBusy}
              error={manualAddError}
            />
          </section>
        </main>
      ) : boardGuestId != null ? (
        <div className="app-main">
          <GuestCard
            token={token}
            clubId={me.club_id}
            guestId={boardGuestId}
            onBack={() => setBoardGuestId(null)}
          />
        </div>
      ) : boardTableNo != null ? (
        <div className="app-main">
          <TableGroupCard
            token={token}
            clubId={me.club_id}
            tableNo={boardTableNo}
            autoMove={boardTableMove}
            onBack={() => {
              setBoardTableNo(null);
              setBoardTableMove(false);
            }}
            onTableNoChanged={(n) => {
              setBoardTableNo(n);
              setBoardTableMove(false);
            }}
          />
        </div>
      ) : (
        <main className="app-main">
          <section>
            <h2>Заказы по столам</h2>
            <OrdersBoard
              token={token}
              clubId={me.club_id}
              socket={socketInstance}
              onOpenGuest={setBoardGuestId}
              onOpenTable={(n, move) => {
                setBoardTableNo(n);
                setBoardTableMove(Boolean(move));
              }}
            />
          </section>

          <section>
            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, flexWrap: "wrap", marginBottom: 16 }}>
              <h2 style={{ margin: 0 }}>Активная очередь VirtualDJ</h2>
              <div style={{ border: "1px solid #ccc", borderRadius: 8, padding: "10px 16px", display: "flex", flexDirection: "column", gap: 8, flex: "1 1 460px", maxWidth: "100%", minWidth: 0, boxSizing: "border-box", whiteSpace: "normal" }}>
                {/* Ежедневные настройки клуба. Постоянные — в «Настройка клуба». */}
                <div style={{ fontWeight: 600 }}>Ежедневные настройки клуба</div>
                <GuestQueueToggle token={token} clubId={me.club_id} />
                <GroupApprovalToggle token={token} clubId={me.club_id} />
              </div>
            </div>
            <div style={{ marginTop: 8 }}>
              <QueueTable queue={queue} token={token} clubId={me.club_id} />
            </div>
          </section>
        </main>
      )}
    </div>
  );
}

function NewOrderBanner({ socket }) {
  const [order, setOrder] = useState(null);
  useEffect(() => {
    if (!socket) return undefined;
    let timer = null;
    function onCreated(payload) {
      if (!payload || payload.telegram_user_id === -1) return;
      setOrder(payload);
      clearTimeout(timer);
      timer = setTimeout(() => setOrder(null), 15000);
    }
    socket.on("order_created", onCreated);
    return () => {
      socket.off("order_created", onCreated);
      clearTimeout(timer);
    };
  }, [socket]);
  if (!order) return null;
  const table = order.table_no != null ? `Стол ${order.table_no}` : "Без стола";
  return (
    <div role="alert" style={{ position: "fixed", top: 0, left: 0, right: 0, zIndex: 1000, background: "#facc15", color: "#111", padding: "14px 16px", fontSize: 18, fontWeight: 700, boxShadow: "0 4px 16px rgba(0,0,0,0.3)", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, animation: "kpOrderBlink 1s ease-in-out infinite" }}>
      <style>{"@keyframes kpOrderBlink{0%,100%{opacity:1}50%{opacity:0.35}}"}</style>
      <span>
        🎤 Новый заказ · {table}
        <br />
        {shortSongText(order.song_title + (order.artist ? " — " + order.artist : ""))}
      </span>
      <button type="button" onClick={() => setOrder(null)} style={{ fontSize: 22, background: "transparent", border: "none", cursor: "pointer", color: "#111" }}>✕</button>
    </div>
  );
}
