---
name: practico-lesson
description: Creates or revises a complete Practico LMS lesson from a chat brief, with a designed HTML or Markdown handout, a supplied YouTube link, a quiz, and an admin approval preview.
---

# Подготовка урока Practico

Если пользователь подключил MCP Practico, найди курс через `list_courses` и урок через `list_lessons`. Сохрани новый урок через `create_lesson`. Для правки прочитай `get_lesson` и передай его `editToken` вместе с измененными полями в `update_lesson`. Передай конспект в `notes` с полями `format` и `content`, а индекс ответа в квизе в числовом поле `correctIndex`, начиная с нуля. При конфликте перечитай урок. Верни администратору `previewUrl` для одобрения.

При работе с локальной копией без MCP используй команды ниже из репозитория Practico LMS.

1. Найди курс через `npm run --silent lesson -- courses`. Для правки найди урок через `npm run --silent lesson -- lessons COURSE_ID` и прочитай его черновик через `npm run --silent lesson -- show COURSE_ID LESSON_ID`. Сохрани возвращенный `editToken`. При нескольких одноименных курсах уточни нужный.
2. Создай конспект, подходящий аудитории и задаче. Для оформления используй HTML с встроенным CSS и палитрой Practico из `.21st/design.json`. Формулируй практическое задание и вопросы по материалу. Используй ссылку YouTube, которую предоставил пользователь. При обновлении сохраняй поля, которых запрос не касается.
3. Сохрани HTML/Markdown и JSON рядом в `.local/authoring/`. JSON для полного урока:

   ```json
   {
     "title": "Название урока",
     "notesFile": "notes.html",
     "video": "https://www.youtube.com/watch?v=…",
     "quiz": [{"prompt":"Вопрос","options":["Ответ 1","Ответ 2"],"correct":"0","explanation":"Почему этот ответ верен"}]
   }
   ```

   Индекс правильного варианта начинается с нуля и передается строкой. При обновлении добавь в JSON исходный `editToken`. Команда принимает отдельные изменяемые поля и сохраняет остальные.
4. Выполни `npm run --silent lesson -- draft COURSE_ID PATH_TO_JSON`. Для обновления добавь `LESSON_ID` последним аргументом. При конфликте версии перечитай текущий черновик и согласуй пересекающиеся правки.
5. Открой `previewUrl` из ответа в браузере, если доступен админский сеанс, и дай ссылку в чат. Администратор одобряет публикацию в предпросмотре.
