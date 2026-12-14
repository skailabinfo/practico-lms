import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makePrivacyFilter } from '../src/lib/redact-personal-data.ts';

test('published text masks student names, inflections, addresses, phones and encoded contacts before MCP',()=>{
  const redact=makePrivacyFilter(['Анна Иванова','Renée Wu']);
  for (const input of ['Анна Иванова','Для Анны Ивановой','Renée','first.last+tag@example.test',
    '+7 (999) 123-45-67','12345678-12','https://example.test/?to=first%40example.test',
    '<a href="mailto:first&#64;example.test">написать</a>','<b>Ан</b>на','data:image/png;base64,YWJj']) {
    assert.ok(redact(input).includes('[скрыто]'),input);
  }
  assert.equal(redact('<p>Анна: отличное занятие</p>'),'<p>[скрыто]: отличное занятие</p>');
  for (const safe of ['Нужно больше примеров','https://zoom.us/j/12345678901','2026-11-29T12:30',
    '84d7fe54-67ab-46de-96e7-112233445566','st_9e5dc9d4abf88012932d820a','<p>Практикум</p>']) {
    assert.equal(redact(safe),safe);
  }
});

test('short names do not corrupt cabinet links, opaque participant codes or version stamps',()=>{
  const redact=makePrivacyFilter(['A B D','Ирина']);
  const uuid='6a02030a-1111-4444-b444-123456abcdef';
  const stamp='1a2b3d4f'.repeat(8);
  for (const value of [uuid,'https://learn.example.org/courses/'+uuid,'st_'+'1a2b3d4f'.repeat(3),stamp]) {
    assert.equal(redact(value),value);
  }
  const handoutFilter=makePrivacyFilter(['Студент 90e2','F','FC']);
  const stylesheet='<style>.handout aside { background: #E9F1FC; color: #1e1e1e; }</style>';
  assert.equal(handoutFilter(stylesheet),stylesheet);
  assert.equal(handoutFilter('FC: #E9F1FC'),'[скрыто]: #E9F1FC');
  assert.equal(redact('A '+uuid+' Ирина'), '[скрыто] '+uuid+' [скрыто]');
});
