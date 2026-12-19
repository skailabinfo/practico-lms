// Run from a checkout or an unpacked release. No installed dependencies or Git needed.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => readFileSync(join(root, file), 'utf8');
const json = file => JSON.parse(read(file));
const listing = folder => readdirSync(join(root, folder)).sort();
const manifest = json('package.json');
const lock = json('package-lock.json').packages[''];

assert.equal(manifest.license, 'AGPL-3.0-only');
assert.match(read('LICENSE'), /GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3/u);
for (const field of ['name', 'version', 'license', 'dependencies', 'devDependencies']) {
  assert.deepEqual(manifest[field], lock[field], 'Lockfile mismatch: ' + field);
}
assert.equal(manifest.private, true, 'Keep the application out of the npm registry');

const journal = json('migrations/meta/_journal.json');
const migrations = journal.entries.map(({ tag, idx, when }, index) => {
  assert.equal(idx, index, 'Unexpected migration index at ' + tag);
  assert.ok(index === 0 || when > journal.entries[index - 1].when, 'Migration order: ' + tag);
  return tag + '.sql';
});
assert.deepEqual(migrations, listing('migrations').filter(name => name.endsWith('.sql')),
  'Check migration filenames and migrations/meta/_journal.json');

const docs = [
  'README.md', 'ROADMAP.md', 'CHANGELOG.md', 'AGENTS.md', 'CONTRIBUTING.md',
  'GOVERNANCE.md', 'CODE_OF_CONDUCT.md', 'SUPPORT.md', 'SECURITY.md', 'THIRD_PARTY.md',
  '.github/PULL_REQUEST_TEMPLATE.md', '.agents/skills/practico-lesson/SKILL.md',
  ...listing('docs').filter(name => name.endsWith('.md')).map(name => 'docs/' + name),
];
for (const file of docs) {
  const prose = read(file).replace(/^\x60{3}.*?^\x60{3}\s*$/gmsu, '');
  for (const [, href] of prose.matchAll(/\]\(([^\s)]+)\)/gu)) {
    if (/^(https?:|mailto:|#)/u.test(href)) continue;
    const target = resolve(root, dirname(file), decodeURIComponent(href.split('#')[0]));
    assert.ok(!relative(root, target).startsWith('..') && existsSync(target),
      file + ': missing local target ' + href);
  }
}

const workflow = read('.github/workflows/ci.yml');
const commands = new Set(workflow.split('\n').map(line => line.trim()));
const suites = Object.keys(manifest.scripts).filter(name => name.startsWith('test:'));
assert.ok(suites.includes('test:mail-retry') && suites.includes('test:e2e'));
for (const name of suites) {
  const match = / (tests\/[\w-]+\.mjs)$/u.exec(manifest.scripts[name]);
  assert.ok(match && statSync(join(root, match[1])).isFile(), name + ': test file missing');
  assert.ok(commands.has('npm run ' + name), name + ': missing CI step');
  assert.ok(read('docs/SMOKE.md').includes('`' + name + '`'), name + ': add to the smoke matrix');
}
console.log('Verified %d documents, %d migrations and %d CI suites.', docs.length, migrations.length, suites.length);
