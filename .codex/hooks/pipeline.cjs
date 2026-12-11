(function(){
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '../..');
const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
const mode = process.argv[2];
const progress = path.join(root, 'docs/progress.md');
const digest = value => createHash('sha256').update(value).digest('hex');
const cache = path.join(os.tmpdir(), 'flatuot2-codex-hooks');
const statePath = (...ids) => path.join(cache, digest(JSON.stringify([root, payload.session_id, ...ids])));
const readState = file => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
function saveState(file, state) {
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(state));
}

function snapshot(dir = 'Assets/Development', files = {}) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const relative = dir + '/' + entry.name;
    if (entry.isDirectory()) snapshot(relative, files);
    if (entry.isFile() && /\.cs$/i.test(entry.name)) {
      const file = path.join(root, relative);
      try {
        files[relative] = { hash: digest(fs.readFileSync(file)), time: fs.statSync(file).mtimeMs };
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }
  return files;
}

function removalTime(relative, started) {
  let directory = path.dirname(path.join(root, relative));
  while (!fs.existsSync(directory)) directory = path.dirname(directory);
  return Math.max(started, fs.statSync(directory).mtimeMs);
}

function changes(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(file => before[file]?.hash !== after[file]?.hash);
}

const rules = [
  [/Resources\.Load/, 'Resources.Load запрещён', null, true],
  [/GetComponent(?:InChildren|InParent)?<[^>]+>\(\)\s*\?\?/, 'Проверяй Unity-объект через явное сравнение с null', null, true],
  [/\bInstantiate\s*\(/, 'Спавн через фабрики поверх IPoolManager', /\/Factories\/|\/Core\/Pool\//],
  [/\bIPoolManager\b/, 'Доступ к пулу через фабрики', /\/Factories\/|\/Core\/Pool\/|\/Installers\//],
  [/DateTime\.(?:Utc)?Now/, 'Время через ITimeProvider', /\/Core\/Time\//],
  [/CompareTag\s*\(\s*"/, 'Строковый тег вынеси в Tags'],
  [/\.(?:SetBool|SetFloat|SetInteger|SetTrigger|ResetTrigger|GetBool|GetFloat|GetInteger|Play|CrossFade)\s*\(\s*"/, 'Используй AnimatorHashes'],
  [/Animator\.StringToHash/, 'StringToHash централизуется в AnimatorHashes', /AnimatorHashes\.cs$/],
  [/SceneManager\.LoadScene(?:Async)?\s*\(\s*"/, 'Используй общий идентификатор сцены']
];

function diagnostics(relative) {
  const file = path.join(root, relative);
  const editor = relative.includes('/Editor/');
  const problems = [];
  if (!fs.existsSync(file)) return problems;
  for (const [index, line] of fs.readFileSync(file, 'utf8').split(/\r?\n/).entries()) {
    if (line.trimStart().startsWith('//')) continue;
    for (const [pattern, message, allowedPath, editorRule] of rules) {
      if (editor && !editorRule) continue;
      if (!allowedPath?.test(relative) && pattern.test(line)) {
        problems.push(relative + ':' + (index + 1) + '  ' + message);
      }
    }
  }
  return problems;
}

function output(value = {}) { process.stdout.write(JSON.stringify(value)); }

function main() {
  if (mode === 'context') {
    const context = fs.existsSync(progress) ? fs.readFileSync(progress, 'utf8') : 'docs/progress.md отсутствует.';
    output({hookSpecificOutput:{hookEventName:"SessionStart",additionalContext:context}});
    return;
  }

  const turn = statePath('turn', payload.turn_id);
  const tool = statePath('tool', payload.turn_id, payload.tool_use_id);
  if (mode === 'start') {
    saveState(turn, { files: snapshot(), started: Date.now() });
    output();
    return;
  }
  if (mode === 'before') {
    saveState(tool, snapshot());
    output();
    return;
  }
  if (mode === 'after') {
    const before = readState(tool);
    if (!before) { output(); return; }
    fs.unlinkSync(tool);
    const problems = changes(before, snapshot()).flatMap(diagnostics);
    if (problems.length) {
      output({hookSpecificOutput:{hookEventName:'PostToolUse',additionalContext:
        'arch-guard: проверь замечания до ревью:\n' + problems.join('\n')}});
    } else output();
    return;
  }
  if (mode === 'stop') {
    const before = readState(turn);
    if (!before) { output(); return; }
    const after = snapshot();
    const progressTime = fs.existsSync(progress) ? fs.statSync(progress).mtimeMs : -Infinity;
    const stale = changes(before.files, after).filter(file => (after[file]?.time ?? removalTime(file, before.started)) > progressTime);
    if (stale.length && !payload.stop_hook_active) {
      output({decision:'block',reason:'progress-guard: обнови docs/progress.md по изменениям текущего хода:\n' + stale.slice(0, 10).join('\n')});
    } else {
      fs.unlinkSync(turn);
      output();
    }
  }
}
main();
})();
