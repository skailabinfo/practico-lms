import assert from 'node:assert/strict';
import test from 'node:test';
import { exportMembers, parseMembers } from '../src/server/member-csv.ts';
import { personalize, validateCopy } from '../src/server/mail-copy.ts';

test('CSV round trip includes Cyrillic, spreadsheet escaping, quotes and commas', () => {
  const members=[{name:'=Анна, "А"',email:'anna@example.test',limit:3},{name:"'Борис",email:'+boris@example.test',limit:0}];
  const csv=exportMembers(members);
  assert.ok(csv.includes('"\'=Анна'));
  assert.deepEqual(parseMembers(csv),members);
});

test('CSV accepts optional limits and rejects invalid values and duplicate emails', () => {
  assert.equal(parseMembers('Имя;Email\nАнна;A@example.test')[0].limit,0);
  assert.equal(parseMembers('Имя,Email,Количество консультаций\nАнна,a@example.test,')[0].limit,0);
  assert.throws(()=>parseMembers('Имя,Email,Количество консультаций\nАнна,a@example.test,-1'));
  assert.throws(()=>parseMembers('Имя,Email\nАнна,a@example.test\nБорис,A@example.test'),/Запись 2/);
});

test('message substitutions are literal and template types validate variables', () => {
  assert.equal(personalize('{{имя}} из {{группа}}',{name:'$&',group_name:'А'}),'$& из А');
  assert.throws(()=>validateCopy('Тема','{{курс}}',false));
  assert.throws(()=>validateCopy('Тема\n','Текст',true));
});
