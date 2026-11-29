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
