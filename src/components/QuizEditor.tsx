import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ArrowDown, ArrowUp, Copy, Plus, Trash2 } from 'lucide-react';
import { booleanChoices, questionKinds, quizLimits, type QuestionKind, type QuizDraft } from '../lib/quiz-format.ts';

type EditorQuestion = QuizDraft & { id: number; pointsInput: string };
const blank: QuizDraft = {prompt:'',options:['','','',''],correct:'',explanation:''};

function editorQuestion(question: QuizDraft, id: number): EditorQuestion {
  const options = question.kind === 'boolean' ? booleanChoices : question.options;
  return {...question,kind:question.kind==='text' && question.accepted?.length ? 'exact' : question.kind,id,options:[...options],pointsInput:String(question.points ?? 1)};
}

export default function QuizEditor({initial, invalid, heading = 'Квиз'}: {initial: QuizDraft[]; invalid?: boolean; heading?: string}) {
  const [questions,setQuestions] = useState(() => (initial.length ? initial : [blank]).map(editorQuestion));
  const sequence = useRef(questions.length);
  const [ready,setReady] = useState(false);
  useEffect(() => setReady(true),[]);

  function update(id: number, change: Partial<EditorQuestion>) {
    setQuestions(items => items.map(item => item.id === id ? {...item,...change} : item));
  }

  function insert(question: QuizDraft, after?: number) {
    const id = sequence.current++;
    flushSync(() => setQuestions(items => {
      const next = [...items];
      next.splice(after === undefined ? items.length : after+1,0,editorQuestion(question,id));
      return next;
    }));
    document.getElementById('question-'+id)?.focus();
  }

  function move(from: number, to: number) {
    setQuestions(items => {
      const next = [...items];
      [next[from],next[to]] = [next[to],next[from]];
      return next;
    });
  }

  function changeType(question: EditorQuestion, kind: QuestionKind) {
    const wasChoice = question.kind === undefined || question.kind === 'single' || question.kind === 'multiple';
    const isChoice = kind === 'single' || kind === 'multiple';
    update(question.id,{kind,accepted:kind==='exact' ? question.accepted : undefined,
      pairs:kind==='matching' ? question.pairs ?? [{left:'',right:''},{left:'',right:''}] : undefined, options:isChoice && wasChoice ? question.options : [...blank.options],correct:'',correctChoices:[]});
  }

  function removeChoice(question: EditorQuestion, index: number) {
    const options = question.options.filter((_,i) => i !== index);
    const shift = (choice: string) => Number(choice) > index ? String(Number(choice)-1) : choice;
    const correct = question.correct === String(index) ? '' : shift(question.correct);
    const correctChoices = (question.correctChoices ?? []).filter(choice => choice !== String(index)).map(shift);
    update(question.id,{options,correct,correctChoices});
  }

  return (
    <section className="quiz-editor stack" aria-labelledby="editor-quiz" aria-busy={!ready} aria-describedby={invalid ? 'form-error' : undefined}>
      <header className="toolbar">
        <h2 id="editor-quiz">{heading}</h2>
        <span className="hint" aria-live="polite">{ready ? `${questions.length} из ${quizLimits.questions} вопросов` : 'Открываем редактор квиза…'}</span>
      </header>
      {questions.length === 0 && <p className="muted">Добавьте вопрос, чтобы начать.</p>}
      {questions.map((question,index) => {
        const kind = question.kind ?? 'single';
        const number = index+1;
        const options = kind === 'boolean' ? booleanChoices : question.options;
        const correctName = 'correct-'+index;
        const checked = question.correctChoices ?? [];
        return <fieldset key={question.id} className="stack quiz-editor-question" inert={!ready}>
          <legend>Вопрос {number}</legend>
          <div className="quiz-editor-tools">
            <span className="meta">{questionKinds[kind]}</span>
            <div className="actions">
              <button className="quiz-icon-button" type="button" aria-label={'Поднять вопрос '+number} disabled={index===0} onClick={() => move(index,index-1)}><ArrowUp size={16} aria-hidden="true"/></button>
              <button className="quiz-icon-button" type="button" aria-label={'Опустить вопрос '+number} disabled={number===questions.length} onClick={() => move(index,index+1)}><ArrowDown size={16} aria-hidden="true"/></button>
              <button className="quiz-icon-button" type="button" aria-label={'Дублировать вопрос '+number} disabled={questions.length>=quizLimits.questions} onClick={() => insert({...question,points:Number(question.pointsInput)},index)}><Copy size={16} aria-hidden="true"/></button>
              <button className="quiz-icon-button" type="button" aria-label={'Убрать вопрос '+number} onClick={() => setQuestions(items => items.filter(item => item.id !== question.id))}><Trash2 size={16} aria-hidden="true"/></button>
            </div>
          </div>
          <label className="field">
            <span>Формулировка</span>
            <input id={'question-'+question.id} name="question" value={question.prompt} onChange={event => update(question.id,{prompt:event.target.value})} maxLength={quizLimits.prompt}/>
          </label>
          <div className="quiz-question-settings">
            <label className="field">
              <span>Тип вопроса</span>
              <select name={'kind-'+index} value={kind} onChange={event => changeType(question,event.target.value as QuestionKind)}>
                {Object.entries(questionKinds).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="field">
              <span>Баллы</span>
              <input type="number" name={'points-'+index} value={question.pointsInput} min={1} max={quizLimits.points} onChange={event => update(question.id,{pointsInput:event.target.value})}/>
            </label>
          </div>
          {kind==='text' || kind==='long' ? <p className="hint">Ответ увидит преподаватель группы в разделе «Проверка ответов». Он выставит баллы и сможет оставить комментарий.</p>
          : kind==='matching' ? <div className="stack-small">
            {(question.pairs ?? []).map((pair,i)=><div className="quiz-pair" key={i}>
              {(['left','right'] as const).map(side=><label className="field" key={side}>
                <span>{side==='left'?'Элемент':'Соответствие'} {i+1}</span>
                <input name={side+'-'+index} value={pair[side]} maxLength={quizLimits.answer}
                  onChange={e=>update(question.id,{pairs:question.pairs!.map((value,j)=>j===i?{...value,[side]:e.target.value}:value)})}/>
              </label>)}
              <button type="button" className="quiz-icon-button" aria-label={'Убрать пару '+(i+1)} disabled={question.pairs!.length<=2}
                onClick={()=>update(question.id,{pairs:question.pairs!.filter((_,j)=>j!==i)})}><Trash2 size={15}/></button>
            </div>)}
            <button type="button" className="button quiet" disabled={(question.pairs?.length ?? 0)>=quizLimits.choices}
              onClick={()=>update(question.id,{pairs:[...(question.pairs ?? []),{left:'',right:''}]})}><Plus size={15}/>Добавить пару</button>
          </div> : kind === 'exact' ? <label className="field">
            <span>Допустимые ответы</span>
            <textarea name={'accepted-'+index} value={(question.accepted ?? []).join('\n')} onChange={event => update(question.id,{accepted:event.target.value.split('\n')})}
              rows={3} maxLength={quizLimits.choices*(quizLimits.answer+1)}/>
            <small className="hint">До {quizLimits.choices} вариантов, каждый с новой строки. Регистр и лишние пробелы не учитываются.</small>
          </label> : <>
            {kind !== 'boolean' && <div className="stack-small">
              {kind === 'multiple' && <p className="hint">Отметьте галочками все правильные варианты.</p>}
              {options.map((option,position) => <div className="quiz-editor-choice" key={position}>
                {kind === 'multiple' && <input type="checkbox" name={correctName} value={position} checked={checked.includes(String(position))}
                  aria-label={'Правильный вариант '+(position+1)} onChange={event => update(question.id,{correctChoices:event.target.checked ? [...checked,String(position)] : checked.filter(value => value !== String(position))})}/>}
                <label className="field">
                  <span>Вариант {position+1}</span>
                  <input name={'options-'+index} value={option} onChange={event => update(question.id,{options:options.map((text,i) => i === position ? event.target.value : text)})} maxLength={quizLimits.answer}/>
                </label>
                <button className="quiz-icon-button" type="button" aria-label={'Убрать вариант '+(position+1)} disabled={options.length<=2}
                  onClick={() => removeChoice(question,position)}><Trash2 size={15} aria-hidden="true"/></button>
              </div>)}
              <button className="button quiet" type="button" disabled={options.length>=quizLimits.choices} onClick={() => update(question.id,{options:[...options,'']})}>
                <Plus size={15} aria-hidden="true"/> Добавить вариант
              </button>
            </div>}
            {kind !== 'multiple' && <label className="field">
              <span>Правильный ответ</span>
              <select name={correctName} value={question.correct} onChange={event => update(question.id,{correct:event.target.value})}>
                <option value="">Выберите вариант</option>
                {options.map((option,position) => <option key={position} value={position}>{kind === 'boolean' ? option : 'Вариант '+(position+1)}</option>)}
              </select>
            </label>}
          </>}
          <label className="field">
            <span>Пояснение после сдачи</span>
            <textarea name={'explanation-'+index} value={question.explanation} onChange={event => update(question.id,{explanation:event.target.value})} maxLength={quizLimits.explanation} rows={2}/>
          </label>
        </fieldset>;
      })}
      <button type="button" className="button secondary" onClick={() => insert(blank)} disabled={!ready || questions.length>=quizLimits.questions}>
        <Plus size={16} aria-hidden="true"/> Добавить вопрос
      </button>
    </section>
  );
}
