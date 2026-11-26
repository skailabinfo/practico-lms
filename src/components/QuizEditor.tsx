import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { QuizDraft } from '../server/quiz.ts';

const blank: QuizDraft = { prompt:'', options:['','','',''], correct:'', explanation:'' };

export default function QuizEditor({ initial, invalid }: { initial: QuizDraft[]; invalid?: boolean }) {
  const [questions, setQuestions] = useState(() => (initial.length ? initial : [blank]).map(
    (question, id) => ({ ...question, id }),
  ));

  function add() {
    setQuestions(current => [...current, { ...blank, id:(current.at(-1)?.id ?? 0) + 1 }]);
  }

  return (
    <section className="quiz-editor stack-small" aria-labelledby="editor-quiz" aria-describedby={invalid ? 'form-error' : undefined}>
      <h2 id="editor-quiz">Квиз</h2>
      <p className="muted">Добавьте от 2 до 4 вариантов к каждому вопросу и отметьте правильный. Для урока без квиза оставьте поля пустыми.</p>
      {questions.map((question,index) => (
        <fieldset key={question.id} className="stack-small">
          <legend>Вопрос {index+1}</legend>
          <label className="field">
            <span>Формулировка</span>
            <input name="question" defaultValue={question.prompt} maxLength={500} />
          </label>
          <div className="choices">
            {Array.from({ length:4 }, (_, option) => (
              <label key={option} className="field">
                <span>Вариант {option+1}</span>
                <input name={`options-${index}`} defaultValue={question.options[option]} maxLength={240} />
              </label>
            ))}
          </div>
          <label className="field">
            <span>Правильный ответ</span>
            <select name={`correct-${index}`} defaultValue={question.correct}>
              <option value="">Выберите вариант</option>
              {[0,1,2,3].map(option => <option key={option} value={option}>Вариант {option+1}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Пояснение после сдачи</span>
            <textarea name={`explanation-${index}`} defaultValue={question.explanation} maxLength={1200} rows={2} />
          </label>
          {questions.length > 1 && <button className="remove" type="button" onClick={() => setQuestions(
            current => current.filter(item => item.id !== question.id),
          )}>Убрать вопрос {index+1}</button>}
        </fieldset>
      ))}
      <button type="button" className="button secondary" onClick={add} disabled={questions.length >= 20}>
        <Plus size={16} aria-hidden="true" /> Добавить вопрос
      </button>
    </section>
  );
}
