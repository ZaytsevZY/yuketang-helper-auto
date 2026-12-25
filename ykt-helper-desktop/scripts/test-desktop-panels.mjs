/* Run with Electron via npm run test:panels. Uses fresh data and an isolated CLI pipe. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { app, BrowserWindow, ipcMain } from 'electron';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', (event) => {
    if (event.level === 'error')
      console.error(
        'Renderer:',
        event.sourceId?.split('?')[0],
        event.lineNumber,
        event.message,
      );
  });
});

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ykt-panel-test-'));
app.setPath('userData', profile);
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...args) {
  if (
    typeof args[0] === 'string' &&
    args[0].includes('yuketang-helper-desktop')
  ) {
    args[0] =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\ykt-panel-test-${process.pid}`
        : `/tmp/ykt-panel-test-${process.pid}.sock`;
  }
  return listen.apply(this, args);
};
const output = path.resolve(__dirname, '../apps/desktop/.impeccable/review');
fs.mkdirSync(output, { recursive: true });
let code = 0;
let finished = false;
const deadline = setTimeout(() => {
  console.error('Panel smoke test timed out.');
  app.exit(1);
}, 45000);
await import('../apps/desktop/dist/main/index.cjs');
async function until(predicate) {
  const limit = Date.now() + 15000;
  while (Date.now() < limit) {
    const result = await predicate();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for the desktop renderer.');
}
async function run() {
  await app.whenReady();
  const window = await until(() => BrowserWindow.getAllWindows()[0]);
  const shell = window.webContents;
  await until(
    () => shell.getURL().endsWith('/renderer/index.html') && !shell.isLoading(),
  );
  await until(() =>
    window.contentView.children.find(
      (view) =>
        view.webContents?.getURL().endsWith('#tools') &&
        !view.webContents.isLoading(),
    ),
  );
  const command = (input) =>
    shell.executeJavaScript(
      `window.yuketang.controlToolPanel(${JSON.stringify(input)})`,
    );
  const snapshot = () =>
    shell.executeJavaScript('window.yuketang.getBrowserState()');
  const getView = (id) =>
    window.contentView.children.find((view) =>
      view.webContents
        ?.getURL()
        .endsWith(id === 'tools' ? '#tools' : `#panel=${id}`),
    );
  const clickLayoutControl = (label) => {
    const selector = `.floating-titlebar button[aria-label="${label}"]`;
    return getView('tools').webContents.executeJavaScript(
      `document.querySelector(${JSON.stringify(selector)}).click()`,
    );
  };
  for (const id of ['tools', 'settings', 'courseware', 'network']) {
    await command({ action: 'open', id });
    const view = await until(() => {
      const v = getView(id);
      return v && !v.webContents.isLoading() ? v : undefined;
    });
    await until(() =>
      view.webContents.executeJavaScript(
        "!!document.querySelector('.floating-content') && !document.querySelector('.floating-content')?.textContent.includes('面板操作失败')",
      ),
    );
  }
  await until(() =>
    getView('network').webContents.executeJavaScript(
      "!!document.querySelector('.network-lab')",
    ),
  );
  const launcherState = await getView('tools').webContents.executeJavaScript(`({
    text: document.querySelector('.tool-launcher').textContent,
    opened: Array.from(document.querySelectorAll('.tool-open')).map(button => ({ text: button.textContent.trim(), pressed: button.getAttribute('aria-pressed') }))
  })`);
  assert(
    !/学习工具|自动排列|收起全部|可同时打开|拖动标题栏|已打开|Esc 收起/.test(
      launcherState.text,
    ),
  );
  assert.equal(launcherState.opened.length, 3);
  assert(launcherState.opened.every((button) => button.pressed === 'true'));
  const before = await snapshot();
  assert.equal(before.panels.filter((panel) => panel.visible).length, 4);
  const launcher = getView('tools').webContents;
  const launcherFits = await launcher.executeJavaScript(`(() => {
    const content = document.querySelector('.tool-launcher');
    return innerHeight <= 280 && content.scrollHeight <= content.clientHeight + 1;
  })()`);
  assert(
    launcherFits,
    'The default launcher should fit its tools without taking up the workspace',
  );
  await command({ action: 'focus', id: 'tools' });
  await launcher.executeJavaScript(
    'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
  );
  fs.writeFileSync(
    path.join(output, 'compact-launcher-default.png'),
    (await launcher.capturePage()).toPNG(),
  );
  const settings = getView('settings');
  await until(() =>
    settings.webContents.executeJavaScript(
      "!!document.querySelector('input[type=checkbox]')",
    ),
  );
  const originalContents = settings.webContents.id;
  await settings.webContents.executeJavaScript(
    "window.__draftElement = document.querySelector('input[type=checkbox]'); window.__draftElement.click(); window.__draftValue = window.__draftElement.checked;",
  );
  await command({ action: 'close', id: 'settings' });
  assert.equal(
    (await snapshot()).panels.find((panel) => panel.id === 'network').visible,
    true,
  );
  await command({ action: 'open', id: 'settings' });
  assert.equal(getView('settings').webContents.id, originalContents);
  assert.equal(
    await settings.webContents.executeJavaScript(
      'window.__draftElement === document.querySelector("input[type=checkbox]") && window.__draftElement.checked === window.__draftValue',
    ),
    true,
  );
  // Exercise the real Vue titlebar keyboard handler through the isolated preload.
  const initialX = (await snapshot()).panels.find(
    (panel) => panel.id === 'settings',
  ).bounds.x;
  await settings.webContents.executeJavaScript(
    "document.querySelector('.panel-drag-handle').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))",
  );
  await until(
    async () =>
      (await snapshot()).panels.find((panel) => panel.id === 'settings').bounds
        .x < initialX,
  );
  for (const [name, width, height] of [
    ['desktop', 1180, 800],
    ['small', 800, 600],
    ['compact', 480, 400],
  ]) {
    window.setContentSize(width, height);
    await until(() =>
      shell.executeJavaScript(
        `innerWidth === ${width} && innerHeight === ${height}`,
      ),
    );
    await command({ action: 'maximize', id: 'tools' });
    await clickLayoutControl('自动排列');
    await until(async () => {
      const panel = (await snapshot()).panels.find(({ id }) => id === 'tools');
      return !panel.maximized;
    });
    const state = await snapshot();
    assert(state.panels.find(({ id }) => id === 'tools').bounds.height <= 280);
    for (const panel of state.panels.filter((panel) => panel.visible)) {
      assert(panel.bounds.x >= 0 && panel.bounds.y >= 104);
      assert(panel.bounds.x + panel.bounds.width <= width);
      assert(panel.bounds.y + panel.bounds.height <= height);
    }
    for (const id of ['tools', 'settings', 'network']) {
      await command({ action: 'focus', id });
      const view = getView(id);
      const metrics = await view.webContents.executeJavaScript(
        '({ width: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth })',
      );
      assert.equal(
        metrics.overflow,
        false,
        `${name}/${id} horizontal overflow`,
      );
      await view.webContents.executeJavaScript(
        'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
      );
      if (id === 'tools') {
        assert.equal(
          await view.webContents.executeJavaScript(
            "getComputedStyle(document.querySelector('.background-owner')).display",
          ),
          'contents',
        );
      }
      if (id === 'network') {
        assert.equal(
          await view.webContents.executeJavaScript(
            "document.querySelector('.network-lab').getBoundingClientRect().height > 0 && getComputedStyle(document.querySelector('.network-lab')).display !== 'none'",
          ),
          true,
          'Network controls must remain visible on small screens',
        );
      }
      if (id === 'network') {
        const layout = await view.webContents.executeJavaScript(`(() => {
          const toolbar = document.querySelector('.lab-toolbar');
          const bounds = toolbar.getBoundingClientRect();
          const childBottom = Math.max(...Array.from(toolbar.children, child => child.getBoundingClientRect().bottom));
          return { bottom: bounds.bottom, childBottom, bodyTop: document.querySelector('.lab-body').getBoundingClientRect().top };
        })()`);
        assert(
          layout.bottom + 1 >= layout.childBottom,
          `${name}: toolbar clipped controls`,
        );
        assert(
          layout.bodyTop + 1 >= layout.bottom,
          `${name}: records overlap toolbar`,
        );
        const accessible = await view.webContents
          .executeJavaScript(`(async () => {
          const controls = [document.querySelector('.lab-toolbar .search'), ...Array.from(document.querySelectorAll('.lab-toolbar button')).filter(button => ['暂停', '清空', '导出'].includes(button.textContent.trim()))];
          if (controls.length !== 4) return false;
          for (const control of controls) {
            control.scrollIntoView({ block: 'nearest' });
            await new Promise(resolve => requestAnimationFrame(resolve));
            const rect = control.getBoundingClientRect();
            if (rect.top < document.querySelector('.floating-titlebar').getBoundingClientRect().bottom || rect.bottom > innerHeight + 1 || rect.width <= 0) return false;
          }
          document.querySelector('.network-lab').scrollTop = 0;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return true;
        })()`);
        assert(
          accessible,
          `${name}: network controls must be reachable by scrolling`,
        );
      }
      const image = await view.webContents.capturePage();
      assert.equal(image.isEmpty(), false);
      fs.writeFileSync(
        path.join(output, `multi-${name}-${id}.png`),
        image.toPNG(),
      );
    }
  }
  await command({ action: 'focus', id: 'settings' });
  await settings.webContents.executeJavaScript(
    "document.querySelector('.floating-workspace').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))",
  );
  await until(
    async () =>
      !(await snapshot()).panels.find((panel) => panel.id === 'settings')
        .visible,
  );
  assert.equal(
    (await snapshot()).panels.find((panel) => panel.id === 'network').visible,
    true,
  );
  await shell.executeJavaScript('window.yuketang.browserNewTab()');
  const top = window.contentView.children.at(-1);
  assert(
    top.webContents.getURL().includes('#'),
    'A webpage covered the floating panels',
  );
  window.setContentSize(800, 600);
  for (const id of ['assignments', 'courses', 'diagnostics']) {
    await command({ action: 'open', id });
    const view = await until(() => getView(id));
    await until(() =>
      view.webContents.executeJavaScript(
        "!!document.querySelector('.assistant-panel .panel-scroll')",
      ),
    );
    assert.equal(
      await view.webContents.executeJavaScript(
        "!!document.querySelector('.diagnostics-page')",
      ),
      id === 'diagnostics',
      `${id}: diagnostics must only render when selected`,
    );
    await view.webContents.executeJavaScript(
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    );
    fs.writeFileSync(
      path.join(output, `routing-${id}.png`),
      (await view.webContents.capturePage()).toPNG(),
    );
  }
  await clickLayoutControl('收起全部');
  await until(async () =>
    (await snapshot()).panels.every((panel) => !panel.visible),
  );
  // Exercise the actual renderer buttons with two offline classroom problems.
  const longToken = 'LongName_'.repeat(12);
  const lesson = {
    id: 'test-lesson',
    title: '模拟课堂' + longToken,
    status: 'active',
  };
  const problems = ['first', 'second'].map((id) => ({
    id,
    lessonId: lesson.id,
    presentationId: 'deck',
    slideId: id,
    type: 'single-choice',
    prompt: 'question-' + id + longToken,
    options: ['one' + longToken, 'two'],
    blanks: [],
    result: null,
    status: 'available',
    unlockedAt: 1,
    deadlineAt: null,
  }));
  const requests = [];
  let submissions = 0;
  const stub = (name, handler) => {
    ipcMain.removeHandler(name);
    ipcMain.handle(name, handler);
  };
  stub('backend:list-lessons', () => [lesson]);
  stub('backend:list-problems', () => problems);
  stub('backend:list-classroom-timeline', (_event, _environment, id) => {
    assert.equal(id, lesson.id);
    return [
      {
        id: 3,
        occurredAt: Date.now(),
        kind: 'notification',
        title: '课堂通知',
        detail: '请阅读第三章。\n' + longToken,
      },
      {
        id: 2,
        occurredAt: Date.now() - 60000,
        kind: 'problem',
        title: '题目发布',
        detail: '作答时间 90 秒',
        problemId: 'second',
      },
      {
        id: 1,
        occurredAt: Date.now() - 90000,
        kind: 'lesson',
        title: '开始上课',
        detail: '',
      },
    ];
  });
  stub('backend:list-presentations', () => [
    {
      id: 'deck',
      lessonId: lesson.id,
      title: 'Deck',
      slides: problems.map((problem, index) => ({
        id: problem.id,
        index,
        title: problem.id,
        imageUrl:
          'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
        problem,
      })),
    },
  ]);
  stub('backend:submit-answer', () => {
    submissions++;
    throw new Error('Unexpected submission');
  });
  stub('ai:generate-answer-proposal', (_event, input) => {
    requests.push(input.problemId);
    return {
      id: 'proposal',
      problemId: input.problemId,
      answer: ['B'],
      explanation: 'mock-analysis-' + input.problemId,
      confidence: 1,
      status: 'ready',
      validationIssues: [],
    };
  });
  const evaluate = (id, js) => getView(id).webContents.executeJavaScript(js);
  const click = (id, label) =>
    evaluate(
      id,
      `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(label)}).click()`,
    );
  const selected = (id, key) =>
    until(
      () =>
        getView(id) &&
        !getView(id).webContents.isLoading() &&
        evaluate(
          id,
          `document.querySelector('.problem-choice.selected')?.textContent.includes('question-${key}')`,
        ),
    );
  const focused = (id) =>
    until(async () =>
      (await snapshot()).panels.some(
        (p) => p.id === id && p.focused && p.visible,
      ),
    );
  await command({ action: 'open', id: 'problems' });
  await selected('problems', 'first');
  await evaluate(
    'problems',
    "document.querySelectorAll('.problem-choice')[1].click()",
  );
  await selected('problems', 'second');
  await click('problems', 'AI 分析');
  await focused('ai');
  await selected('ai', 'second');
  const aiId = getView('ai').webContents.id;
  assert.deepEqual(requests, []);
  await click('ai', '发送题目');
  const hasReply = () =>
    evaluate(
      'ai',
      "document.body.textContent.includes('mock-analysis-second')",
    );
  await until(hasReply);
  await click('ai', '返回题目');
  await focused('problems');
  await selected('problems', 'second');
  await command({ action: 'close', id: 'ai' });
  await command({ action: 'open', id: 'tools' });
  await click('tools', 'AI');
  await focused('ai');
  assert.equal(getView('ai').webContents.id, aiId);
  assert(await hasReply());
  await command({ action: 'open', id: 'problems' });
  await evaluate(
    'problems',
    "document.querySelector('.problem-choice').click()",
  );
  await selected('problems', 'first');
  await click('problems', 'AI 分析');
  await selected('ai', 'first');
  assert.equal(await hasReply(), false);
  await evaluate(
    'ai',
    "document.querySelectorAll('.problem-choice')[1].click()",
  );
  await until(hasReply);
  await click('ai', '采用建议并前往核对');
  await focused('problems');
  await selected('problems', 'second');
  await until(() =>
    evaluate('problems', "document.querySelector('textarea')?.value==='B'"),
  );
  await click('problems', '查看所在课件页');
  await focused('courseware');
  await until(() =>
    evaluate(
      'courseware',
      "document.querySelector('.slide-picker-toggle')?.textContent.includes('2 / 2')",
    ),
  );
  await click('courseware', '提问当前页');
  await focused('ai');
  await until(() =>
    evaluate(
      'ai',
      "document.querySelector('.related-page-back')?.textContent.trim()==='返回课件'",
    ),
  );
  assert(await hasReply());
  await click('ai', '返回课件');
  await focused('courseware');
  const environment = (await snapshot()).environment;
  await command({
    action: 'open',
    id: 'ai',
    navigation: {
      environment,
      kind: 'assignment',
      title: 'assignment-test',
      text: 'draft-only',
      hasEncryptedText: false,
    },
  });
  await until(() =>
    evaluate('ai', "document.querySelector('textarea')?.value==='draft-only'"),
  );
  await click('ai', '返回作业');
  await focused('assignments');
  for (const problemId of ['first', 'second', 'first'])
    await command({
      action: 'open',
      id: 'ai',
      navigation: {
        environment,
        kind: 'problem',
        lessonId: lesson.id,
        problemId,
      },
    });
  await selected('ai', 'first');
  assert.equal(
    await evaluate('ai', "document.querySelector('textarea')?.value"),
    '',
  );
  assert.deepEqual(requests, ['second']);
  assert.equal(submissions, 0);
  window.setContentSize(960, 820);
  // Check the native viewport, including grid tracks that protrude into page padding.
  for (const id of ['classroom', 'problems', 'ai', 'settings', 'courseware']) {
    await command({ action: 'open', id });
    await until(
      () =>
        getView(id) &&
        !getView(id).webContents.isLoading() &&
        evaluate(id, "!!document.querySelector('.panel-page')"),
    );
    if (id === 'classroom') {
      await until(() =>
        evaluate(
          id,
          "document.querySelector('.timeline')?.textContent.includes('请阅读第三章')",
        ),
      );
      await click(id, '通知');
      assert.equal(
        await evaluate(id, "document.querySelectorAll('.timeline li').length"),
        1,
      );
      await click(id, '全部');
      await command({
        action: 'bounds',
        id,
        bounds: { x: 20, y: 80, width: 420, height: 650 },
      });
      await until(() => evaluate(id, 'innerWidth===420'));
      fs.writeFileSync(
        path.join(output, 'classroom-timeline.png'),
        (await getView(id).webContents.capturePage()).toPNG(),
      );
      await click(id, '查看题目');
      await focused('problems');
      await selected('problems', 'second');
      await click('problems', '返回课堂');
      await focused(id);
      await click(id, '课件第 2 页');
      await focused('courseware');
      await until(() =>
        evaluate(
          'courseware',
          "document.querySelector('.related-page-back')?.textContent.includes('返回课堂')",
        ),
      );
      await click('courseware', '返回课堂');
      await focused(id);
      assert.equal(submissions, 0);
    }
    for (const width of [360, 440, 560]) {
      await command({
        action: 'bounds',
        id,
        bounds: { x: 20, y: 120, width, height: 420 },
      });
      await until(() => evaluate(id, 'innerWidth===' + width));
      const overflow = await evaluate(
        id,
        `[...document.querySelectorAll('.panel-scroll,.panel-page,.timeline,.timeline article,.option-list,.problem-context,.selection-list,.settings-form,fieldset,.slide-controls, .file-field')].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className||el.tagName)`,
      );
      assert.deepEqual(
        overflow,
        [],
        id + ' overflows at ' + width + 'px: ' + overflow.join(', '),
      );
    }
  }
  console.log(
    'Floating layout passed: long names, questions and options at three widths.',
  );
  console.log(
    'AI panel navigation passed: same view, isolated conversations, answer draft, no submission.',
  );
  console.log(
    'Desktop panel smoke test passed: multi-open, cached draft, keyboard move, resize clamping, stacking, and Escape.',
  );
  console.log(`Individual native-view screenshots: ${output}`);
}
run()
  .catch((error) => {
    code = 1;
    console.error(error);
  })
  .finally(() => {
    finished = true;
    clearTimeout(deadline);
    process.exitCode = code;
    app.quit();
  });
app.on('will-quit', () => {
  if (finished) console.log(`Isolated test data: ${profile}`);
});
