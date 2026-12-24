// Языки панели гостя (запрос пользователя 2026-10): RU (исходный), RO, EN, UK.
// Весь текст в App.jsx остаётся на русском, а этот модуль на лету заменяет
// показанный на экране текст (и сообщения сервера) по словарю ниже. Так
// новые правки интерфейса не ломаются: непереведённая строка просто
// останется русской. Выбор языка запоминается на телефоне; при первом
// входе — по языку телефона (ru → RU, ro/mo → RO, uk → UK, иначе EN).

export const LANGS = [
  { code: "ru", label: "RU" },
  { code: "ro", label: "RO" },
  { code: "en", label: "EN" },
  { code: "uk", label: "UA" },
];
const KEY = "kp_lang";
const CODES = LANGS.map((l) => l.code);

function detectLang() {
  try {
    const saved = localStorage.getItem(KEY);
    if (CODES.includes(saved)) return saved;
  } catch {
    /* ignore */
  }
  const list = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || ""])
    .map((x) => String(x).toLowerCase());
  for (const l of list) {
    if (l.startsWith("ru")) return "ru";
    if (l.startsWith("ro") || l.startsWith("mo")) return "ro";
    if (l.startsWith("uk")) return "uk";
    if (l.startsWith("en")) return "en";
  }
  return "en";
}

export const LANG = detectLang();

export function setLang(code) {
  try {
    localStorage.setItem(KEY, code);
  } catch {
    /* ignore */
  }
  window.location.reload();
}

const IDX = { ro: 0, en: 1, uk: 2 };

// Ключ — русский текст, значение — [румынский, английский, украинский].
const D = {
  "Списки песен · Открыть ▼": ["Liste de melodii · Deschide ▼", "Song lists · Open ▼", "Списки пісень · Відкрити ▼"],
  "🆕 Что нового": ["🆕 Noutăți", "🆕 What's new", "🆕 Що нового"],
  "Что нового": ["Noutăți", "What's new", "Що нового"],
  "Если стол закрыли, появится окно «Ваш стол закрыт». Нажмите ОК и выберите стол заново.": ["Dacă masa a fost închisă, apare fereastra „Masa dvs. este închisă”. Apăsați OK și alegeți din nou masa.", "If the table was closed, the \"Your table is closed\" window appears. Press OK and choose a table again.", "Якщо стіл закрили, з'явиться вікно «Ваш стіл закрито». Натисніть ОК і виберіть стіл знову."],
  "После заказа по скриншоту появляется окно «Ваш заказ отправлен». Нажмите ОК.": ["După comanda din captură apare fereastra „Comanda dvs. a fost trimisă”. Apăsați OK.", "After ordering from a screenshot, the \"Your order has been sent\" window appears. Press OK.", "Після замовлення за скриншотом з'являється вікно «Ваше замовлення надіслано». Натисніть ОК."],
  "«Удалить все не спетые» удаляет все ваши неспетые заказы сразу.": ["„Șterge toate cele necântate” șterge imediat toate comenzile dvs. necântate.", "\"Delete all not sung\" immediately deletes all your unsung orders.", "«Видалити всі не заспівані» одразу видаляє всі ваші незаспівані замовлення."],
  "🔒 Ваш стол закрыт. Нажмите ОК, чтобы выбрать стол заново.": ["🔒 Masa dvs. este închisă. Apăsați OK pentru a alege din nou masa.", "🔒 Your table is closed. Press OK to choose a table again.", "🔒 Ваш стіл закрито. Натисніть ОК, щоб вибрати стіл знову."],
  "✅ Ваш заказ отправлен": ["✅ Comanda dvs. a fost trimisă", "✅ Your order has been sent", "✅ Ваше замовлення надіслано"],
  "🎤 Петь караоке —": ["🎤 Cântă karaoke —", "🎤 Sing karaoke —", "🎤 Заспівати караоке —"],
  "🎧 Слушать музыку —": ["🎧 Ascultă muzică —", "🎧 Listen to music —", "🎧 Слухати музику —"],
  "🎤 Петь караоке": ["🎤 Cântă karaoke", "🎤 Sing karaoke", "🎤 Заспівати караоке"],
  "🎧 Слушать музыку": ["🎧 Ascultă muzică", "🎧 Listen to music", "🎧 Слухати музику"],
  "Слушать музыку": ["Ascultă muzică", "Listen to music", "Слухати музику"],
  "лей": ["lei", "lei", "лей"],
  "Не показывать": ["Nu afișa", "Don't show", "Не показувати"],
  "Да": ["Da", "Yes", "Так"],
  "Понятно": ["Am înțeles", "Got it", "Зрозуміло"],
  "Открыть": ["Deschide", "Open", "Відкрити"],
  "Развернуть": ["Extinde", "Expand", "Розгорнути"],
  "Очистить": ["Golește", "Clear", "Очистити"],
  "Отменить": ["Anulează", "Cancel", "Скасувати"],
  "Ок": ["OK", "OK", "OK"],
  "Скрыть спетые песни": ["Ascunde melodiile cântate", "Hide sung songs", "Сховати заспівані пісні"],
  "Спетые песни стола": ["Melodiile cântate la masă", "Table's sung songs", "Заспівані пісні столу"],
  "Смотреть спетые песни": ["Vezi melodiile cântate", "View sung songs", "Переглянути заспівані пісні"],
  "Очистить чат": ["Golește chatul", "Clear chat", "Очистити чат"],
  "Чат с ведущим": ["Chat cu prezentatorul", "Chat with the host", "Чат з ведучим"],
  "Сообщение от ведущего": ["Mesaj de la prezentator", "Message from the host", "Повідомлення від ведучого"],
  "Язык": ["Limbă", "Language", "Мова"],
  "Тон": ["Ton", "Tone", "Тон"],
  "Смена категории": ["Schimbare categorie", "Category change", "Зміна категорії"],
  "Передать права": ["Transmite drepturile", "Transfer rights", "Передати права"],
  "Ваше имя": ["Numele tău", "Your name", "Ваше ім'я"],
  "Поиск по каталогу клуба": ["Căutare în catalogul clubului", "Search club catalog", "Пошук у каталозі клубу"],
  "Закрыть стол": ["Închide masa", "Close table", "Закрити стіл"],
  "Звук и вибрация: вкл": ["Sunet și vibrație: pornit", "Sound and vibration: on", "Звук і вібрація: увімк."],
  "Звук и вибрация: выкл": ["Sunet și vibrație: oprit", "Sound and vibration: off", "Звук і вібрація: вимк."],
  "По ссылке": ["Prin link", "By link", "За посиланням"],
  "Удалить все не спетые": ["Șterge toate cele necântate", "Delete all not sung", "Видалити всі не заспівані"],
  "Встать со стола": ["Ridică-te de la masă", "Leave the table", "Встати зі столу"],
  "Снять со стола": ["Scoate de la masă", "Remove from table", "Зняти зі столу"],
  "Передумал — встать из-за стола": ["M-am răzgândit — ridică-te de la masă", "Changed my mind — leave the table", "Передумав — встати зі столу"],
  "Вы сняты со стола. Войдите заново.": ["Ați fost scos de la masă. Intrați din nou.", "You have been removed from the table. Log in again.", "Вас зняли зі столу. Увійдіть знову."],
  "Стол закрыт. Повторите вход.": ["Masa este închisă. Reintrați.", "Table is closed. Please log in again.", "Стіл закрито. Увійдіть знову."],
  "В разработке. Скоро заработает.": ["În dezvoltare. Va funcționa curând.", "Under development. Coming soon.", "У розробці. Скоро запрацює."],
  "Опишите песню своими словами": ["Descrieți melodia cu propriile cuvinte", "Describe the song in your own words", "Опишіть пісню своїми словами"],
  "Поиск по описанию и ссылке": ["Căutare după descriere și link", "Search by description and link", "Пошук за описом і посиланням"],
  "По названию и исполнителю": ["După titlu și artist", "By title and artist", "За назвою і виконавцем"],
  "Выберите скриншот / Фото": ["Alegeți captură / Foto", "Choose screenshot / Photo", "Оберіть скриншот / Фото"],
  "Заказ караоке": ["Comandă karaoke", "Karaoke order", "Замовлення караоке"],
  "Заказ": ["Comandă", "Order", "Замовлення"],
  "Заказать эту категорию": ["Comandă această categorie", "Order this category", "Замовити цю категорію"],
  "Заказать за": ["Comandă pentru", "Order for", "Замовити за"],
  "К оплате на месте:": ["De plătit pe loc:", "To pay on site:", "До сплати на місці:"],
  "Цена": ["Preț", "Price", "Ціна"],
  "Дополнительные столы": ["Mese suplimentare", "Additional tables", "Додаткові столи"],
  "Песня вне очереди (Crazy)": ["Melodie din afara cozii (Crazy)", "Song out of queue (Crazy)", "Пісня поза чергою (Crazy)"],
  "Сейчас большая очередь:": ["Acum coada e mare:", "The queue is long right now:", "Зараз велика черга:"],
  "Списки песен ▼": ["Liste de melodii ▼", "Song lists ▼", "Списки пісень ▼"],
  "Пока пусто — добавляйте песни из «Моих заказов».": ["Încă nimic — adăugați melodii din „Comenzile mele”.", "Nothing yet — add songs from “My orders”.", "Поки порожньо — додавайте пісні з «Моїх замовлень»."],
  "Введите номер стола": ["Introduceți numărul mesei", "Enter table number", "Введіть номер столу"],
  "Введите номер стола. Он написан на бумажке на столе, либо спросите у диджея.": ["Introduceți numărul mesei. Este scris pe hârtia de pe masă sau întrebați DJ-ul.", "Enter the table number. It's written on the paper on the table, or ask the DJ.", "Введіть номер столу. Він написаний на папірці на столі або запитайте у діджея."],
  "Выберите тон, затем категорию": ["Alegeți tonul, apoi categoria", "Choose tone, then category", "Оберіть тон, потім категорію"],
  "Сначала выберите наименование песни и исполнителя": ["Mai întâi alegeți titlul melodiei și artistul", "First choose the song title and artist", "Спочатку оберіть назву пісні та виконавця"],
  "Заказ пока недоступен: ждите одобрения в групповом столе": ["Comanda nu este disponibilă încă: așteptați aprobarea în masa de grup", "Ordering is not available yet: wait for approval at the group table", "Замовлення поки недоступне: чекайте схвалення у груповому столі"],
  "Сохраните сайт на экран телефона — зайдёте в следующий раз одним нажатием, без QR-кода.": ["Salvați site-ul pe ecranul telefonului — data viitoare intrați dintr-un singur clic, fără cod QR.", "Save the site to your phone's home screen — next time you'll get in with one tap, no QR code.", "Збережіть сайт на екран телефону — наступного разу зайдете одним натисканням, без QR-коду."],
  "Нажмите значок «Поделиться» внизу браузера, затем «На экран Домой».": ["Apăsați pictograma „Distribuie” de jos din browser, apoi „Adaugă pe ecranul principal”.", "Tap the “Share” icon at the bottom of the browser, then “Add to Home Screen”.", "Натисніть значок «Поділитися» внизу браузера, потім «На початковий екран»."],
  "Откройте меню браузера (⋮) и выберите «Добавить на главный экран».": ["Deschideți meniul browserului (⋮) și alegeți „Adaugă pe ecranul principal”.", "Open the browser menu (⋮) and choose “Add to Home screen”.", "Відкрийте меню браузера (⋮) і виберіть «Додати на головний екран»."],
  "Ответьте в течение": ["Răspundeți în", "Reply within", "Відповідайте протягом"],
  ". Если не ответите, категория сменится автоматически.": [". Dacă nu răspundeți, categoria se va schimba automat.", ". If you don't reply, the category will change automatically.", ". Якщо не відповісте, категорія зміниться автоматично."],
  "✅ — уже спета, ⏳ — ещё не спета.": ["✅ — deja cântată, ⏳ — încă necântată.", "✅ — already sung, ⏳ — not sung yet.", "✅ — вже заспівана, ⏳ — ще не заспівана."],
  "⏳ Запрос отправлен админу стола. Админ стола — тот, кто первым сел за стол. Ждите подтверждения.": ["⏳ Cererea a fost trimisă administratorului mesei. Administratorul este cel care s-a așezat primul. Așteptați confirmarea.", "⏳ Request sent to the table admin. The table admin is the person who sat down first. Please wait for confirmation.", "⏳ Запит надіслано адміну столу. Адмін столу — той, хто першим сів за стіл. Чекайте підтвердження."],
  "⚠️ Нет связи с интернетом. Заказы сейчас не отправятся. Пожалуйста, оформите заказ у ведущего на бумажке.": ["⚠️ Nu există conexiune la internet. Comenzile nu vor fi trimise acum. Vă rugăm să comandați la prezentator, pe hârtie.", "⚠️ No internet connection. Orders won't be sent right now. Please place your order with the host on paper.", "⚠️ Немає інтернету. Замовлення зараз не відправляться. Будь ласка, оформіть замовлення у ведучого на папері."],
  "⚠️ Сначала выберите номер стола": ["⚠️ Mai întâi alegeți numărul mesei", "⚠️ First choose the table number", "⚠️ Спочатку оберіть номер столу"],
  "⚠️ Внимание": ["⚠️ Atenție", "⚠️ Attention", "⚠️ Увага"],
  "ℹ️ Внимание": ["ℹ️ Atenție", "ℹ️ Attention", "ℹ️ Увага"],
  "✅ Заказать": ["✅ Comandă", "✅ Order", "✅ Замовити"],
  "✅ Ок": ["✅ OK", "✅ OK", "✅ OK"],
  "✅ Подтвердить": ["✅ Confirmă", "✅ Confirm", "✅ Підтвердити"],
  "✖ Отклонить": ["✖ Respinge", "✖ Decline", "✖ Відхилити"],
  "✕ Отмена": ["✕ Anulează", "✕ Cancel", "✕ Скасувати"],
  "⭐ Поставить первой": ["⭐ Pune primul", "⭐ Put first", "⭐ Поставити першим"],
  "❌ Заявка на стол": ["❌ Cerere pentru masa", "❌ Request for table", "❌ Заявка на стіл"],
  "✅ Вас приняли за стол": ["✅ Ați fost acceptat la masa", "✅ You were accepted at the table", "✅ Вас прийняли за стіл"],
  "🔊 Звук": ["🔊 Sunet", "🔊 Sound", "🔊 Звук"],
  "🎤 Ваша песня": ["🎤 Melodia ta", "🎤 Your song", "🎤 Ваша пісня"],
  "🙋 Присоединиться к столу": ["🙋 Alătură-te mesei", "🙋 Join the table", "🙋 Приєднатися до столу"],
  "🗑 Удалить песню": ["🗑 Șterge melodia", "🗑 Delete song", "🗑 Видалити пісню"],
  "🌐 Язык": ["🌐 Limbă", "🌐 Language", "🌐 Мова"],
  "🧾 Смотреть спетые песни": ["🧾 Vezi melodiile cântate", "🧾 View sung songs", "🧾 Переглянути заспівані пісні"],
  // --- Очередь, заказы ---
  "⏳ Ждёт очереди": ["⏳ Așteaptă rândul", "⏳ Waiting in queue", "⏳ Чекає черги"],
  "Сегодня": ["Astăzi", "Today", "Сьогодні"],
  "Неделя": ["Săptămâna", "Week", "Тиждень"],
  "Месяц": ["Luna", "Month", "Місяць"],
  "Год": ["Anul", "Year", "Рік"],
  "Все": ["Toate", "All", "Усі"],
  "Мои заказы": ["Comenzile mele", "My orders", "Мої замовлення"],
  "История": ["Istoric", "History", "Історія"],
  "Начисление": ["Alimentare", "Top-up", "Нарахування"],
  "Списание KJ": ["Debitare KJ", "KJ charge", "Списання KJ"],
  "Оплата заказа": ["Plata comenzii", "Order payment", "Оплата замовлення"],
  "Кэшбэк": ["Cashback", "Cashback", "Кешбек"],
  "Возврат": ["Rambursare", "Refund", "Повернення"],
  "(бесплатно)": ["(gratuit)", "(free)", "(безкоштовно)"],
  "Выберите категорию…": ["Alegeți categoria…", "Choose a category…", "Оберіть категорію…"],
  "Описание категории": ["Descrierea categoriei", "Category description", "Опис категорії"],
  "Бесплатно": ["Gratuit", "Free", "Безкоштовно"],
  "Описание пока не добавлено.": ["Descrierea nu a fost adăugată încă.", "No description yet.", "Опис ще не додано."],
  "⚠️ Это самая дорогая категория: песня вне очереди стоит": [
    "⚠️ Aceasta este cea mai scumpă categorie: o melodie fără rând costă",
    "⚠️ This is the most expensive category: a song out of turn costs",
    "⚠️ Це найдорожча категорія: пісня поза чергою коштує",
  ],
  "лей. Подтвердите, что выбираете её осознанно.": [
    "lei. Confirmați că o alegeți în mod conștient.",
    "lei. Please confirm you are choosing it on purpose.",
    "лей. Підтвердіть, що обираєте її свідомо.",
  ],
  "Выбрать": ["Alege", "Choose", "Обрати"],
  "Закрыть": ["Închide", "Close", "Закрити"],
  "История за час": ["Ultima oră", "Last hour", "Остання година"],
  "За последний час ещё ничего не спели.": [
    "În ultima oră nu s-a cântat încă nimic.",
    "Nothing has been sung in the last hour yet.",
    "За останню годину ще нічого не співали.",
  ],
  "Популярные": ["Populare", "Popular", "Популярні"],
  "Пока нет данных.": ["Deocamdată nu sunt date.", "No data yet.", "Поки немає даних."],
  "Новинки": ["Noutăți", "New songs", "Новинки"],
  "Новинок пока нет.": ["Deocamdată nu sunt noutăți.", "No new songs yet.", "Новинок поки немає."],
  "Заказать": ["Comandă", "Order", "Замовити"],
  "Загрузка…": ["Se încarcă…", "Loading…", "Завантаження…"],
  "🎚 Тон": ["🎚 Ton", "🎚 Key", "🎚 Тон"],
  "➕ В избранное": ["➕ La favorite", "➕ Add to favorites", "➕ До обраного"],
  "Свернуть": ["Restrânge", "Collapse", "Згорнути"],
  "🔁 Заменить песню": ["🔁 Înlocuiește melodia", "🔁 Replace song", "🔁 Замінити пісню"],
  "Отправляем…": ["Se trimite…", "Sending…", "Надсилаємо…"],
  "❌ Отменить заказ": ["❌ Anulează comanda", "❌ Cancel order", "❌ Скасувати замовлення"],
  "🔁 Заказать снова": ["🔁 Comandă din nou", "🔁 Order again", "🔁 Замовити знову"],
  "Заказ отправлен ✅": ["Comanda a fost trimisă ✅", "Order sent ✅", "Замовлення надіслано ✅"],
  "⏳ Заявка на отмену отправлена — ждите решения ведущего.": [
    "⏳ Cererea de anulare a fost trimisă — așteptați decizia prezentatorului.",
    "⏳ Cancellation request sent — wait for the host's decision.",
    "⏳ Запит на скасування надіслано — чекайте рішення ведучого.",
  ],
  "⏳ Заявка на замену песни отправлена — ждите решения ведущего.": [
    "⏳ Cererea de înlocuire a melodiei a fost trimisă — așteptați decizia prezentatorului.",
    "⏳ Song replacement request sent — wait for the host's decision.",
    "⏳ Запит на заміну пісні надіслано — чекайте рішення ведучого.",
  ],
  "Без стола": ["Fără masă", "No table", "Без столу"],
  "Петь караоке": ["Cântă karaoke", "Sing karaoke", "Заспівати караоке"],
  "Слушать песню": ["Ascultă o melodie", "Listen to a song", "Слухати пісню"],
  "Заказов пока нет — закажите первую песню выше.": [
    "Deocamdată nu sunt comenzi — comandați prima melodie mai sus.",
    "No orders yet — order your first song above.",
    "Замовлень поки немає — замовте першу пісню вище.",
  ],
  "Заказов пока нет.": ["Deocamdată nu sunt comenzi.", "No orders yet.", "Замовлень поки немає."],
  "Заказов за этот период нет.": ["Nu sunt comenzi în această perioadă.", "No orders for this period.", "Замовлень за цей період немає."],
  "Пока вы не одобренный участник группового стола — см. панель «Групповой стол» выше.": [
    "Încă nu sunteți membru aprobat al mesei de grup — vedeți panoul „Masă de grup” mai sus.",
    "You're not yet an approved member of the group table — see the “Group table” panel above.",
    "Поки ви не схвалений учасник групового столу — див. панель «Груповий стіл» вище.",
  ],
  "выберите": ["alegeți", "choose", "оберіть"],
  "🎶 Заказать": ["🎶 Comandă", "🎶 Order", "🎶 Замовити"],
  "Заказ отправлен!": ["Comanda a fost trimisă!", "Order sent!", "Замовлення надіслано!"],
  "Активная очередь": ["Rândul activ", "Active queue", "Активна черга"],
  "Очередь пуста.": ["Rândul este gol.", "The queue is empty.", "Черга порожня."],
  "🎤 Ваша песня —": ["🎤 Melodia dvs. — a", "🎤 Your song is number", "🎤 Ваша пісня —"],
  "-я в очереди": ["-a la rând", " in the queue", "-а в черзі"],
  "— вы следующие!": ["— sunteți următorii!", "— you're next!", "— ви наступні!"],
  "в очереди · ваша песня": ["la rând · melodia dvs.", "in queue · your song", "у черзі · ваша пісня"],
  "— ваш стол": ["— masa dvs.", "— your table", "— ваш стіл"],
  "🎵 Заказ новой песни": ["🎵 Comanda unei melodii noi", "🎵 Order a new song", "🎵 Замовлення нової пісні"],
  "🛠 В разработке. Скоро заработает.": ["🛠 În lucru. Va funcționa în curând.", "🛠 In development. Coming soon.", "🛠 У розробці. Скоро запрацює."],

  // --- VIP, финансы, избранное ---
  "⭐ VIP-статус": ["⭐ Statut VIP", "⭐ VIP status", "⭐ VIP-статус"],
  "Пополнение баланса через приложение": ["Alimentarea soldului prin aplicație", "Top up your balance in the app", "Поповнення балансу через застосунок"],
  "Кешбек с заказов": ["Cashback la comenzi", "Cashback on orders", "Кешбек із замовлень"],
  "Повтор любимых песен": ["Repetarea melodiilor preferate", "Repeat your favorite songs", "Повтор улюблених пісень"],
  "Заявка отправлена — ждите решения ведущего.": [
    "Cererea a fost trimisă — așteptați decizia prezentatorului.",
    "Request sent — wait for the host's decision.",
    "Заявку надіслано — чекайте рішення ведучого.",
  ],
  "🎟 Стать VIP": ["🎟 Devino VIP", "🎟 Become VIP", "🎟 Стати VIP"],
  "⭐ VIP-профиль": ["⭐ Profil VIP", "⭐ VIP profile", "⭐ VIP-профіль"],
  "Баланс": ["Sold", "Balance", "Баланс"],
  "Пополните баланс, чтобы заказывать новые песни.": [
    "Alimentați soldul pentru a comanda melodii noi.",
    "Top up your balance to order new songs.",
    "Поповніть баланс, щоб замовляти нові пісні.",
  ],
  "Запрос на пополнение отправлен — ведущий уже знает.": [
    "Cererea de alimentare a fost trimisă — prezentatorul știe deja.",
    "Top-up request sent — the host already knows.",
    "Запит на поповнення надіслано — ведучий уже знає.",
  ],
  "Запросить пополнение": ["Solicită alimentare", "Request top-up", "Запросити поповнення"],
  "🧾 Финансы": ["🧾 Finanțe", "🧾 Finances", "🧾 Фінанси"],
  "За этот период операций по счёту нет.": ["Nu există operațiuni în această perioadă.", "No transactions for this period.", "За цей період операцій немає."],
  "Избранное (": ["Favorite (", "Favorites (", "Обране ("],
  "Избранное": ["Favorite", "Favorites", "Обране"],
  "Пока пусто — добавляйте песни из \"Моих заказов\".": [
    "Deocamdată e gol — adăugați melodii din „Comenzile mele”.",
    "Empty for now — add songs from “My orders”.",
    "Поки порожньо — додавайте пісні з «Моїх замовлень».",
  ],
  "Недоступно, пока вы не одобренный участник группового стола": [
    "Indisponibil până nu sunteți membru aprobat al mesei de grup",
    "Unavailable until you are an approved member of the group table",
    "Недоступно, доки ви не схвалений учасник групового столу",
  ],
  "🗑 Удалить": ["🗑 Șterge", "🗑 Delete", "🗑 Видалити"],
  "Добавлено в избранное": ["Adăugat la favorite", "Added to favorites", "Додано до обраного"],

  // --- Поиск песни ---
  "🔍 Поиск по каталогу клуба": ["🔍 Căutare în catalogul clubului", "🔍 Search the club catalog", "🔍 Пошук у каталозі клубу"],
  "Ищем…": ["Căutăm…", "Searching…", "Шукаємо…"],
  "Ничего не найдено в каталоге клуба.": ["Nu s-a găsit nimic în catalogul clubului.", "Nothing found in the club catalog.", "У каталозі клубу нічого не знайдено."],
  "· уже заказана сегодня": ["· deja comandată azi", "· already ordered today", "· вже замовлена сьогодні"],
  "🤖 ИИ-поиск": ["🤖 Căutare AI", "🤖 AI search", "🤖 ШІ-пошук"],
  "🔗 Ссылка": ["🔗 Link", "🔗 Link", "🔗 Посилання"],
  "📷 Скриншот": ["📷 Captură", "📷 Screenshot", "📷 Скриншот"],
  "Не удалось прочитать файл": ["Fișierul nu a putut fi citit", "Could not read the file", "Не вдалося прочитати файл"],
  "Не удалось открыть изображение": ["Imaginea nu a putut fi deschisă", "Could not open the image", "Не вдалося відкрити зображення"],
  "Не удалось обработать изображение": ["Imaginea nu a putut fi procesată", "Could not process the image", "Не вдалося обробити зображення"],
  "Не удалось прочитать изображение": ["Imaginea nu a putut fi citită", "Could not read the image", "Не вдалося прочитати зображення"],
  "🔗 Вставьте ссылку на YouTube, Apple Music или Spotify": [
    "🔗 Lipiți un link de pe YouTube, Apple Music sau Spotify",
    "🔗 Paste a YouTube, Apple Music or Spotify link",
    "🔗 Вставте посилання на YouTube, Apple Music або Spotify",
  ],
  "🔗 Вставьте ссылку на песню с YouTube": ["🔗 Lipiți linkul melodiei de pe YouTube", "🔗 Paste the song's YouTube link", "🔗 Вставте посилання на пісню з YouTube"],
  "Нужна ссылка с YouTube — откройте песню в YouTube, нажмите «Поделиться» и вставьте ссылку сюда.": [
    "Este nevoie de un link de pe YouTube — deschideți melodia în YouTube, apăsați „Distribuie” și lipiți linkul aici.",
    "A YouTube link is needed — open the song in YouTube, tap “Share” and paste the link here.",
    "Потрібне посилання з YouTube — відкрийте пісню в YouTube, натисніть «Поділитися» і вставте посилання сюди.",
  ],
  "🤖 Опишите песню своими словами": ["🤖 Descrieți melodia cu propriile cuvinte", "🤖 Describe the song in your own words", "🤖 Опишіть пісню своїми словами"],
  "По этой ссылке не удалось определить песню — проверьте, что это ссылка на конкретный трек.": [
    "Nu am putut identifica melodia după acest link — verificați că este linkul unei piese anume.",
    "Couldn't identify the song from this link — make sure it links to a specific track.",
    "За цим посиланням не вдалося визначити пісню — перевірте, що це посилання на конкретний трек.",
  ],
  "Ничего не нашлось по описанию — попробуйте другой режим поиска.": [
    "Nu s-a găsit nimic după descriere — încercați alt mod de căutare.",
    "Nothing found for this description — try another search mode.",
    "За описом нічого не знайшлося — спробуйте інший режим пошуку.",
  ],
  "Загрузите скриншот из Shazam, Spotify, ВКонтакте или похожего приложения — определим песню по картинке.": [
    "Încărcați o captură de ecran din Shazam, Spotify, VKontakte sau o aplicație similară — vom identifica melodia după imagine.",
    "Upload a screenshot from Shazam, Spotify, VK or a similar app — we'll identify the song from the picture.",
    "Завантажте скриншот із Shazam, Spotify, ВКонтакте або схожого застосунку — визначимо пісню за картинкою.",
  ],
  "Распознаём…": ["Recunoaștem…", "Recognizing…", "Розпізнаємо…"],
  "Не удалось разобрать песню на скриншоте — попробуйте другой скриншот или другой режим поиска.": [
    "Nu am putut recunoaște melodia din captură — încercați altă captură sau alt mod de căutare.",
    "Couldn't recognize the song in the screenshot — try another screenshot or another search mode.",
    "Не вдалося розпізнати пісню на скриншоті — спробуйте інший скриншот або інший режим пошуку.",
  ],
  "✅ Эта?": ["✅ Aceasta?", "✅ This one?", "✅ Ця?"],
  "✕ Не эта": ["✕ Nu aceasta", "✕ Not this one", "✕ Не ця"],
  "Найти": ["Caută", "Find", "Знайти"],
  "Название песни": ["Numele melodiei", "Song title", "Назва пісні"],
  "Исполнитель (обязательно)": ["Interpret (obligatoriu)", "Artist (required)", "Виконавець (обов'язково)"],
  "Сохраняем…": ["Se salvează…", "Saving…", "Зберігаємо…"],
  "✅ Сохранить замену": ["✅ Salvează înlocuirea", "✅ Save replacement", "✅ Зберегти заміну"],
  "Отмена": ["Anulare", "Cancel", "Скасувати"],

  // --- Групповой стол ---
  "Админ стола": ["Admin masă", "Table admin", "Адмін столу"],
  "Тот, кто первым сел за стол, должен подтвердить.": [
    "Cel care s-a așezat primul la masă trebuie să confirme.",
    "Whoever sat at the table first must confirm.",
    "Той, хто першим сів за стіл, має підтвердити.",
  ],
  "Только вы решаете, кому сесть за стол.": [
    "Doar dvs. decideți cine se așază la masă.",
    "Only you decide who sits at the table.",
    "Тільки ви вирішуєте, хто сяде за стіл.",
  ],
  "Нажмите, чтобы закрыть": ["Apăsați pentru a închide", "Tap to close", "Натисніть, щоб закрити"],
  "👥 Групповой стол": ["👥 Masă de grup", "👥 Group table", "👥 Груповий стіл"],
  "⏳ Заявка на стол": ["⏳ Cererea pentru masa", "⏳ Request for table", "⏳ Заявку на стіл"],
  "отправлена. Ждите.": ["a fost trimisă. Așteptați.", "has been sent. Please wait.", "надіслано. Чекайте."],
  "Вы присоединяетесь к столу": ["Vă alăturați mesei", "You are joining table", "Ви приєднуєтеся до столу"],
  "Что значит админ стола": ["Ce înseamnă admin masă", "What a table admin is", "Що означає адмін столу"],
  "Вы — админ стола. Только вы разрешаете, кому сесть за стол. Чужие сесть не могут.": [
    "Sunteți admin masă. Doar dvs. permiteți cine se așază la masă. Străinii nu se pot așeza.",
    "You are the table admin. Only you allow who sits at the table. Strangers can't join.",
    "Ви — адмін столу. Тільки ви дозволяєте, хто сяде за стіл. Чужі сісти не можуть.",
  ],
  "👑 Админ стола": ["👑 Admin masă", "👑 Table admin", "👑 Адмін столу"],
  "🚪 Снять со стола": ["🚪 Scoate de la masă", "🚪 Remove from table", "🚪 Зняти зі столу"],
  "👑 Передать права": ["👑 Transmite drepturile", "👑 Hand over admin", "👑 Передати права"],
  "Заявки на присоединение": ["Cereri de alăturare", "Join requests", "Заявки на приєднання"],
  "✅ Принять": ["✅ Acceptă", "✅ Accept", "✅ Прийняти"],
  "❌ Отклонить": ["❌ Respinge", "❌ Decline", "❌ Відхилити"],
  "🚪 Передумал — встать из-за стола": ["🚪 M-am răzgândit — plec de la masă", "🚪 Changed my mind — leave the table", "🚪 Передумав — встати з-за столу"],
  "🚪 Встать со стола": ["🚪 Plec de la masă", "🚪 Leave the table", "🚪 Встати з-за столу"],
  "⏳ Запрос на закрытие стола отправлен — ждите подтверждения KJ.": [
    "⏳ Cererea de închidere a mesei a fost trimisă — așteptați confirmarea KJ.",
    "⏳ Table closing request sent — wait for the KJ to confirm.",
    "⏳ Запит на закриття столу надіслано — чекайте підтвердження KJ.",
  ],
  "🔒 Закрыть стол": ["🔒 Închide masa", "🔒 Close table", "🔒 Закрити стіл"],
  "Вы": ["Dvs.", "You", "Ви"],

  // --- Сообщения, чат, скриншот ---
  "Удалить всю переписку с ведущим? Это действие нельзя отменить.": [
    "Ștergeți toată corespondența cu prezentatorul? Acțiunea nu poate fi anulată.",
    "Delete the whole chat with the host? This cannot be undone.",
    "Видалити все листування з ведучим? Цю дію не можна скасувати.",
  ],
  "💬 Чат с ведущим": ["💬 Chat cu prezentatorul", "💬 Chat with the host", "💬 Чат із ведучим"],
  "Очищаем…": ["Se șterge…", "Clearing…", "Очищаємо…"],
  "🗑 Очистить чат": ["🗑 Golește chatul", "🗑 Clear chat", "🗑 Очистити чат"],
  "Сообщений пока нет.": ["Deocamdată nu sunt mesaje.", "No messages yet.", "Повідомлень поки немає."],
  "Скриншот": ["Captură de ecran", "Screenshot", "Скриншот"],
  "Удаляем…": ["Se șterge…", "Deleting…", "Видаляємо…"],
  "✕ Убрать": ["✕ Elimină", "✕ Remove", "✕ Прибрати"],
  "Написать ведущему…": ["Scrieți prezentatorului…", "Message the host…", "Написати ведучому…"],
  "Отправить": ["Trimite", "Send", "Надіслати"],
  "Не удалось открыть файл — попробуйте другой скриншот": [
    "Fișierul nu a putut fi deschis — încercați altă captură",
    "Could not open the file — try another screenshot",
    "Не вдалося відкрити файл — спробуйте інший скриншот",
  ],
  "Это фото слишком большое — сделайте обычный скриншот экрана и выберите его.": [
    "Fotografia este prea mare — faceți o captură de ecran obișnuită și alegeți-o.",
    "This photo is too large — take a regular screenshot and choose it.",
    "Це фото завелике — зробіть звичайний скриншот екрана й оберіть його.",
  ],
  "📷 Заказ через скриншот": ["📷 Comandă prin captură de ecran", "📷 Order by screenshot", "📷 Замовлення через скриншот"],
  "Пришлите скриншот нужной песни (например, из Shazam, Spotify или ВКонтакте) — ведущий посмотрит и оформит заказ сам.": [
    "Trimiteți o captură cu melodia dorită (de exemplu, din Shazam, Spotify sau VKontakte) — prezentatorul o va vedea și va face comanda singur.",
    "Send a screenshot of the song you want (e.g. from Shazam, Spotify or VK) — the host will look at it and place the order.",
    "Надішліть скриншот потрібної пісні (наприклад, із Shazam, Spotify або ВКонтакте) — ведучий подивиться й оформить замовлення сам.",
  ],
  "Скриншот отправлен ведущему ✅": ["Captura a fost trimisă prezentatorului ✅", "Screenshot sent to the host ✅", "Скриншот надіслано ведучому ✅"],
  "Загружаем…": ["Se încarcă…", "Uploading…", "Завантажуємо…"],
  "Заменить скриншот / фото": ["Înlocuiește captura / fotografia", "Replace screenshot / photo", "Замінити скриншот / фото"],
  "📷 Выберите скриншот / Фото": ["📷 Alegeți captura / fotografia", "📷 Choose screenshot / photo", "📷 Оберіть скриншот / фото"],
  "Комментарий (необязательно)": ["Comentariu (opțional)", "Comment (optional)", "Коментар (необов'язково)"],
  "Отправить ведущему": ["Trimite prezentatorului", "Send to the host", "Надіслати ведучому"],
  "← Назад": ["← Înapoi", "← Back", "← Назад"],
  "✉️ Сообщения": ["✉️ Mesaje", "✉️ Messages", "✉️ Повідомлення"],
  "💬 Общий чат": ["💬 Chat comun", "💬 Group chat", "💬 Загальний чат"],
  "Открыть чат в Telegram": ["Deschide chatul în Telegram", "Open the chat in Telegram", "Відкрити чат у Telegram"],

  // --- Профиль, вход ---
  "Имя не может быть пустым": ["Numele nu poate fi gol", "Name cannot be empty", "Ім'я не може бути порожнім"],
  "Удалить имя, фото и привязку к Google-аккаунту? Это действие нельзя отменить.": [
    "Ștergeți numele, fotografia și legătura cu contul Google? Acțiunea nu poate fi anulată.",
    "Delete your name, photo and Google account link? This cannot be undone.",
    "Видалити ім'я, фото та прив'язку до Google-акаунта? Цю дію не можна скасувати.",
  ],
  "👤 Профиль": ["👤 Profil", "👤 Profile", "👤 Профіль"],
  "Ведущий видит вас как «": ["Prezentatorul vă vede ca „", "The host sees you as “", "Ведучий бачить вас як «"],
  "Вы ещё не задали имя — ведущий видит только номер гостя.": [
    "Încă nu v-ați setat numele — prezentatorul vede doar numărul de oaspete.",
    "You haven't set a name yet — the host only sees your guest number.",
    "Ви ще не вказали ім'я — ведучий бачить лише номер гостя.",
  ],
  "Изменить имя": ["Schimbă numele", "Change name", "Змінити ім'я"],
  "Задать имя": ["Setează numele", "Set name", "Вказати ім'я"],
  "Заменить фото": ["Înlocuiește fotografia", "Replace photo", "Замінити фото"],
  "Загрузить фото (необязательно)": ["Încarcă o fotografie (opțional)", "Upload a photo (optional)", "Завантажити фото (необов'язково)"],
  "✕ Убрать фото": ["✕ Elimină fotografia", "✕ Remove photo", "✕ Прибрати фото"],
  "Политика конфиденциальности": ["Politica de confidențialitate", "Privacy policy", "Політика конфіденційності"],
  "Условия использования": ["Termeni de utilizare", "Terms of use", "Умови використання"],
  "🗑 Удалить мои данные": ["🗑 Șterge datele mele", "🗑 Delete my data", "🗑 Видалити мої дані"],
  "👤 Ваше имя": ["👤 Numele dvs.", "👤 Your name", "👤 Ваше ім'я"],
  "Как вас называть?": ["Cum să vă spunem?", "What should we call you?", "Як до вас звертатися?"],
  "Сохранить": ["Salvează", "Save", "Зберегти"],
  "Сначала укажите номер своего стола, потом нажмите кнопку Google ещё раз": [
    "Mai întâi indicați numărul mesei, apoi apăsați din nou butonul Google",
    "First enter your table number, then press the Google button again",
    "Спочатку вкажіть номер свого столу, потім натисніть кнопку Google ще раз",
  ],
  "Не удалось загрузить вход через Google — проверьте подключение к интернету и обновите страницу": [
    "Autentificarea Google nu s-a încărcat — verificați conexiunea la internet și reîncărcați pagina",
    "Google sign-in failed to load — check your internet connection and refresh the page",
    "Не вдалося завантажити вхід через Google — перевірте підключення до інтернету й оновіть сторінку",
  ],
  "Выберите стол и войдите через Google": ["Alegeți masa și conectați-vă cu Google", "Choose your table and sign in with Google", "Оберіть стіл і увійдіть через Google"],
  "Укажите номер своего стола и войдите через Google одним действием — это нужно один раз, дальше ваш стол, история заказов и избранное сохранятся.": [
    "Indicați numărul mesei și conectați-vă cu Google dintr-o singură mișcare — e nevoie doar o dată, apoi masa, istoricul comenzilor și favoritele se vor păstra.",
    "Enter your table number and sign in with Google in one step — you only need to do it once; your table, order history and favorites will be saved.",
    "Вкажіть номер свого столу й увійдіть через Google однією дією — це потрібно один раз, далі ваш стіл, історія замовлень і обране збережуться.",
  ],
  "Номер стола": ["Numărul mesei", "Table number", "Номер столу"],
  "Входим…": ["Ne conectăm…", "Signing in…", "Входимо…"],

  // --- Чек стола ---
  "💬 Сообщение от ведущего": ["💬 Mesaj de la DJ", "💬 Message from the DJ", "💬 Повідомлення від ведучого"],
  "Открыть сообщения": ["Deschide mesajele", "Open messages", "Відкрити повідомлення"],
  "Доп. столы:": ["Mese suplimentare:", "Extra tables:", "Додаткові столи:"],
  "🧾 Чек стола": ["🧾 Nota mesei", "🧾 Table bill", "🧾 Чек столу"],
  "шт. ·": ["buc. ·", "pcs ·", "шт. ·"],
  "· оплачено с баланса": ["· plătit din sold", "· paid from balance", "· оплачено з балансу"],
  "шт. ×": ["buc. ×", "pcs ×", "шт. ×"],
  "Песен:": ["Melodii:", "Songs:", "Пісень:"],
  "· Общая сумма чека:": ["· Suma totală:", "· Bill total:", "· Загальна сума чеку:"],
  "· К оплате:": ["· De plată:", "· To pay:", "· До сплати:"],

  // --- Подсказка «на экран телефона», ошибки ссылки ---
  "📲 Сохраните сайт на экран телефона — зайдёте в следующий раз одним нажатием, без QR-кода.": [
    "📲 Salvați site-ul pe ecranul telefonului — data viitoare intrați dintr-o atingere, fără cod QR.",
    "📲 Save the site to your home screen — next time you'll get in with one tap, no QR code.",
    "📲 Збережіть сайт на екран телефона — наступного разу зайдете одним натисканням, без QR-коду.",
  ],
  "Нажмите значок \"Поделиться\" внизу браузера, затем \"На экран Домой\".": [
    "Apăsați pictograma „Partajare” din josul browserului, apoi „Adaugă pe ecranul principal”.",
    "Tap the “Share” icon at the bottom of the browser, then “Add to Home Screen”.",
    "Натисніть значок «Поділитися» внизу браузера, потім «На екран Додому».",
  ],
  "Откройте меню браузера (⋮) и выберите \"Добавить на главный экран\".": [
    "Deschideți meniul browserului (⋮) și alegeți „Adaugă pe ecranul de pornire”.",
    "Open the browser menu (⋮) and choose “Add to Home screen”.",
    "Відкрийте меню браузера (⋮) і виберіть «Додати на головний екран».",
  ],
  "Понятно, скрыть": ["Am înțeles, ascunde", "Got it, hide", "Зрозуміло, сховати"],
  "Ссылка недействительна — не указан клуб. Отсканируйте QR-код на столе ещё раз.": [
    "Link nevalid — clubul nu este indicat. Scanați din nou codul QR de pe masă.",
    "Invalid link — no club specified. Scan the QR code on the table again.",
    "Посилання недійсне — не вказано клуб. Відскануйте QR-код на столі ще раз.",
  ],
  "Karaoke — заказ песни": ["Karaoke — comandă o melodie", "Karaoke — order a song", "Karaoke — замовлення пісні"],

  // --- Описания категорий (как их ввёл клуб) ---
  "Обычное караоке": ["Karaoke obișnuit", "Regular karaoke", "Звичайне караоке"],
  "Караоке с бэквокалом": ["Karaoke cu backing vocal", "Karaoke with backing vocals", "Караоке з бек-вокалом"],
  "Любой заказ послушать или спеть из интернета. Послушать — можно вне очереди. Спеть — строго по очереди.": [
    "Orice melodie de pe internet — de ascultat sau de cântat. Ascultare — se poate fără rând. Cântare — strict la rând.",
    "Any song from the internet to listen to or sing. Listening — can be out of turn. Singing — strictly in turn.",
    "Будь-яке замовлення послухати або заспівати з інтернету. Послухати — можна поза чергою. Заспівати — суворо по черзі.",
  ],
  "Заказ спеть KJ лично, или спеть с KJ дуэтом": [
    "Comandă ca KJ să cânte personal sau cântați în duet cu KJ",
    "Ask the KJ to sing, or sing a duet with the KJ",
    "Замовлення, щоб KJ заспівав особисто, або заспівати з KJ дуетом",
  ],
  "Песня вне очереди": ["Melodie fără rând", "Song out of turn", "Пісня поза чергою"],
  "Бесплатный бонус — ставит только KJ": ["Bonus gratuit — îl pune doar KJ", "Free bonus — only the KJ can add it", "Безкоштовний бонус — ставить лише KJ"],
  "Без категории": ["Fără categorie", "No category", "Без категорії"],
  "без названия": ["fără titlu", "untitled", "без назви"],

  // --- Сообщения сервера ---
  "Клуб не найден или отключён": ["Clubul nu a fost găsit sau este dezactivat", "Club not found or disabled", "Клуб не знайдено або вимкнено"],
  "Чтобы заказать песню, сначала выберите стол": ["Pentru a comanda o melodie, alegeți mai întâi masa", "To order a song, choose a table first", "Щоб замовити пісню, спочатку оберіть стіл"],
  "Чтобы заказать песню, сначала войдите через Google": [
    "Pentru a comanda o melodie, conectați-vă mai întâi cu Google",
    "To order a song, sign in with Google first",
    "Щоб замовити пісню, спочатку увійдіть через Google",
  ],
  "У вас нет доступа к заказам за этим столом — нужно быть одобренным участником группы": [
    "Nu aveți acces la comenzile acestei mese — trebuie să fiți membru aprobat al grupului",
    "You don't have access to orders at this table — you need to be an approved group member",
    "У вас немає доступу до замовлень за цим столом — потрібно бути схваленим учасником групи",
  ],
  "Эта песня уже заказана — вами или за вашим столом. Чтобы поменять категорию, откройте «Мои заказы» и нажмите «Заменить песню».": [
    "Această melodie a fost deja comandată — de dvs. sau la masa dvs. Pentru a schimba categoria, deschideți „Comenzile mele” și apăsați „Înlocuiește melodia”.",
    "This song has already been ordered — by you or at your table. To change the category, open “My orders” and tap “Replace song”.",
    "Цю пісню вже замовлено — вами або за вашим столом. Щоб змінити категорію, відкрийте «Мої замовлення» і натисніть «Замінити пісню».",
  ],
  "Пополните баланс, чтобы заказать ещё одну песню": [
    "Alimentați soldul pentru a comanda încă o melodie",
    "Top up your balance to order another song",
    "Поповніть баланс, щоб замовити ще одну пісню",
  ],
  "Изображение слишком большое": ["Imaginea este prea mare", "The image is too large", "Зображення завелике"],
  "Заявка уже отправлена, ждите решения KJ": ["Cererea a fost deja trimisă, așteptați decizia KJ", "Request already sent, wait for the KJ's decision", "Заявку вже надіслано, чекайте рішення KJ"],
  "Вы уже VIP": ["Sunteți deja VIP", "You're already VIP", "Ви вже VIP"],
  "Чтобы подать заявку на VIP, сначала сохраните профиль через Google": [
    "Pentru a cere statut VIP, salvați mai întâi profilul prin Google",
    "To apply for VIP, save your profile via Google first",
    "Щоб подати заявку на VIP, спочатку збережіть профіль через Google",
  ],
  "Запрос на пополнение доступен только VIP-гостям": [
    "Cererea de alimentare este disponibilă doar oaspeților VIP",
    "Top-up requests are available to VIP guests only",
    "Запит на поповнення доступний лише VIP-гостям",
  ],
  "Чтобы задать имя, сначала войдите через Google": ["Pentru a seta numele, conectați-vă mai întâi cu Google", "To set a name, sign in with Google first", "Щоб вказати ім'я, спочатку увійдіть через Google"],
  "Чтобы загрузить фото, сначала войдите через Google": [
    "Pentru a încărca o fotografie, conectați-vă mai întâi cu Google",
    "To upload a photo, sign in with Google first",
    "Щоб завантажити фото, спочатку увійдіть через Google",
  ],
  "Постоянный профиль не найден — нечего удалять": ["Profilul permanent nu a fost găsit — nu e nimic de șters", "No saved profile found — nothing to delete", "Постійний профіль не знайдено — нічого видаляти"],
  "Не найдено": ["Nu a fost găsit", "Not found", "Не знайдено"],
  "Это не ваше избранное": ["Aceasta nu este favorita dvs.", "This isn't your favorite", "Це не ваше обране"],
  "Услуга не найдена": ["Categoria nu a fost găsită", "Category not found", "Категорію не знайдено"],
  "Заказ не найден": ["Comanda nu a fost găsită", "Order not found", "Замовлення не знайдено"],
  "Это не ваш заказ": ["Aceasta nu este comanda dvs.", "This isn't your order", "Це не ваше замовлення"],
  "Эту песню уже нельзя заменить — заказ обрабатывается или скоро прозвучит": [
    "Această melodie nu mai poate fi înlocuită — comanda este în lucru sau va suna în curând",
    "This song can no longer be replaced — the order is being processed or will play soon",
    "Цю пісню вже не можна замінити — замовлення обробляється або скоро прозвучить",
  ],
  "Заявка по этому заказу уже отправлена — дождитесь решения KJ": [
    "O cerere pentru această comandă a fost deja trimisă — așteptați decizia KJ",
    "A request for this order was already sent — wait for the KJ's decision",
    "Заявку щодо цього замовлення вже надіслано — дочекайтеся рішення KJ",
  ],
  "Этот заказ уже нельзя отменить — он обрабатывается или уже сыгран": [
    "Această comandă nu mai poate fi anulată — este în lucru sau a fost deja cântată",
    "This order can no longer be cancelled — it's being processed or has already played",
    "Це замовлення вже не можна скасувати — воно обробляється або вже зігране",
  ],
  "Заявка не найдена": ["Cererea nu a fost găsită", "Request not found", "Заявку не знайдено"],
  "Только админ стола может одобрять заявки": ["Doar adminul mesei poate aproba cereri", "Only the table admin can approve requests", "Лише адмін столу може схвалювати заявки"],
  "Заявка уже обработана": ["Cererea a fost deja procesată", "The request has already been processed", "Заявку вже оброблено"],
  "Стол уже заполнен — заявка автоматически отклонена": [
    "Masa este deja plină — cererea a fost respinsă automat",
    "The table is already full — the request was declined automatically",
    "Стіл уже заповнений — заявку автоматично відхилено",
  ],
  "Только админ стола может отклонять заявки": ["Doar adminul mesei poate respinge cereri", "Only the table admin can decline requests", "Лише адмін столу може відхиляти заявки"],
  "Только админ стола может убирать участников": ["Doar adminul mesei poate scoate participanți", "Only the table admin can remove members", "Лише адмін столу може прибирати учасників"],
  "Нельзя выгнать самого себя — используйте выход": ["Nu vă puteți scoate singur — folosiți ieșirea", "You can't remove yourself — use leave instead", "Не можна вигнати самого себе — скористайтеся виходом"],
  "Этот гость не состоит в группе": ["Acest oaspete nu face parte din grup", "This guest isn't in the group", "Цей гість не входить до групи"],
  "Только текущий админ стола может передать права": [
    "Doar adminul actual al mesei poate transmite drepturile",
    "Only the current table admin can hand over rights",
    "Лише поточний адмін столу може передати права",
  ],
  "Вы уже админ стола": ["Sunteți deja admin masă", "You're already the table admin", "Ви вже адмін столу"],
  "Вы не состоите в группе этого стола": ["Nu faceți parte din grupul acestei mese", "You're not in this table's group", "Ви не входите до групи цього столу"],
  "Только админ стола может запросить закрытие": ["Doar adminul mesei poate cere închiderea", "Only the table admin can request closing", "Лише адмін столу може запросити закриття"],
  "Клуб не найден": ["Clubul nu a fost găsit", "Club not found", "Клуб не знайдено"],
  "club не найден": ["Clubul nu a fost găsit", "Club not found", "Клуб не знайдено"],
  "Нужно указать текст или изображение": ["Trebuie să indicați un text sau o imagine", "Enter text or add an image", "Потрібно вказати текст або зображення"],
  "Сообщение не найдено": ["Mesajul nu a fost găsit", "Message not found", "Повідомлення не знайдено"],
  "Нет доступа к этому сообщению": ["Nu aveți acces la acest mesaj", "No access to this message", "Немає доступу до цього повідомлення"],
  "Фото слишком большое": ["Fotografia este prea mare", "The photo is too large", "Фото завелике"],
  "У вас нет стола — групповой стол недоступен": ["Nu aveți masă — masa de grup nu este disponibilă", "You have no table — group table is unavailable", "У вас немає столу — груповий стіл недоступний"],
  "Распознавание скриншота отключено": ["Recunoașterea capturii este dezactivată", "Screenshot recognition is turned off", "Розпізнавання скриншота вимкнено"],
  "🗑 Очистить": ["🗑 Șterge", "🗑 Clear", "🗑 Очистити"],
  "За день": ["Pentru o zi", "For a day", "За день"],
  "За неделю": ["Pentru o săptămână", "For a week", "За тиждень"],
  "За месяц": ["Pentru o lună", "For a month", "За місяць"],
  "За год": ["Pentru un an", "For a year", "За рік"],
  "Очистить статистику: за день? Она пропадёт только здесь.": ["Ștergeți statistica pentru o zi? Dispare doar aici.", "Clear statistics for a day? It disappears only here.", "Очистити статистику за день? Вона зникне лише тут."],
  "Очистить статистику: за неделю? Она пропадёт только здесь.": ["Ștergeți statistica pentru o săptămână? Dispare doar aici.", "Clear statistics for a week? It disappears only here.", "Очистити статистику за тиждень? Вона зникне лише тут."],
  "Очистить статистику: за месяц? Она пропадёт только здесь.": ["Ștergeți statistica pentru o lună? Dispare doar aici.", "Clear statistics for a month? It disappears only here.", "Очистити статистику за місяць? Вона зникне лише тут."],
  "Очистить статистику: за год? Она пропадёт только здесь.": ["Ștergeți statistica pentru un an? Dispare doar aici.", "Clear statistics for a year? It disappears only here.", "Очистити статистику за рік? Вона зникне лише тут."],
  "Точно очистить? Вернуть будет нельзя.": ["Sigur ștergeți? Nu se va putea recupera.", "Clear for sure? It can't be undone.", "Точно очистити? Повернути буде неможливо."],
  "Такой категории нет": ["Nu există o astfel de categorie", "No such category", "Такої категорії немає"],
  "table_no обязателен — сначала выберите стол": ["Alegeți mai întâi masa", "Choose a table first", "Спочатку оберіть стіл"],
  "table_no должен быть положительным числом": ["Numărul mesei trebuie să fie un număr pozitiv", "Table number must be a positive number", "Номер столу має бути додатним числом"],
  "Клуб недоступен": ["Clubul nu este disponibil", "Club unavailable", "Клуб недоступний"],
  "Токен гостевой сессии отсутствует": ["Sesiunea lipsește — reîncărcați pagina", "Session missing — reload the page", "Сесія відсутня — перезавантажте сторінку"],
  "Срок действия токена истёк": ["Sesiunea a expirat", "Session expired", "Термін дії сесії минув"],
  "Сессия истекла, откройте ссылку заново": ["Sesiunea a expirat, deschideți linkul din nou", "Session expired, open the link again", "Сесія закінчилась, відкрийте посилання знову"],
  "Недействительный токен сессии": ["Sesiune nevalidă — reîncărcați pagina", "Invalid session — reload the page", "Недійсна сесія — перезавантажте сторінку"],
  "Недействительный токен": ["Sesiune nevalidă", "Invalid session", "Недійсна сесія"],
  "Доступ ограничен — обратитесь к диджею": ["Acces restricționat — adresați-vă DJ-ului", "Access restricted — please talk to the DJ", "Доступ обмежено — зверніться до діджея"],
  // --- Добавлено при проверке перевода (запрос 2026-10-28) ---
  "Ищем песню. Ждите...": ["Căutăm melodia. Așteptați...", "Searching for the song. Please wait...", "Шукаємо пісню. Чекайте..."],
  "Заказ по ссылке.": ["Comandă prin link.", "Ordered by link.", "Замовлення за посиланням."],
  "Категория:": ["Categorie:", "Category:", "Категорія:"],
  "Без тарифа": ["Fără tarif", "No plan", "Без тарифу"],
  "В избранное": ["La favorite", "Add to favorites", "До обраного"],
  "Важно про деньги:": ["Important despre bani:", "Important about money:", "Важливо про гроші:"],
  "Ваши права": ["Drepturile dvs.", "Your rights", "Ваші права"],
  "Временно убрать": ["Scoate temporar", "Hide temporarily", "Тимчасово прибрати"],
  "Вставьте ссылку на песню с YouTube": ["Lipiți linkul melodiei de pe YouTube", "Paste the song's YouTube link", "Вставте посилання на пісню з YouTube"],
  "Вы заказываете через Интернет": ["Comandați prin internet", "You are ordering via the Internet", "Ви замовляєте через Інтернет"],
  "Вы приняты на стол": ["Ați fost admis la masă", "You've been admitted to the table", "Вас прийнято за стіл"],
  "Вы следующий": ["Sunteți următorul", "You're next", "Ви наступний"],
  "Вы сняты со стола": ["Ați fost scos de la masă", "You've been removed from the table", "Вас знято зі столу"],
  "Гость": ["Oaspete", "Guest", "Гість"],
  "Готово": ["Gata", "Done", "Готово"],
  "Групповой стол": ["Masă de grup", "Group table", "Груповий стіл"],
  "Далее": ["Înainte", "Next", "Далі"],
  "Дети": ["Copii", "Kids", "Діти"],
  "Добавить на главный экран": ["Adaugă pe ecranul principal", "Add to Home Screen", "Додати на головний екран"],
  "Доп. столы": ["Mese suplimentare", "Extra tables", "Додаткові столи"],
  "Дополнительные": ["Suplimentare", "Extra", "Додаткові"],
  "Доступность сервиса": ["Disponibilitatea serviciului", "Service availability", "Доступність сервісу"],
  "Заказ новой песни": ["Comandă o melodie nouă", "Order a new song", "Замовити нову пісню"],
  "Заказ отправлен": ["Comanda a fost trimisă", "Order sent", "Замовлення надіслано"],
  "Заказ через скриншот": ["Comandă prin captură", "Order by screenshot", "Замовлення через скриншот"],
  "Заказать снова": ["Comandă din nou", "Order again", "Замовити знову"],
  "Заменить песню": ["Înlocuiește melodia", "Replace song", "Замінити пісню"],
  "ИИ-поиск": ["Căutare AI", "AI search", "ШІ-пошук"],
  "ИИ-поиск / Ссылка / Скриншот": ["Căutare AI / Link / Captură", "AI search / Link / Screenshot", "ШІ-пошук / Посилання / Скриншот"],
  "Интеллектуальный поиск": ["Căutare inteligentă", "Smart search", "Розумний пошук"],
  "Простой поиск": ["Căutare simplă", "Simple search", "Простий пошук"],
  "Способ поиска": ["Mod de căutare", "Search mode", "Спосіб пошуку"],
  "Интернет": ["Internet", "Internet", "Інтернет"],
  "Итого:": ["Total:", "Total:", "Разом:"],
  "Контакты": ["Contacte", "Contacts", "Контакти"],
  "Мои заказы / Избранное / История": ["Comenzile mele / Favorite / Istoric", "My orders / Favorites / History", "Мої замовлення / Обране / Історія"],
  "Назад": ["Înapoi", "Back", "Назад"],
  "Нужно одобрение KJ": ["Necesită aprobarea KJ", "Needs KJ approval", "Потрібне схвалення KJ"],
  "ОК": ["OK", "OK", "OK"],
  "Общий чат": ["Chat comun", "Group chat", "Загальний чат"],
  "Основные": ["Principale", "Main", "Основні"],
  "Отображаемое имя": ["Nume afișat", "Display name", "Відображуване ім'я"],
  "Очередь не отображается.": ["Coada nu este afișată.", "The queue is not shown.", "Черга не відображається."],
  "Очередь не отображается": ["Coada nu este afișată", "The queue is not shown", "Черга не відображається"],
  "Песен пока нет.": ["Deocamdată nu sunt melodii.", "No songs yet.", "Пісень поки немає."],
  "Песня": ["Melodia", "Song", "Пісня"],
  "По частоте": ["După frecvență", "By frequency", "За частотою"],
  "Поделиться": ["Distribuie", "Share", "Поділитися"],
  "Пожаловаться": ["Raportează", "Report", "Поскаржитися"],
  "Показывать очередь гостям": ["Arată coada oaspeților", "Show the queue to guests", "Показувати чергу гостям"],
  "Посмотреть и исправить": ["Vezi și corectează", "View and fix", "Переглянути та виправити"],
  "Предупреждение": ["Avertisment", "Warning", "Попередження"],
  "Приготовьтесь": ["Pregătiți-vă", "Get ready", "Приготуйтеся"],
  "Профиль": ["Profil", "Profile", "Профіль"],
  "Профиль и вход через Google": ["Profil și autentificare prin Google", "Profile and Google sign-in", "Профіль і вхід через Google"],
  "Сообщения": ["Mesaje", "Messages", "Повідомлення"],
  "Ссылка": ["Link", "Link", "Посилання"],
  "Стать VIP": ["Devino VIP", "Become VIP", "Стати VIP"],
  "Стол закрыт": ["Masa este închisă", "Table closed", "Стіл закрито"],
  "Удаление данных": ["Ștergerea datelor", "Data deletion", "Видалення даних"],
  "Удалить": ["Șterge", "Delete", "Видалити"],
  "Удалить мои данные": ["Șterge datele mele", "Delete my data", "Видалити мої дані"],
  "Удалить все не спетые песни? Первые две песни стола останутся.": ["Ștergeți toate melodiile necântate? Primele două melodii ale mesei vor rămâne.", "Delete all unsung songs? The table's first two songs will stay.", "Видалити всі не виспівані пісні? Перші дві пісні столу залишаться."],
  "Удалять нечего: первые две песни стола не удаляются": ["Nu e nimic de șters: primele două melodii ale mesei nu se șterg", "Nothing to delete: the table's first two songs aren't removed", "Нічого видаляти: перші дві пісні столу не видаляються"],
  "Установить": ["Instalează", "Install", "Встановити"],
  "Фильтрация истории заказов": ["Filtrarea istoricului comenzilor", "Order history filter", "Фільтрування історії замовлень"],
  "Финансы": ["Finanțe", "Finances", "Фінанси"],
  "Фото": ["Fotografie", "Photo", "Фото"],
  "Эксклюзив": ["Exclusiv", "Exclusive", "Ексклюзив"],
  "Эта? / Не эта": ["Aceasta? / Nu aceasta", "This one? / Not this one", "Ця? / Не ця"],
  "Не эта": ["Nu aceasta", "Not this one", "Не ця"],
  "Скрыть пречек": ["Ascunde precheck-ul", "Hide pre-bill", "Приховати попередній чек"],
  "🧾 Пречек": ["🧾 Precheck", "🧾 Pre-bill", "🧾 Попередній чек"],
  "🧾 Пречек стола": ["🧾 Precheck al mesei", "🧾 Table pre-bill", "🧾 Попередній чек столу"],
  "Так будет выглядеть чек, если закрыть стол сейчас. Стол не закрывается.": ["Așa va arăta nota dacă închidem masa acum. Masa nu se închide.", "This is how the bill will look if the table is closed now. The table is not closed.", "Так виглядатиме чек, якщо закрити стіл зараз. Стіл не закривається."],
  "Сначала укажите номер своего стола": ["Mai întâi indicați numărul mesei", "First enter your table number", "Спочатку вкажіть номер свого столу"],
  "Свернуть списки": ["Restrânge listele", "Collapse lists", "Згорнути списки"],
  "Скоро ваша очередь": ["Curând vine rândul dvs.", "Your turn is coming soon", "Скоро ваша черга"],
  "Успешное действие": ["Acțiune reușită", "Action successful", "Дію виконано"],
  "Какие данные мы собираем": ["Ce date colectăm", "What data we collect", "Які дані ми збираємо"],
  "Имя и почта из Google-аккаунта": ["Numele și e-mailul din contul Google", "Name and email from your Google account", "Ім'я та пошта з Google-акаунта"],
  "Кто ещё видит ваши данные": ["Cine mai vede datele dvs.", "Who else sees your data", "Хто ще бачить ваші дані"],
  "Коротко:": ["Pe scurt:", "In short:", "Коротко:"],
  "Ответственность": ["Responsabilitate", "Liability", "Відповідальність"],
  "Изменения в этом документе": ["Modificări în acest document", "Changes to this document", "Зміни в цьому документі"],
  "Изменения условий": ["Modificări ale termenilor", "Changes to the terms", "Зміни умов"],
  "Введите номер стола. Он написан на бумажке на столе, либо спросите у диджея. Далее, войдите через Google (Рекомендуем) одним действием. Доступны: Функции Vip. Бонусы и прочие преимущества. Без входа в Google всё ограничено.": ["Introduceți numărul mesei. Este scris pe hârtia de pe masă sau întrebați DJ-ul. Apoi, conectați-vă cu Google (recomandat) dintr-o singură mișcare. Sunt disponibile: funcțiile VIP. Bonusuri și alte avantaje. Fără conectare cu Google totul este limitat.", "Enter the table number. It's written on the paper on the table, or ask the DJ. Next, sign in with Google (recommended) in one tap. Available: VIP features. Bonuses and other perks. Without signing in with Google, everything is limited.", "Вкажіть номер столу. Він написаний на папірці на столі, або запитайте у діджея. Далі увійдіть через Google (рекомендуємо) однією дією. Доступні: функції VIP. Бонуси та інші переваги. Без входу через Google все обмежено."],
  "Возможность создать список избранных любимых песен.": ["Posibilitatea de a crea o listă cu melodiile preferate.", "Create a list of your favourite songs.", "Можливість створити список улюблених пісень."],
  "Возможность стать VIP-клиентом и получить доступ к VIP-функциям.": ["Posibilitatea de a deveni client VIP și de a avea acces la funcțiile VIP.", "Become a VIP client and get access to VIP features.", "Можливість стати VIP-клієнтом і отримати доступ до VIP-функцій."],
  "Войти через Google": ["Conectați-vă cu Google", "Sign in with Google", "Увійти через Google"],
  "Вход через Google": ["Conectare prin Google", "Sign in with Google", "Вхід через Google"],
  "Вы можете спокойно общаться, знакомиться, петь совместно песни. За последствия общения в этом чате вне караоке-клуба Администрация ответственности не несёт.": ["Puteți comunica liniștit, să cunoașteți oameni și să cântați împreună. Administrația nu răspunde pentru consecințele comunicării în acest chat în afara clubului de karaoke.", "Feel free to chat, get to know people and sing songs together. The administration is not responsible for the consequences of communication in this chat outside the karaoke club.", "Ви можете спокійно спілкуватися, знайомитися, співати разом пісні. Адміністрація не несе відповідальності за наслідки спілкування в цьому чаті поза караоке-клубом."],
  "Дополнительные категории": ["Categorii suplimentare", "Additional categories", "Додаткові категорії"],
  "Доступ к групповому чату.": ["Acces la chatul de grup.", "Access to the group chat.", "Доступ до групового чату."],
  "Доступ к личному профилю и сообщениям.": ["Acces la profilul personal și la mesaje.", "Access to your personal profile and messages.", "Доступ до особистого профілю та повідомлень."],
  "Доступен общий чат клуба в Telegram.": ["Chatul general al clubului este disponibil în Telegram.", "The club's general chat is available in Telegram.", "Загальний чат клубу доступний у Telegram."],
  "Доступны списки популярных песен и дуэты.": ["Sunt disponibile listele cu melodii populare și duetele.", "Popular song lists and duets are available.", "Доступні списки популярних пісень і дуети."],
  "Другая категория": ["Altă categorie", "Another category", "Інша категорія"],
  "Дуэтов пока нет.": ["Încă nu există duete.", "No duets yet.", "Дуетів поки немає."],
  "Дуэты": ["Duete", "Duets", "Дуети"],
  "Заказать песню": ["Comandă o melodie", "Order a song", "Замовити пісню"],
  "Заказы идут": ["Comenzile merg", "Orders in progress", "Замовлення йдуть"],
  "Закрыть ▲": ["Închide ▲", "Close ▲", "Закрити ▲"],
  "Запрещены для заказа жанры: Тюремная лирика, Блатная романтика.": ["Genuri interzise la comandă: lirică de închisoare, romantică de cartier.", "Genres not allowed to order: prison lyrics, criminal romance.", "Заборонені для замовлення жанри: тюремна лірика, блатна романтика."],
  "Интеллектуальном поиске": ["căutării inteligente", "smart search", "розумному пошуку"],
  "Историю": ["Istoricul", "History", "Історію"],
  "История станет доступна после первого заказа": ["Istoricul va fi disponibil după prima comandă", "History will be available after your first order", "Історія стане доступною після першого замовлення"],
  "Категория «Обычное караоке» не найдена": ["Categoria „Karaoke obișnuit” nu a fost găsită", "The \"Regular karaoke\" category was not found", "Категорію «Звичайне караоке» не знайдено"],
  "Контролировать свою очередь песен.": ["Urmăriți-vă coada de melodii.", "Track your song queue.", "Контролюйте свою чергу пісень."],
  "На один стол 2 песни.": ["Câte 2 melodii pentru o masă.", "2 songs per table.", "На один стіл 2 пісні."],
  "Нажмите значок \"Поделиться\" внизу браузера, затем \"На экран Домой\".": ["Apăsați pictograma „Distribuie” din partea de jos a browserului, apoi „Adaugă pe ecranul de start”.", "Tap the \"Share\" icon at the bottom of the browser, then \"Add to Home Screen\".", "Натисніть значок «Поділитися» внизу браузера, потім «На початковий екран»."],
  "Ничего не найдено.": ["Nimic nu a fost găsit.", "Nothing found.", "Нічого не знайдено."],
  "Номер стола, заказы песен, сообщения в чате с ведущим, VIP-баланс": ["Numărul mesei, comenzile de melodii, mesajele din chatul cu prezentatorul, soldul VIP", "Table number, song orders, messages in the chat with the host, VIP balance", "Номер столу, замовлення пісень, повідомлення в чаті з ведучим, VIP-баланс"],
  "Общий чат клуба": ["Chatul general al clubului", "Club general chat", "Загальний чат клубу"],
  "Объявления клуба, заказы песен и общение гостей": ["Anunțurile clubului, comenzile de melodii și comunicarea oaspeților", "Club announcements, song orders and guest chat", "Оголошення клубу, замовлення пісень і спілкування гостей"],
  "Ок / Отмена": ["OK / Anulează", "OK / Cancel", "Ок / Скасувати"],
  "Откройте меню браузера (⋮) и выберите \"Добавить на главный экран\".": ["Deschideți meniul browserului (⋮) și alegeți „Adaugă pe ecranul principal”.", "Open the browser menu (⋮) and choose \"Add to Home screen\".", "Відкрийте меню браузера (⋮) і виберіть «Додати на головний екран»."],
  "Открыть ▼": ["Deschide ▼", "Open ▼", "Відкрити ▼"],
  "Перейти в Google": ["Mergeți la Google", "Go to Google", "Перейти в Google"],
  "Подробнее": ["Detalii", "Details", "Детальніше"],
  "Поиск, например: Лепс": ["Căutare, de exemplu: Leps", "Search, for example: Leps", "Пошук, наприклад: Лепс"],
  "Пока пусто — добавляйте песни из \"Моих заказов\".": ["Deocamdată e gol — adăugați melodii din „Comenzile mele”.", "Empty for now — add songs from \"My orders\".", "Поки порожньо — додавайте пісні з «Моїх замовлень»."],
  "Политике конфиденциальности": ["Politica de confidențialitate", "Privacy Policy", "Політика конфіденційності"],
  "Права на контент": ["Drepturi asupra conținutului", "Content rights", "Права на контент"],
  "Правила": ["Reguli", "Rules", "Правила"],
  "Правила поведения": ["Reguli de conduită", "Code of conduct", "Правила поведінки"],
  "Предлагаем стать VIP": ["Vă propunem să deveniți VIP", "Become a VIP", "Пропонуємо стати VIP"],
  "Проект KARAOKE PRO · обновлено: 4 октября 2026": ["Proiect KARAOKE PRO · actualizat: 4 octombrie 2026", "KARAOKE PRO project · updated: October 4, 2026", "Проєкт KARAOKE PRO · оновлено: 4 жовтня 2026"],
  "Простого поиска": ["căutării simple", "simple search", "простого пошуку"],
  "С уважением, Администрация": ["Cu respect, Administrația", "Best regards, Administration", "З повагою, Адміністрація"],
  "СТРОГО по нумерации столов": ["STRICT după numerotarea meselor", "STRICTLY by table numbers", "СУВОРО за нумерацією столів"],
  "Что даёт вход через Google:": ["Ce oferă conectarea prin Google:", "What signing in with Google gives you:", "Що дає вхід через Google:"],
  "Что нужно": ["Ce trebuie", "What's needed", "Що потрібно"],
  "Что такое KARAOKE PRO": ["Ce este KARAOKE PRO", "What is KARAOKE PRO", "Що таке KARAOKE PRO"],
  "вижу уже спетые песни из прошлых визитов": ["văd melodiile deja cântate la vizitele anterioare", "see songs already sung on previous visits", "бачу вже заспівані пісні з попередніх візитів"],
  "выбор должен быть осознанным": ["alegerea trebuie să fie conștientă", "the choice should be deliberate", "вибір має бути свідомим"],
  "ждите решения ведущего": ["așteptați decizia prezentatorului", "wait for the host's decision", "чекайте рішення ведучого"],
  "заказ через скриншот": ["comandă prin captură de ecran", "order via screenshot", "замовлення через скріншот"],
  "категория": ["categorie", "category", "категорія"],
  "лей": ["lei", "lei", "лей"],
  "могу ли я сейчас заказывать": ["pot comanda acum?", "can I order now?", "чи можу я зараз замовляти"],
  "не используется": ["nu se folosește", "not used", "не використовується"],
  "не удалось прочитать": ["nu s-a putut citi", "could not read", "не вдалося прочитати"],
  "нет возможности удалить": ["nu se poate șterge", "cannot be deleted", "неможливо видалити"],
  "один раз": ["o singură dată", "once", "один раз"],
  "отправить сообщение в чат боту": ["trimiteți un mesaj în chatul botului", "send a message to the bot chat", "надіслати повідомлення в чат боту"],
  "по ссылке": ["prin link", "via link", "за посиланням"],
  "показать один раз": ["arată o singură dată", "show once", "показати один раз"],
  "самопереименование гостя": ["redenumirea oaspetelui", "guest self-renaming", "самоперейменування гостя"],
  "свернуть всю панель": ["restrânge tot panoul", "collapse the whole panel", "згорнути всю панель"],
  "скоро ваша очередь": ["curând va veni rândul dvs.", "your turn is coming soon", "скоро ваша черга"],
  "сообщения легко пропустить": ["mesajele pot fi ușor ratate", "messages are easy to miss", "повідомлення легко пропустити"],
  "сортировка по алфавиту и по частоте": ["sortare alfabetică și după frecvență", "sort alphabetically and by frequency", "сортування за алфавітом і за частотою"],
  "статус моей заявки на закрытие": ["starea cererii mele de închidere", "status of my close request", "статус моєї заявки на закриття"],
  "стать VIP": ["să devii VIP", "become VIP", "стати VIP"],
  "стол + Google": ["masă + Google", "table + Google", "стіл + Google"],
  "стол уже известен из QR": ["masa este deja cunoscută din QR", "table is already known from the QR", "стіл уже відомий з QR"],
  "— новый отдельный экран": ["— ecran nou separat", "— a new separate screen", "— новий окремий екран"],
  "— экран выбора,": ["— ecranul de alegere,", "— choice screen,", "— екран вибору,"],
  "✅ Спето": ["✅ Cântat", "✅ Sung", "✅ Заспівано"],
  "✕ Отменить": ["✕ Anulează", "✕ Cancel", "✕ Скасувати"],
  "🎚️ Смена категории": ["🎚️ Schimbare de categorie", "🎚️ Category change", "🎚️ Зміна категорії"],
  "🎶 В очереди": ["🎶 În coadă", "🎶 In queue", "🎶 У черзі"],
  "💬 Общий чат клуба": ["💬 Chatul general al clubului", "💬 Club general chat", "💬 Загальний чат клубу"],
  "📷 Фото": ["📷 Foto", "📷 Photo", "📷 Фото"],
  "🔒 Стол закрыт. Повторите вход.": ["🔒 Masa este închisă. Conectați-vă din nou.", "🔒 Table is closed. Please sign in again.", "🔒 Стіл закрито. Увійдіть знову."],
  "🔔 Звук и вибрация: вкл": ["🔔 Sunet și vibrație: pornit", "🔔 Sound and vibration: on", "🔔 Звук і вібрація: увімк."],
  "🔕 Звук и вибрация: выкл": ["🔕 Sunet și vibrație: oprit", "🔕 Sound and vibration: off", "🔕 Звук і вібрація: вимк."],
  "🗑 Удалить все не спетые": ["🗑 Șterge toate cele necântate", "🗑 Delete all unsung", "🗑 Видалити всі незаспівані"],
  "🚪 Вы сняты со стола. Войдите заново.": ["🚪 Ați fost scos de la masă. Conectați-vă din nou.", "🚪 You were removed from the table. Please sign in again.", "🚪 Вас знято зі столу. Увійдіть знову."],
  "· Запрос приоритета отправлен KJ": ["· Cerere de prioritate trimisă KJ", "· priority request sent to KJ", "· Запит пріоритету надіслано KJ"],
  "· оплачено с VIP": ["· plătit cu VIP", "· paid with VIP", "· оплачено з VIP"],
  "· ⭐ запрос приоритета ждёт KJ": ["· ⭐ cererea de prioritate așteaptă KJ", "· ⭐ priority request waiting for KJ", "· ⭐ запит пріоритету очікує KJ"],
  "Технический номер гостя": ["Numărul tehnic al oaspetelui", "Guest technical number", "Технічний номер гостя"],
  "Чего мы не собираем": ["Ce nu colectăm", "What we don't collect", "Чого ми не збираємо"],
  "Сколько хранятся данные": ["Cât timp se păstrează datele", "How long data is kept", "Скільки зберігаються дані"],
  "1. Скопируйте адрес в строке браузера:": ["1. Copiați adresa din bara browserului:", "1. Copy the address in the browser bar:", "1. Скопіюйте адресу в рядку браузера:"],
  "2. Вставьте его сюда, в приложение:": ["2. Lipiți-o aici, în aplicație:", "2. Paste it here, in the app:", "2. Вставте її сюди, в застосунок:"],
  "Открыть чат": ["Deschide chatul", "Open chat", "Відкрити чат"],
  "Спасибо, что поёте с нами!": ["Mulțumim că cântați cu noi!", "Thanks for singing with us!", "Дякуємо, що співаєте з нами!"],
  "Теперь вам доступны больше функций.": ["Acum vă sunt disponibile mai multe funcții.", "More features are now available to you.", "Тепер вам доступні більше функцій."],
  "Сохранять историю заказов и повторить трек из истории.": ["Salvați istoricul comenzilor și repetați melodia din istoric.", "Save your order history and repeat a track from it.", "Зберігайте історію замовлень і повторюйте трек з історії."],
  "У вас уже более 30 заказов. Предлагаем стать VIP-клиентом.": ["Aveți deja peste 30 de comenzi. Vă propunem să deveniți client VIP.", "You already have over 30 orders. We invite you to become a VIP client.", "У вас уже понад 30 замовлень. Пропонуємо стати VIP-клієнтом."],
  "(покажем снова через круг)": ["(vom arăta din nou după un rând)", "(we'll show it again after a round)", "(покажемо знову після кола)"],
  "А–Я": ["A–Z", "A–Z", "А–Я"],
  "Вставить скопированную ссылку": ["Lipiți linkul copiat", "Paste the copied link", "Вставити скопійоване посилання"],
  "В буфере пока нет ссылки с YouTube. Скопируйте адрес в браузере и нажмите кнопку снова.": ["Încă nu există un link YouTube în clipboard. Copiați adresa din browser și apăsați din nou butonul.", "There's no YouTube link in the clipboard yet. Copy the address in the browser and press the button again.", "У буфері обміну поки немає посилання з YouTube. Скопіюйте адресу в браузері й натисніть кнопку знову."],
  "Не удалось вставить. Вставьте ссылку вручную в поле ниже.": ["Nu s-a putut lipi. Lipiți linkul manual în câmpul de mai jos.", "Couldn't paste. Paste the link manually in the field below.", "Не вдалося вставити. Вставте посилання вручну в поле нижче."],
  "Больше не показывать": ["Nu mai afișa", "Don't show again", "Більше не показувати"],
  "Открыть YouTube": ["Deschide YouTube", "Open YouTube", "Відкрити YouTube"],
};

// Строки с подставляемыми значениями: $1, $2 — то, что меняется (%1 — только число).
const P = [
  ["⏳ Ждёт очереди · #%1", ["⏳ Așteaptă rândul · #$1", "⏳ Waiting in queue · #$1", "⏳ Чекає черги · #$1"]],
  ["Цена: $1", ["Preț: $1", "Price: $1", "Ціна: $1"]],
  ["Да, выбираю за $1 лей", ["Da, aleg pentru $1 lei", "Yes, I choose it for $1 lei", "Так, обираю за $1 лей"]],
  ["$1 передал(а) вам права — теперь вы админ стола.", [
    "$1 v-a transmis drepturile — acum sunteți admin masă.",
    "$1 handed admin rights to you — you are now the table admin.",
    "$1 передав(ла) вам права — тепер ви адмін столу.",
  ]],
  ["$1 ушёл(а) — теперь вы админ стола.", ["$1 a plecat — acum sunteți admin masă.", "$1 left — you are now the table admin.", "$1 пішов(ла) — тепер ви адмін столу."]],
  ["Принимает на стол $1.", ["La masă primește: $1.", "Admitted by: $1.", "Приймає за стіл: $1."]],
  ["🙋 Присоединиться к столу", ["🙋 Alăturați-vă mesei", "🙋 Join the table", "🙋 Приєднатися до столу"]],
  ["🙋 Присоединиться к столу %1/%2", ["🙋 Alăturați-vă mesei $1/$2", "🙋 Join table $1/$2", "🙋 Приєднатися до столу $1/$2"]],
  ["🙋 Присоединиться к столу %1", ["🙋 Alăturați-vă mesei $1", "🙋 Join table $1", "🙋 Приєднатися до столу $1"]],
  ["Вы «$1» — админ стола. Только вы разрешаете, кому сесть за стол. Чужие сесть не могут.", [
    "Dvs. „$1” sunteți admin masă. Doar dvs. permiteți cine se așază la masă. Străinii nu se pot așeza.",
    "You (“$1”) are the table admin. Only you allow who sits at the table. Strangers can't join.",
    "Ви «$1» — адмін столу. Тільки ви дозволяєте, хто сяде за стіл. Чужі сісти не можуть.",
  ]],
  ["Вы · $1", ["Dvs. · $1", "You · $1", "Ви · $1"]],
  ["Гость #%1", ["Oaspete #$1", "Guest #$1", "Гість #$1"]],
  ["Гость %1", ["Oaspete $1", "Guest $1", "Гість $1"]],
  ["🎤 Приготовьтесь! До вашей песни «$1» осталось 2 песни.", [
    "🎤 Pregătiți-vă! Până la melodia dvs. „$1” au mai rămas 2 melodii.",
    "🎤 Get ready! 2 songs left before your song “$1”.",
    "🎤 Готуйтеся! До вашої пісні «$1» залишилось 2 пісні.",
  ]],
  ["🎤 Вы следующий! Ваша песня «$1» — сразу после этой.", [
    "🎤 Sunteți următorul! Melodia dvs. „$1” urmează imediat după aceasta.",
    "🎤 You're next! Your song “$1” is right after this one.",
    "🎤 Ви наступний! Ваша пісня «$1» — одразу після цієї.",
  ]],
  ["Стол %1/%2", ["Masa $1/$2", "Table $1/$2", "Стіл $1/$2"]],
  ["Стол %1", ["Masa $1", "Table $1", "Стіл $1"]],
  ["Заказ отправлен! Ваш номер в очереди: $1.", [
    "Comanda a fost trimisă! Numărul dvs. la rând: $1.",
    "Order sent! Your place in the queue: $1.",
    "Замовлення надіслано! Ваш номер у черзі: $1.",
  ]],
  [", перед вами %1", [", înaintea dvs.: $1", ", ahead of you: $1", ", перед вами $1"]],
  ["Ошибка запроса ($1)", ["Eroare de cerere ($1)", "Request error ($1)", "Помилка запиту ($1)"]],
  ["Можно иметь не более $1 заказов одновременно — дождитесь, пока сыграет текущий", [
    "Puteți avea cel mult $1 comenzi simultan — așteptați să se cânte cea curentă",
    "You can have at most $1 orders at once — wait until the current one is played",
    "Можна мати не більше $1 замовлень одночасно — дочекайтеся, поки зіграє поточне",
  ]],
  ["Имя не должно быть длиннее $1 символов", ["Numele nu trebuie să depășească $1 caractere", "Name must not exceed $1 characters", "Ім'я не повинно бути довшим за $1 символів"]],
  ["В этом клубе $1 столов — выберите номер от 1 до $2", [
    "În acest club sunt $1 mese — alegeți un număr de la 1 la $2",
    "This club has $1 tables — choose a number from 1 to $2",
    "У цьому клубі $1 столів — оберіть номер від 1 до $2",
  ]],
  ["Не удалось подтвердить Google-токен: $1", ["Autentificarea Google nu a putut fi confirmată: $1", "Couldn't verify Google sign-in: $1", "Не вдалося підтвердити вхід Google: $1"]],
  ["Начисление KJ: +$1", ["Alimentare KJ: +$1", "KJ top-up: +$1", "Нарахування KJ: +$1"]],
  ["Списание KJ: -$1", ["Debitare KJ: -$1", "KJ charge: -$1", "Списання KJ: -$1"]],
  ["Установка баланса KJ: $1 → $2", ["Setare sold KJ: $1 → $2", "KJ balance set: $1 → $2", "Встановлення балансу KJ: $1 → $2"]],
  ["Оплата заказа #$1: $2", ["Plata comenzii #$1: $2", "Order payment #$1: $2", "Оплата замовлення #$1: $2"]],
  ["Кэшбэк за заказ #$1: $2", ["Cashback pentru comanda #$1: $2", "Cashback for order #$1: $2", "Кешбек за замовлення #$1: $2"]],
];

const norm = (s) => s.replace(/\s+/g, " ").trim();
const DN = {};
for (const k of Object.keys(D)) DN[norm(k)] = D[k];
const PR = P.map(([src, out]) => {
  const re = new RegExp(
    "^" + norm(src).replace(/[.*+?^$(){}|[\]\\]/g, "\\$&").replace(/\\\$(\d)/g, "(.+?)").replace(/%(\d)/g, "(\\d+)") + "$",
    "s",
  );
  return [re, out];
});
const CYR = /[А-Яа-яЁё]/;

// Перевести одну строку (весь текст узла целиком). Непонятное — как есть.
export function tr(text) {
  if (LANG === "ru" || typeof text !== "string" || !CYR.test(text)) return text;
  const m = text.match(/^(\s*)([\s\S]*?)(\s*)$/);
  const core = norm(m[2]);
  const i = IDX[LANG];
  let out = DN[core] ? DN[core][i] : null;
  if (out == null) {
    for (const [re, vals] of PR) {
      const mm = core.match(re);
      if (mm) {
        out = vals[i].replace(/\$(\d)/g, (_, n) => mm[Number(n)] ?? "");
        break;
      }
    }
  }
  return out == null ? text : m[1] + out + m[3];
}

// --- Перевод того, что на экране ---
const ATTRS = ["placeholder", "title", "aria-label"];
const done = new WeakMap();

function trText(node) {
  const p = node.parentNode;
  if (!p || p.nodeName === "SCRIPT" || p.nodeName === "STYLE" || p.nodeName === "TEXTAREA") return;
  const v = node.nodeValue;
  if (done.get(node) === v) return;
  const t = tr(v);
  if (t !== v) node.nodeValue = t;
  done.set(node, t);
}

function trAttrs(el) {
  for (const a of ATTRS) {
    if (el.hasAttribute && el.hasAttribute(a)) {
      const v = el.getAttribute(a);
      const t = tr(v);
      if (t !== v) el.setAttribute(a, t);
    }
  }
}

function trTree(root) {
  if (root.nodeType === 3) return trText(root);
  if (root.nodeType !== 1) return;
  trAttrs(root);
  const w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let n;
  while ((n = w.nextNode())) {
    if (n.nodeType === 3) trText(n);
    else trAttrs(n);
  }
}

export function startTranslation() {
  document.documentElement.lang = LANG === "uk" ? "uk" : LANG;
  if (LANG === "ru") return;
  document.title = tr(document.title);
  const origConfirm = window.confirm.bind(window);
  const origAlert = window.alert.bind(window);
  window.confirm = (msg) => origConfirm(tr(String(msg)));
  window.alert = (msg) => origAlert(tr(String(msg)));
  trTree(document.body);
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === "characterData") trText(m.target);
      else if (m.type === "attributes") trAttrs(m.target);
      else m.addedNodes.forEach(trTree);
    }
  }).observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ATTRS,
  });
}
