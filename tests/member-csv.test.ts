import assert from 'node:assert/strict';
import test from 'node:test';
import { exportMembers, parseDirectoryList, parseMemberList, parseMembers } from '../src/server/member-csv.ts';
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

test('pasted participants accept one row per person, spreadsheet tabs, optional header and limits', () => {
  const list='\uFEFF\r\nИмя\tEmail\tКоличество консультаций\r\n"Анна, ""А"""; A@example.test; 2\r\n \t \r\nБорис,b@example.test\rВера | v@example.test | \n"Глеб; Г."\tg@example.test\t4';
  assert.deepEqual(parseMemberList(list),[
    {name:'Анна, "А"',email:'a@example.test',limit:2,line:3},
    {name:'Борис',email:'b@example.test',limit:0,line:5},
    {name:'Вера',email:'v@example.test',limit:0,line:6},
    {name:'Глеб; Г.',email:'g@example.test',limit:4,line:7},
  ]);
  assert.equal(parseMemberList('Борис; boris@example.test')[0].limit,0);
  assert.throws(()=>parseMembers('Борис; boris@example.test'),/Первая строка/);
});

test('invalid pasted rows report their original line, including after blank lines', () => {
  const valid='Анна; anna@example.test';
  for (const row of ['Кто-то; ANNA@example.test','Федор; неверный-адрес','; a@example.test','Илья; i@example.test; -2',
    'Лишнее;i@example.test;3;4','"Незакрыто; n@example.test','Имя\0; foo@example.test']) {
    assert.throws(()=>parseMemberList(valid+'\n\n'+row),/Строка 3\./);
  }
  assert.throws(()=>parseMemberList(' \nИмя;Email\n'),/хотя бы одну строку/);
  const thousand=Array.from({length:1000},(_,i)=>'Участник '+i+'; a'+i+'@example.test').join('\n');
  assert.equal(parseMemberList(thousand).length,1000);
  assert.throws(()=>parseMemberList(thousand+'\n'+valid),/до 1000/);
});

test('directory paste supports standalone profiles and optional target group IDs and allowances', () => {
  const id = 'abcd1234-1313-4444-9111-001122334455';
  const rows = parseDirectoryList('Имя;Email;ID группы;Количество консультаций\nАнна; A@example.test\n\nБорис\tb@example.test\t'+id.toUpperCase()+'\t0\nВера|v@example.test||3');
  assert.deepEqual(rows,[
    {name:'Анна',email:'a@example.test',groupId:undefined,limit:undefined,line:2},
    {name:'Борис',email:'b@example.test',groupId:id,limit:0,line:4},
    {name:'Вера',email:'v@example.test',groupId:undefined,limit:3,line:5},
  ]);
  for (const bad of ['a@example.test;7','a@example.test;'+id+';-1','a@example.test;;;0','first@example.test']) {
    assert.throws(()=>parseDirectoryList('Первый; first@example.test\n\nЕще; '+bad),/Строка 3\./);
  }
});

test('message substitutions are literal and template types validate variables', () => {
  assert.equal(personalize('{{имя}} из {{группа}}',{name:'$&',group_name:'А'}),'$& из А');
  assert.throws(()=>validateCopy('Тема','{{курс}}',false));
  assert.throws(()=>validateCopy('Тема\n','Текст',true));
});
