---
version: alpha
name: DALACOM
description: >-
  Фирменный стиль DALACOM для рабочих интерфейсов оператора связи: светлый, тёплый, изумрудный.
  Эмблема — буква D из изумрудного стекла (web/public/brand/d-emblem.webp), логотип — wordmark.webp.
  Значения сняты с дашборда «Технический учёт сети и терминального оборудования» (web/src/*.css).
colors:
  primary: "#0A5C3D"
  primary-light: "#127A4E"
  primary-dark: "#06452F"
  primary-deep: "#04301F"
  accent: "#40C84B"
  accent-soft: "#BFE8C2"
  brand-emerald: "#06452F"
  brand-glass: "#40C84B"
  brand-teal: "#004B59"
  brand-cream: "#FBF0E0"
  brand-peach: "#FFD2A0"
  canvas: "#FDF8F0"
  surface: "#FFFFFF"
  surface-soft: "#FBF6EE"
  surface-tint: "#E9F5EA"
  table-head: "#FDF9F2"
  ink: "#0F2629"
  text: "#1B2727"
  muted: "#4A5F5D"
  muted-2: "#87958F"
  hairline: "#E9E2D5"
  hairline-soft: "#F1ECE2"
  on-primary: "#FFFFFF"
  success: "#11A35A"
  success-bg: "#E6F7EE"
  warning: "#B86E1E"
  warning-bg: "#FFF3D6"
  danger: "#D92D33"
  danger-bg: "#FFF0F0"
  alert: "#E5484D"
  neutral: "#6B7890"
  neutral-bg: "#F1F4F8"
typography:
  display:
    fontFamily: Geologica
    fontSize: 30px
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: -0.01em
  title:
    fontFamily: Geologica
    fontSize: 26px
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: -0.01em
  heading:
    fontFamily: Geologica
    fontSize: 18px
    fontWeight: 600
    lineHeight: 1.2
  subheading:
    fontFamily: Geologica
    fontSize: 16px
    fontWeight: 600
    lineHeight: 1.25
  body:
    fontFamily: Golos Text
    fontSize: 14.5px
    fontWeight: 400
    lineHeight: 1.45
  body-strong:
    fontFamily: Golos Text
    fontSize: 14.5px
    fontWeight: 600
    lineHeight: 1.45
  nav:
    fontFamily: Golos Text
    fontSize: 15px
    fontWeight: 500
    lineHeight: 1.2
  button:
    fontFamily: Golos Text
    fontSize: 14.5px
    fontWeight: 600
    lineHeight: 1
  table:
    fontFamily: Golos Text
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: Golos Text
    fontSize: 12.5px
    fontWeight: 600
    lineHeight: 1.45
  caption:
    fontFamily: Golos Text
    fontSize: 12.5px
    fontWeight: 400
    lineHeight: 1.45
  mono:
    fontFamily: IBM Plex Mono
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.45
  counter:
    fontFamily: Geologica
    fontSize: 12px
    fontWeight: 600
    lineHeight: 1
rounded:
  xs: 8px
  sm: 12px
  nav: 14px
  md: 20px
  lg: 24px
  pill: 9999px
spacing:
  xxs: 4px
  xs: 8px
  sm: 12px
  md: 16px
  lg: 20px
  xl: 28px
  section: 56px
  header: 64px
  control: 42px
  control-sm: 36px
components:
  page:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.text}"
    typography: "{typography.body}"
  banner:
    backgroundColor: "{colors.primary-deep}"
    textColor: "{colors.on-primary}"
    typography: "{typography.display}"
    rounded: "{rounded.lg}"
  button-primary-hover:
    backgroundColor: "{colors.primary-light}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.pill}"
  button-primary-pressed:
    backgroundColor: "{colors.primary-dark}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.pill}"
  focus-ring:
    backgroundColor: "{colors.accent}"
  tab-indicator:
    backgroundColor: "{colors.accent-soft}"
  divider:
    backgroundColor: "{colors.hairline}"
  nav-item-hover:
    backgroundColor: "{colors.surface-soft}"
    textColor: "{colors.ink}"
    rounded: "{rounded.nav}"
  kicker:
    textColor: "{colors.muted-2}"
    typography: "{typography.caption}"
  attention-badge:
    backgroundColor: "{colors.alert}"
    textColor: "{colors.on-primary}"
    typography: "{typography.counter}"
    rounded: "{rounded.pill}"
  status-neutral:
    backgroundColor: "{colors.neutral-bg}"
    textColor: "{colors.neutral}"
    rounded: "{rounded.xs}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.button}"
    rounded: "{rounded.pill}"
    padding: 0 18px
    height: 42px
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.pill}"
    padding: 0 18px
    height: 42px
  button-small:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.button}"
    rounded: "{rounded.pill}"
    padding: 0 14px
    height: 36px
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.md}"
    padding: 20px 22px
  nav-item:
    textColor: "{colors.ink}"
    typography: "{typography.nav}"
    rounded: "{rounded.nav}"
    padding: 0 12px 0 16px
    height: 46px
  nav-item-active:
    backgroundColor: "{colors.surface-tint}"
    textColor: "{colors.primary}"
    typography: "{typography.nav}"
    rounded: "{rounded.nav}"
    height: 46px
  segmented-item:
    textColor: "{colors.muted}"
    typography: "{typography.label}"
    rounded: "{rounded.pill}"
    padding: 0 14px
    height: 34px
  segmented-item-active:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    height: 34px
  table-header:
    backgroundColor: "{colors.table-head}"
    textColor: "{colors.muted}"
    typography: "{typography.label}"
    padding: 12px 16px
  table-cell:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.table}"
    padding: 14px 16px
  counter-badge:
    backgroundColor: "{colors.hairline-soft}"
    textColor: "{colors.muted}"
    typography: "{typography.counter}"
    rounded: "{rounded.pill}"
    padding: 0 6px
    height: 20px
  status-success:
    backgroundColor: "{colors.success-bg}"
    textColor: "{colors.success}"
    rounded: "{rounded.xs}"
  status-warning:
    backgroundColor: "{colors.warning-bg}"
    textColor: "{colors.warning}"
    rounded: "{rounded.xs}"
  status-danger:
    backgroundColor: "{colors.danger-bg}"
    textColor: "{colors.danger}"
    rounded: "{rounded.xs}"
  identifier:
    textColor: "{colors.primary}"
    typography: "{typography.mono}"
  header:
    backgroundColor: "{colors.surface}"
    height: 64px
---

## Overview

DALACOM — рабочий инструмент оператора связи, а не витрина. Стиль светлый и спокойный: тёплый кремовый фон (`canvas`), белые карточки со скруглением 20 px и мягкой изумрудной тенью, один фирменный изумрудный для действий и выделения; знак — стеклянная буква D. Заголовки — Geologica (плотный, современный гротеск), текст — Golos Text, все номера, ID, серийники и порты — IBM Plex Mono. Шрифты покрывают казахские буквы Ә Ғ Қ Ң Ө Ұ Ү Һ І — интерфейс двуязычный (ҚАЗ / РУС).

Характер: «чисто, как в хорошем банковском приложении». Никаких тёмных тем по умолчанию, неоновых градиентов и декоративных иллюстраций. Цвет несёт смысл: изумрудный — бренд, действие и выбор, зелёный — свободно / работает, янтарный — резерв / требует внимания, красный — авария / ошибка.

## Colors

- **Фирменная палитра (с логотипа):** изумрудный `#06452F`, зелёное стекло `#40C84B`, бирюзовый `#004B59`, кремовый `#FBF0E0`, персиковый `#FFD2A0`. Все рабочие оттенки ниже выведены из неё.
- **primary `#0A5C3D`** — основной изумрудный: главная кнопка, ссылки, активный пункт меню, ID в моноширинном шрифте (на белом 8,0 : 1). Градиент главной кнопки — от `primary-light #127A4E` к `primary-dark #06452F`; белый текст на `#127A4E` — 5,4 : 1.
- **primary-dark `#06452F`, primary-deep `#04301F`** — нажатие, тёмные заголовки на светлом.
- **accent `#40C84B` (зелёное стекло)** — только декор: блик, кольцо фокуса, волны сигнала, полоса активной вкладки. **Не для текста**: на белом 2,2 : 1. `accent-soft #BFE8C2` — подсветка.
- **brand-teal `#004B59`** — «инфо» и тёмные плашки; на белом 9,8 : 1.
- **Поверхности:** `canvas #FDF8F0` — тёплый кремовый фон страницы; `surface #FFFFFF` — карточки, шапка, меню; `surface-soft #FBF6EE` — наведение; `surface-tint #E9F5EA` — активный пункт меню.
- **Текст:** `ink #0F2629` — заголовки (на фоне 14,9 : 1); `text #1B2727` — основной; `muted #4A5F5D` — второстепенный (6,4 : 1); `muted-2 #87958F` — только крупные подписи и иконки (3,1 : 1).
- **Линии:** `hairline #E9E2D5` — рамки карточек и меню; `hairline-soft #F1ECE2` — разделители строк, фон счётчиков.
- **Состояния (пары цвет + фон):** success `#11A35A`/`#E6F7EE` — свободно, работает; warning `#B86E1E`/`#FFF3D6` — резерв, требует проверки; danger `#D92D33`/`#FFF0F0` — авария, ошибка; neutral `#6B7890`/`#F1F4F8` — не заведено, неактивно. `alert #E5484D` — красный счётчик «требует внимания» и полоса слева у проблемной строки таблицы.

## Brand Mark

- **Эмблема** — буква D из изумрудного стекла: `web/public/brand/d-emblem.webp` (706×457, прозрачный фон). Форму, пропорции, оттенок, стеклянную фактуру и блики **не менять**: только масштаб. Не перекрашивать, не обводить, не класть на пёстрый фон.
- **Логотип DALACOM** (D + ALACOM) — `wordmark.webp` (815×133): там, где нужно название компании (шапка, вход, баннер). Высота в шапке 30 px (телефон 24 px), на входе 34 px.
- **Только эмблема D** — где нужен знак без названия: favicon (`icon-32/192/180/512.png`), экран загрузки, водяной знак.
- **Интро** — `web/src/intro/` (Three.js): село → волны сигнала от вышки → стеклянная лента вокруг села → лента превращается в D → DALACOM → блик → логотип встаёт в шапку. Один раз за сессию вкладки, только на главной, пропуск кликом / Esc / кнопкой, при `prefers-reduced-motion` и без WebGL — не показывается.

## Typography

| Токен | Шрифт | Размер / вес | Где |
|---|---|---|---|
| display | Geologica | 30 px / 700, −0.01em | заголовок раздела («Диспетчерская»), большие цифры счётчиков |
| title | Geologica | 26 px / 700 | заголовок карточки объекта (заказ, устройство) |
| heading | Geologica | 18 px / 600 | заголовок блока внутри страницы |
| subheading | Geologica | 16 px / 600 | заголовок карточки |
| body | Golos Text | 14.5 px / 400, 1.45 | основной текст |
| nav | Golos Text | 15 px / 500 (активный 600) | меню слева |
| button | Golos Text | 14.5 px / 600 | кнопки |
| table | Golos Text | 14 px / 400 | ячейки таблиц |
| label / caption | Golos Text | 12.5 px / 600 / 400 | шапка таблицы, подписи над значениями |
| mono | IBM Plex Mono | 13 px / 400–600 | ORD-0802, DAL-ONT-001, ORK-01-P03, координаты |

Цифры в таблицах и счётчиках — `font-variant-numeric: tabular-nums`. Кавычки — «ёлочки», многоточие — «…».

## Layout

- Шапка 64 px, белая, с тонкой нижней линией; слева логотип и название модуля, справа поиск, статус «Онлайн», переключатель ҚАЗ / РУС.
- Меню слева — белая колонка ~215 px с тонкой линией слева; пункты высотой 46 px, группы с подписями капсом («РАБОТА», «УЧЁТ», «КОНТРОЛЬ»), счётчики-пилюли справа.
- Контент — отступы 20 px сверху, 28 px по бокам, максимальная ширина 1520 px. Сетка 4/8 px: отступы 4, 8, 12, 16, 20, 28.
- Карточки идут сверху вниз с промежутком 16 px; внутри — 20×22 px.
- Таблицы на всю ширину карточки, шапка таблицы липкая.
- Важное — без прокрутки на экране 1366×768 (проверяется автотестом).

## Elevation & Depth

Тени мягкие, синеватые, почти незаметные:
- карточка: `0 1px 2px rgba(11,40,90,.05), 0 14px 32px -20px rgba(11,40,90,.28)`;
- плавающие элементы карты, выбранный сегмент: `0 2px 8px -2px rgba(11,40,90,.2)`;
- главная кнопка: `0 10px 24px -10px rgba(10,86,196,.6)` + внутренний блик сверху.
Глубину в основном дают белые карточки на тёплом кремовом фоне, а не тени.

## Shapes

Скругления: 8 px — мелкие плашки статусов и клетки квартир; 12 px — поля и небольшие блоки; 14 px — правый край пункта меню; 20 px — карточки; 24 px — баннеры; пилюля (999 px) — кнопки, переключатели, чипы, счётчики. Прямых углов у интерактивных элементов нет.

## Motion & Micro-interaction

Спокойно и быстро: 150–250 ms, кривая `cubic-bezier(.2,.8,.2,1)`. Наведение на пункт меню — фон `surface-soft` и сдвиг текста на 4 px; выбранный сегмент «приподнимается» белым с тенью; элементы карты при выборе масштабируются до 1.2–1.25. Анимируются только `transform`, `opacity`, `background`, `color`. При `prefers-reduced-motion` движение отключается.

## Voice & Content Strategy

Коротко, по делу, по-русски и по-казахски. Каждая проблема сопровождается следующим шагом и ответственным: «Ошибка активации услуги → Проверить регистрацию ONT на OLT → Сетевой блок». Статусы — человеческими словами («Требуется проверка адреса», «Занят», «Свободен»), технические ID — моноширинным шрифтом и копируются по клику. Без восклицательных знаков и маркетинга.

## Components

- **Кнопки.** Главная — капсула 42 px с синим градиентом и белым текстом; вторичная — белая капсула с рамкой `rgba(11,21,38,.1)`; маленькая — 36 px. Иконка 17 px слева, промежуток 8 px.
- **Меню.** Пункт 46 px, текст `ink`, иконка `muted-2`; активный — изумрудный текст 600, изумрудная линия слева 2 px, фон `surface-tint` градиентом вправо, скругление справа 14 px.
- **Сегментированный переключатель.** Серая капсула-подложка `rgba(11,21,38,.05)` с отступом 4 px; пункты 34 px; выбранный — белая капсула с тенью.
- **Карточка.** Белая, рамка `hairline`, скругление 20 px, мягкая тень. Над значениями — «кикер» 12.5 px цвета `muted-2`.
- **Счётчики-плитки** («19 Все», «7 В работе»): белая карточка 150×80 px, цифра Geologica 30 px, подпись 14.5 px; выбранная — изумрудная рамка и полоса снизу.
- **Таблица.** Шапка `table-head`, 12.5 px / 600 / `muted`; ячейки 14 px, отступы 14×16; проблемная строка — бледно-красный фон и полоса 4 px `alert` слева; номер заказа — `identifier` (моно, изумрудный).
- **Статусы.** Плашки 8 px со скруглением: success / warning / danger / neutral — цвет текста + бледный фон той же гаммы.
- **Счётчик в меню** — пилюля 20 px, `hairline-soft` и `muted`; «требует внимания» — красный `alert` с белым текстом.
- **Метки карты** — круг 34 px с белой обводкой 3 px и буквой (Д, К, O, S); частные дома — квадрат 14 px.

## Do's and Don'ts

**Делать**
- Один изумрудный для действий и выбора; цвета состояний — только для смысла.
- Белые карточки на светлом фоне, скругление 20 px, мягкая изумрудная тень.
- ID, номера портов, серийники, координаты — IBM Plex Mono.
- У каждой проблемы — следующий шаг и ответственный.
- Видимый фокус (`outline` 3 px `rgba(11,107,219,.45)`), подписи у полей, `aria-label` у кнопок-иконок.
- Проверять вёрстку на 1366×768 и на телефоне 390 px.

**Не делать**
- Тёмная тема по умолчанию, неон, «стеклянные» градиенты, эмодзи в интерфейсе.
- Красный и зелёный как украшение.
- Прямоугольные кнопки и острые углы у карточек.
- Цвет как единственный носитель смысла: всегда добавлять подпись или иконку.
- Шрифты, кроме Geologica / Golos Text / IBM Plex Mono.

## Known Gaps

Проверка `npx -p @google/design.md designmd lint DESIGN.md` (0 ошибок) находит 6 пар «текст / фон» с контрастом ниже WCAG AA 4.5:1. Это фактические цвета дашборда, в файле они сохранены как есть. Ближайшие тона, проходящие AA, если бренд решит поправить:

| Компонент | Сейчас | Контраст | Вариант AA | Контраст |
|---|---|---|---|---|
| status-success (текст на `#E6F7EE`) | `#11A35A` | 2.95 | `#0D8047` | 4.51 |
| status-warning (текст на `#FFF3D6`) | `#B86E1E` | 3.60 | `#A1601A` | 4.53 |
| status-danger (текст на `#FFF0F0`) | `#D92D33` | 4.34 | `#D42C31` | 4.51 |
| status-neutral (текст на `#F1F4F8`) | `#6B7890` | 4.04 | `#647087` | 4.52 |
| attention-badge (белый текст на фоне) | `#E5484D` | 3.91 | `#D24246` | 4.56 |
| button-primary-hover (белый текст на фоне) | `#127A4E` | 5.36 | `#127A4E` | 5.36 |

Движение (длительности 150–250 ms, кривая `cubic-bezier(.2,.8,.2,1)`) описано текстом в разделе Motion: текущая версия CLI не принимает ключ `motion` в токенах.
