import { quizLimits } from '../lib/quiz-format.ts';
import { maxNotesLength } from './notes.ts';

export const notesGuidance = `Для оформленного конспекта выбери html (до ${maxNotesLength.html} символов): встроенный CSS, таблицы, карточки и details/summary. Для текстового конспекта выбери markdown (до ${maxNotesLength.markdown} символов). HTML в Markdown выводится текстом. JavaScript, SVG, внешние стили и iframe в конспектах недоступны. Квиз передавай в quiz, видео YouTube в video.`;

export const authoringInstructions = [
  'При подготовке урока Practico вызови get_authoring_guide. Сам подготовь материалы по теме, презентации или транскрипту и сохрани их инструментами Practico. Не проси человека переносить код или выбирать технический формат.',
  notesGuidance,
  'Найди курс и урок через list_courses и list_lessons. Создавай новый курс только по запросу. Если название неоднозначно, уточни курс или урок.',
  'Для нового урока используй create_lesson. Для правки сначала вызови get_lesson и передай editToken и только измененные поля в update_lesson. При конфликте перечитай урок и сохрани чужие правки. При пересечении изменений уточни намерение.',
  'После записи прочитай get_lesson и сверь editToken и запрошенные изменения. При потере ответа на создание сначала проверь список уроков. Верни previewUrl сохраненного черновика для проверки. Для публикации нужно явное подтверждение администратора. Если доступен publish_lesson, передай проверенный editToken. Иначе используй предпросмотр в кабинете.',
].join('\n');

export const authoringGuide = {
  workflow:authoringInstructions,
  notes:{
    html:{
      maxLength:maxNotesLength.html,
      layout:'Используй HTML-фрагмент с CSS внутри <style> или атрибута style. В конспекте свое окружение стилей. Для схем подходят HTML/CSS, для раскрытия примеров — details/summary. Делай таблицы прокручиваемыми на узком экране.',
      media:'Изображения встраивай через <img alt="…"> с data URL в base64. Допустимы PNG, JPEG, GIF, WebP и AVIF. Учитывай размер изображения в общем лимите конспекта. Ссылки могут вести на HTTPS, mailto: или #якорь.',
      constraints:'Скрипты, обработчики событий, формы, SVG, iframe и загрузка внешних изображений, CSS или шрифтов недоступны.',
      design:'Светлый фон, темный основной текст, синий акцент Practico. Используй Manrope при наличии и системный шрифт как запасной. Адаптируй разделы к исходному материалу. Замени все примеры текста из шаблона.',
      template:`<style>
.handout { max-width: 760px; margin: 0 auto; color: #1E1E1E; font: 1rem/1.65 Manrope, system-ui, sans-serif; }
.handout h2, .handout h3 { line-height: 1.25; }
.handout a, .handout summary { color: #005FCC; }
.handout aside { padding: 1rem 1.25rem; border-radius: 10px; background: #E9F1FC; }
</style>
<article class="handout">
  <h2>Тема занятия</h2>
  <p>Что участник сможет сделать после занятия.</p>
  <h3>Пример</h3>
  <p>Разбор ситуации из материала занятия.</p>
  <aside><strong>Практика</strong><p>Задание и критерий готовности.</p></aside>
  <details><summary>Проверить себя</summary><p>Разбор решения.</p></details>
</article>`,
    },
    markdown:{
      maxLength:maxNotesLength.markdown,
      features:'Заголовки, списки, таблицы, цитаты, явные ссылки и блоки кода. Изображения отключены. Для оформления через CSS выбери HTML.',
    },
  },
  video:'Используй предоставленную ссылку YouTube. Если видео не предоставлено, пропусти поле.',
  quiz:`Составляй до ${quizLimits.questions} вопросов по материалу. Укажи kind. Для single нужны options и correctIndex с нуля. Для multiple нужны options и correctIndices со всеми правильными индексами. Для boolean передай correctIndex 0 для «Верно» или 1 для «Неверно». Для text и long ответ оценивает преподаватель. Для matching передай pairs из объектов left и right. Для exact передай accepted с эталонами автопроверки. У вопроса может быть 1-${quizLimits.points} баллов в points и пояснение в explanation. Допустимо до ${quizLimits.choices} вариантов ответа. Передавай весь квиз при правке. Пустой список убирает квиз.`,
};
