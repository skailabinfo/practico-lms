# Practico LMS

Русскоязычный кабинет участника и админка курса. За основу взяты раздел 2 хендоффа, Practico `docs/design/STYLE.md`, `src/styles/global.css`, опубликованная программа `/aicourse` и оригинальный логотип.

Белое полотно, фон #F5F8FC, графит #1E1E1E, вторичный текст #626773. #0080FF для фирменных маркеров, #005FCC для ссылок и CTA с белым текстом, #5243C3 для фокуса, #E9F1FC для текущего урока, #E9FCF0 для результата. Manrope в заголовках, Inter в интерфейсе. Контейнер 1200 px, панели 20–24 px, поля 8–10 px, цели касания от 44 px. Оригинальный PNG 477 × 131.

Программа читается вертикально. Уроки отделены линиями, состояния подписаны словами. Lesson Path 43995 дает различие пройденного, следующего и закрытого. Onboarding Timeline 29486 дает компактную вертикальную связь маркера с текстом. Даты, статусы и переносы определяет сама программа LMS.

В уроке программа слева на широких экранах, ниже 960 px доступна через компактный раскрываемый блок. Видео, конспект и квиз имеют собственные ссылки и показываются по одному. Поля имеют видимые подписи, фокус фиолетовый, результат объявляется через status, конспект ограничен 760 px. Админка использует ту же шапку, поля и кнопки. Используем реальные состояния данных и короткие подписи.

Редактор урока использует общие поля и кнопки. Конспект в Markdown или HTML и серверный предпросмотр расположены рядом на широком экране. На телефоне между ними переключаются видимые элементы управления. Статус черновика и номер опубликованной редакции показаны у заголовка.
HTML-конспект со своим CSS отображается в отдельном документе с тем же предпросмотром в админке и уроком у участника.

Календарь курса объединяет даты открытия уроков и встречи выбранной группы. Месячная сетка отмечает дни с событиями; точное время и Zoom-ссылка находятся в повестке. Ближайшая встреча видна из урока и программы.
В админке даты открытия уроков и встречи редактируются рядом в календаре выбранной группы. Из строки урока можно начать создание Zoom-встречи с уже выбранным уроком.
Предпросмотр полного черновика использует вкладки и материалы экрана участника. Редактор открывается отдельной ссылкой, а одобрение публикует именно просмотренную версию.

Экран входа использует компактную форму с постоянными подписями и одной основной кнопкой. На широком экране рядом находится декоративная студийная композиция из синего оптического стекла и светлой бумаги в стиле изображений Practico. На телефоне форма занимает весь экран входа.

### Иллюстрация входа

Встроенный ImageGen. Оптимизированный файл `public/brand/login-study.webp`.

> Use case: product-mockup. Create ONE original, photorealistic vertical 4:5 studio still-life artwork for the desktop sign-in panel of Practico, a Russian practical AI education brand. No text, logos, lettering, symbols, people, typography, UI, or watermark. A physical sculptural open notebook, simplified to two to four gently curved full-width sheets made of thick optically clear blue glass and white vellum, floating just a little above a pale cool-gray studio surface. One cobalt-blue glass sheet with precise bevels and glossy thin highlight lines (#0080FF family), remaining translucent ice blue and white. Elegant geometry, clear readable silhouette, rich blue refracted caustics falling below and to the right. Soft daylight from upper left, refined editorial product photography, authentic material imperfections and quiet composition. Background seamless ice-blue-gray to near white, light overall with the saturated object as the single accent. Set the artwork slightly below vertical midpoint, framing the whole sculpture with generous space around, designed to crop a little on the sides and still keep the full subject. No designs that imitate any existing brand artifact. A subtle learning metaphor through the open pages. High-end, coordinated with white surfaces, Manrope typography and a concise blue login form outside the image.
