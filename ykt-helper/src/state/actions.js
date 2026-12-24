// src/state/actions.js
import { liveReminder, TeacherDisplay } from '../core/live-classroom.js';
import { PROBLEM_TYPE_MAP } from '../core/types.js';
import { randInt, gm } from '../core/env.js'
import { repo } from './repo.js';
import { ui } from '../ui/ui-api.js';
import { submitAnswer, retryAnswer } from '../tsm/answer.js';;
import { queryAI, queryAIVision} from '../ai/openai.js';
import { showAutoAnswerPopup } from '../ui/panels/auto-answer-popup.js';
import { formatProblemForVision, parseAIAnswer } from '../tsm/ai-format.js';
import { captureSlideImage, captureProblemForVision } from '../capture/screenshoot.js';  
import { getOnLesson, checkinClass } from '../net/xhr-interceptor.js';
import { connectOrAttachLessonWS } from '../net/ws-interceptor.js';
import { createEventReminder, createPublishReminder } from './publish-reminder.js';
import { screenWakeLock } from '../core/screen-wake-lock.js';
import { deadlineFromLimit, extendProblemTime, isDeadlineReached } from './problem-timing.js';
import { isReminderEnabled } from '../core/reminder-preferences.js';

let _autoLoopStarted = false;
let _autoJoinStarted = false;
let _autoOnLessonClickStarted = false;
let _autoOnLessonClickInProgress = false;
let _routerHooked = false;
const publishReminder = createPublishReminder({
  notify: event => ui.notifyPublish(event),
});
const liveEventReminder = createEventReminder({
  notify: event => ui.notifyClassroomEvent(event),
  isEnabled: (event, config) => isReminderEnabled(event.kind, config),
});
const problemStartReminder = createEventReminder({
  notify: event => ui.notifyClassroomEvent(event),
  isEnabled: (_event, config) => isReminderEnabled('problem-start', config),
});

const AUTO_ANSWER_EVENT_META = {
  'auto-answer-scheduled': ['自动作答已排队', '脚本已为这道题安排自动作答。'],
  'auto-answer-started': ['自动作答开始', '脚本正在处理这道题。'],
  'auto-answer-succeeded': ['自动作答成功', '这道题的答案已提交。'],
  'auto-answer-failed': ['自动作答失败', '这道题未能完成自动作答。'],
};

function firstValue(...values) {
  return values.find(value => value !== undefined && value !== null && String(value).trim() !== '');
}

function notifyProblemStart(data, problem, slide) {
  const payload = data && typeof data === 'object' ? data : {};
  const problemId = firstValue(
    problem?.problemId,
    problem?.id,
    payload.prob,
    payload.problemId,
    payload.problemid,
    payload.problem?.problemId,
    payload.problem?.id,
  );
  const detail = problem?.body
    || payload.body
    || payload.title
    || payload.name
    || '老师已开启一道新题，请打开课堂查看。';

  return problemStartReminder.handle({
    kind: 'problem-start',
    dedupeKey: `problem-start:${problemId || payload.sid || payload.dt || 'unknown'}`,
    title: '习题已发布',
    nativeTitle: '雨课堂习题提示',
    detail,
    problem,
    slide,
  }, ui.config);
}

function notifyAutoAnswer(kind, problem, detail) {
  const [title, defaultDetail] = AUTO_ANSWER_EVENT_META[kind] || ['自动作答提示', '自动作答状态发生变化。'];
  return ui.notifyClassroomEvent({
    kind,
    dedupeKey: `${kind}:${problem?.problemId || Date.now()}`,
    title,
    detail: detail || defaultDetail,
    problem,
  });
}

// 无AI默认答案生成
function makeDefaultAnswer(problem) {
  switch (problem.problemType) {
    case 1: // 单选
    case 2: // 多选
    case 3: // 投票
      return ['A'];
    case 4: // 填空
      // 按需求示例返回 [" 1"]（保留前导空格）
      return [' 1'];
    case 5: // 主观/问答
      return { content: '略', pics: [] };
    default:
      // 兜底：按单选处理
      return ['A'];
  }
}

export function hasActiveAIProfile(aiCfg) {
  const cfg = aiCfg || {};
  const profiles = Array.isArray(cfg.profiles) ? cfg.profiles : [];
  if (profiles.length > 0) {
    const activeId = cfg.activeProfileId;
    const p = profiles.find(x => x.id === activeId) || profiles[0];
    return !!(p && p.apiKey);
  }
  // 兼容旧版
  return !!cfg.kimiApiKey;
}

// 融合模式自动答题
async function handleAutoAnswerInternal(problem) {
  const status = repo.problemStatus.get(problem.problemId);
  if (!status || status.answering || problem.result) {
    console.log('[AutoAnswer] 跳过：', {
      hasStatus: !!status,
      answering: status?.answering,
      hasResult: !!problem.result
    });
    return;
  }
  
  if (isDeadlineReached(status.endTime)) {
    console.log('[雨课堂助手][WARN][AutoAnswer] 跳过：已超时');
    return;
  }

  status.answering = true;
  notifyAutoAnswer('auto-answer-started', problem);

  try {
    console.log('[雨课堂助手][INFO][AutoAnswer] =================================');
    console.log('[雨课堂助手][INFO][AutoAnswer] 开始自动答题');
    console.log('[雨课堂助手][INFO][AutoAnswer] 题目ID:', problem.problemId);
    console.log('[雨课堂助手][INFO][AutoAnswer] 题目类型:', PROBLEM_TYPE_MAP[problem.problemType]);
    console.log('[雨课堂助手][INFO][AutoAnswer] 题目内容:', problem.body?.slice(0, 50) + '...');
    
    if (!hasActiveAIProfile(ui.config.ai)) {
    // ✅ 无 API Key：使用本地默认答案直接提交，确保流程不中断
    // 
      const parsed = makeDefaultAnswer(problem);
      console.log('[雨课堂助手][WARN][AutoAnswer] 无 API Key，使用本地默认答案:', JSON.stringify(parsed));

      // 提交答案（根据时限自动选择 answer/retry 逻辑）
      await submitAnswer(problem, parsed, {
        startTime: status.startTime,
        endTime: status.endTime,
        forceRetry: false,
        lessonId: repo.currentLessonId,
      });

      // 更新状态与UI
      actions.onAnswerProblem(problem.problemId, parsed);
      status.done = true;
      status.answering = false;
      notifyAutoAnswer('auto-answer-succeeded', problem, '这道题已使用本地默认答案提交。');

      ui.toast('使用默认答案完成作答（未配置 API Key）', 3000);
      showAutoAnswerPopup(problem, '（本地默认答案：无 API Key）');

      console.log('[雨课堂助手][INFO][AutoAnswer] 默认答案提交流程结束');
      return; // 提前返回，避免继续走图像+AI流程
    }

    const slideId = status.slideId;
    console.log('[雨课堂助手][INFO][AutoAnswer] 题目所在幻灯片:', slideId);
    console.log('[雨课堂助手][INFO][AutoAnswer] =================================');
    console.log('[雨课堂助手][INFO][AutoAnswer] 使用融合模式分析（文本+幻灯片图片）...');
    
    let imageBase64 = await captureSlideImage(slideId);
    
    // 如果获取幻灯片图片失败，回退到DOM截图
    if (!imageBase64) {
      console.log('[雨课堂助手][WARN][AutoAnswer] 无法获取幻灯片图片，尝试使用DOM截图...');
      const fallbackImage = await captureProblemForVision();
      
      if (!fallbackImage) {
        status.answering = false;
        console.error('[雨课堂助手][ERR][AutoAnswer] 所有截图方法都失败');
        notifyAutoAnswer('auto-answer-failed', problem, '无法获取题目图像，已跳过自动作答。');
        return ui.toast('无法获取题目图像，跳过自动作答', 3000);
      }
      
      imageBase64 = fallbackImage;
      console.log('[雨课堂助手][INFO][AutoAnswer] DOM截图成功');
    } else {
      console.log('[雨课堂助手][INFO][AutoAnswer] 幻灯片图片获取成功');
    }
    
    // 构建提示
    const hasTextInfo = problem.body && problem.body.trim();
    const textPrompt = formatProblemForVision(problem, PROBLEM_TYPE_MAP, hasTextInfo);
    
    // 调用 AI
    ui.toast('AI 正在分析题目...', 2000);
    const aiAnswer = await queryAIVision(imageBase64, textPrompt, ui.config.ai);
    console.log('[雨课堂助手][INFO][AutoAnswer] AI回答:', aiAnswer);
    
    // 解析答案
    const parsed = parseAIAnswer(problem, aiAnswer);
    console.log('[雨课堂助手][INFO][AutoAnswer] 解析结果:', parsed);
    
    if (!parsed) {
      status.answering = false;
      console.error('[雨课堂助手][ERR][AutoAnswer] 解析失败，AI回答格式不正确');
      notifyAutoAnswer('auto-answer-failed', problem, '无法解析 AI 返回的答案，已跳过自动作答。');
      return ui.toast('无法解析AI答案，请检查格式', 3000);
    }

    console.log('[雨课堂助手][INFO][AutoAnswer] 准备提交答案:', JSON.stringify(parsed));
    
    // 提交答案
    await submitAnswer(problem, parsed, {
      startTime: status.startTime,
      endTime: status.endTime,
      forceRetry: false,
      lessonId: repo.currentLessonId
    });
    
    console.log('[雨课堂助手][INFO][AutoAnswer] 提交成功');
    
    // 更新状态
    actions.onAnswerProblem(problem.problemId, parsed);
    status.done = true;
    status.answering = false;
    notifyAutoAnswer('auto-answer-succeeded', problem);
    
    ui.toast(`自动作答完成`, 3000);
    showAutoAnswerPopup(problem, aiAnswer);
    
  } catch (e) {
    console.error('[雨课堂助手][ERR][AutoAnswer] 失败:', e);
    console.error('[雨课堂助手][ERR][AutoAnswer] 错误堆栈:', e.stack);
    status.answering = false;
    notifyAutoAnswer('auto-answer-failed', problem, `自动作答失败：${e?.message || '未知错误'}`);
    ui.toast(`自动作答失败: ${e.message}`, 4000);
  }
}

export function startAutoAnswerLoop() {
  if (_autoLoopStarted) return;
  _autoLoopStarted = true;

  setInterval(() => {
    const now = Date.now();
    repo.problemStatus.forEach((status, pid) => {
      if (status.autoAnswerTime !== null && now >= status.autoAnswerTime) {
        const problem = repo.problems.get(pid);
        if (problem && !problem.result) {
          status.autoAnswerTime = null;
          handleAutoAnswerInternal(problem);
        }
      }
    });
  }, 500);
}

export const actions = {
  clearTeacherPage(lessonId) {
    if (repo.teacherDisplays.delete(lessonId) && lessonId === repo.currentLessonId) ui.updateTeacherPage();
  },

  onLiveEvent(event, lessonId, userId, { notificationOnly = false } = {}) {
    if (event.kind === 'random-pick' || event.kind === 'classroom-notification') {
      return liveEventReminder.handle(liveReminder(event, lessonId, userId), ui.config);
    }
    if (notificationOnly) return;
    if (event.kind === 'display') {
      const display = repo.teacherDisplays.get(lessonId) ?? new TeacherDisplay();
      const deck = repo.presentations.get(event.presentationId ?? display.presentationId);
      display.apply(event, deck?.slides?.length);
      repo.teacherDisplays.set(lessonId, display);
      if (lessonId === repo.currentLessonId) ui.updateTeacherPage();
    } else if (event.kind === 'extendtime' && extendProblemTime(repo.problemStatus, lessonId, event)) {
      ui.updateActiveProblems();
    }
  },

  onFetchTimeline(timeline, options = {}) {
    for (const piece of Array.isArray(timeline) ? timeline : []) {
      if (piece?.type === 'problem') this.onUnlockProblem(piece, options);
    }
  },

  onPresentationLoaded(id, data) {
    repo.setPresentation(id, data);
    const pres = repo.presentations.get(id);
    for (const slide of pres.slides) {
      repo.upsertSlide(slide);
      if (slide.problem) {
        repo.upsertProblem(slide.problem);
        repo.pushEncounteredProblem(slide.problem, slide, id);
      }
    }
    ui.updatePresentationList();
  },

  onUnlockProblem(data, { notificationOnly = false, lessonId = repo.currentLessonId } = {}) {
    const payload = data && typeof data === 'object' ? data : {};
    const problemId = firstValue(
      payload.prob,
      payload.problemId,
      payload.problemid,
      payload.problem?.problemId,
      payload.problem?.id,
      payload.id,
    );
    const slideId = firstValue(payload.sid, payload.slideId, payload.slide?.id);
    const problem = repo.problems.get(problemId);
    const slide = repo.slides.get(slideId);
    if (!problem || !slide) {
      if (notificationOnly) return notifyProblemStart(payload, problem, slide);
      console.log('[雨课堂助手][ERR][onUnlockProblem] 题目或幻灯片不存在');
      return false;
    }

    console.log('[雨课堂助手][DBG][onUnlockProblem] 题目解锁');
    console.log('[雨课堂助手][DBG][onUnlockProblem] 题目ID:', problemId);
    console.log('[雨课堂助手][DBG][onUnlockProblem] 幻灯片ID:', slideId);
    console.log('[雨课堂助手][DBG][onUnlockProblem] 课件ID:', payload.pres);

    const previous = repo.problemStatus.get(problemId);
    if (previous && previous.lessonId === lessonId && payload.dt != null && Number(previous.startTime) >= Number(payload.dt)) return;
    const status = {
      lessonId,
      presentationId: payload.pres,
      slideId,
      startTime: payload.dt,
      endTime: deadlineFromLimit(payload.dt, payload.limit),
      done: !!problem.result,
      autoAnswerTime: null,
      answering: false,
    };
    repo.problemStatus.set(problemId, status);

    if (isDeadlineReached(status.endTime) || problem.result) {
      console.log('[雨课堂助手][WARN][onUnlockProblem] 题目已过期或已作答，跳过');
      return;
    }

    const notified = notifyProblemStart(payload, problem, slide);
    if (notificationOnly) return notified;

    if (ui.config.autoAnswer) {
      const delay = ui.config.autoAnswerDelay + randInt(0, ui.config.autoAnswerRandomDelay);
      status.autoAnswerTime = Date.now() + delay;
      
      console.log(`[雨课堂助手][INFO][onUnlockProblem] 将在 ${Math.floor(delay / 1000)} 秒后自动作答`);
      ui.toast(`将在 ${Math.floor(delay / 1000)} 秒后使用融合模式自动作答`, 3000);
      notifyAutoAnswer('auto-answer-scheduled', problem, `将在约 ${Math.floor(delay / 1000)} 秒后开始自动作答。`);
    }
    
    ui.updateActiveProblems();
    return notified;
  },

  onPublishEvent(event) {
    const notified = publishReminder.handle(event, ui.config);
    if (notified) {
      console.log('[雨课堂助手][INFO][Publish] 已提醒发布事件:', event.category, event.dedupeKey);
    }
    return notified;
  },

  onLessonFinished({ lessonId = repo.currentLessonId } = {}) {
    this.clearTeacherPage(lessonId);
    return ui.notifyClassroomEvent({
      kind: 'lesson-finished',
      dedupeKey: `lesson-finished:${lessonId || Date.now()}`,
      title: '下课提示',
      detail: '当前课程已结束。',
    });
  },

  onAnswerProblem(problemId, result) {
    const p = repo.problems.get(problemId);
    if (p) {
      const status = repo.problemStatus.get(problemId);
      if (status) status.done = true;
      p.result = result;
      const i = repo.encounteredProblems.findIndex(e => e.problemId === problemId);
      if (i !== -1) repo.encounteredProblems[i].result = result;
      ui.updateProblemList();
    }
  },

  async handleAutoAnswer(problem) {
    return handleAutoAnswerInternal(problem);
  },

  tickAutoAnswer() {
    const now = Date.now();
    for (const [pid, status] of repo.problemStatus) {
      if (status.autoAnswerTime !== null && now >= status.autoAnswerTime) {
        const p = repo.problems.get(pid);
        if (p) {
          status.autoAnswerTime = null;
          this.handleAutoAnswer(p);
        }
      }
    }
  },

  async submit(problem, content) {
    const result = this.parseManual(problem.problemType, content);
    await submitAnswer(problem, result,{
      lessonId: repo.currentLessonId,
      autoGate: false  // 手动提交
    });
    this.onAnswerProblem(problem.problemId, result);
  },

  parseManual(problemType, content) {
    switch (problemType) {
      case 1: case 2: case 3: return content.split('').sort();
      case 4: return content.split('\n').filter(Boolean);
      case 5: return { content, pics: [] };
      default: return null;
    }
  },

  navigateTo(presId, slideId) {
    repo.currentPresentationId = presId;
    repo.currentSlideId = slideId;
    ui.updateSlideView();
    ui.showPresentationPanel(true);
  },

  launchLessonHelper() {
    const path = window.location.pathname;
    const m = path.match(/\/lesson\/fullscreen\/v3\/([^/]+)/);
    repo.currentLessonId = m ? m[1] : null;
    if (repo.currentLessonId) {
      console.log(`[雨课堂助手][DBG] 检测到课堂页面 lessonId: ${repo.currentLessonId}`);
    }

    if (typeof window.GM_getTab === 'function' && typeof window.GM_saveTab === 'function' && repo.currentLessonId) {
      window.GM_getTab((tab) => {
        tab.type = 'lesson';
        tab.lessonId = repo.currentLessonId;
        window.GM_saveTab(tab);
      });
    }
    repo.loadStoredPresentations();
    this.maybeStartAutoJoin();           
    this.installRouterRearm();            
    void screenWakeLock.setEnabled(ui.config.keepScreenAwake);
  },
  
    startAutoAnswerLoop() {
    if (_autoLoopStarted) return;
    _autoLoopStarted = true;

    setInterval(() => {
      const now = Date.now();
      repo.problemStatus.forEach((status, pid) => {
        if (status.autoAnswerTime !== null && now >= status.autoAnswerTime) {
          const problem = repo.problems.get(pid);
          if (problem && !problem.result) {
            status.autoAnswerTime = null;
            handleAutoAnswerInternal(problem);
          }
        }
      });
    }, 500);
  },

  // 自动进入课堂
  startAutoJoinLoop() {
    if (_autoJoinStarted) return;
    _autoJoinStarted = true;
    repo.autoJoinRunning = true;

    const loop = async () => {
      if (!repo.autoJoinRunning) return;
      try {
        const list = await getOnLesson();
        // 期望结构：每项至少含 { lessonId, status }，其中 status==1 表示正在上课
        for (const it of list) {
          const lessonId = it.lessonId || it.lesson_id || it.id;
          const status = it.status;
          if (!lessonId || status !== 1) continue;
          if (repo.isLessonConnected(lessonId)) continue; // 已有连接

          console.log('[雨课堂助手][INFO][AutoJoin] 检测到正在上课的课堂，准备进入:', lessonId);
          try {
            const { token, setAuth } = await checkinClass(lessonId);
            if (!token) {
              console.warn('[雨课堂助手][WARN][AutoJoin] 未获取到 lessonToken，跳过:', lessonId);
              continue;
            }
            connectOrAttachLessonWS({ lessonId, auth: token });
            // 标记该课堂为“自动进入”
            repo.markLessonAutoJoined(lessonId, true);
            if (ui.config.autoAnswerOnAutoJoin) {
              repo.forceAutoAnswerLessons.add(lessonId);
            }
          } catch (e) {
            console.error('[雨课堂助手][ERR][AutoJoin] 进入课堂失败:', lessonId, e);
          }
        }
      } catch (e) {
          console.error('[雨课堂助手][ERR][AutoJoin] 拉取正在上课失败:', e);
      } finally {
        setTimeout(loop, 5000);
      }
    };
    loop();
  },

  stopAutoJoinLoop() {
    repo.autoJoinRunning = false;
  },

  /** 统一判断并启动自动加入链路（可多次调用，内部防重） */
  maybeStartAutoJoin() {
    if (!ui.config.autoJoinEnabled) return;
    this.startAutoJoinLoop();
    this.startAutoClickOnOnLessonBar();
  },

  /** 前端路由变化时，重新检查并挂载自动加入 */
  installRouterRearm() {
    if (_routerHooked) return;
    _routerHooked = true;
    const uw = (gm && gm.uw) ? gm.uw : (window.unsafeWindow || window);
    const rearm = () => {
      // 重置一次“onlesson 点击守卫”的进行中标记，避免被卡住
      _autoOnLessonClickInProgress = false;
      // 每次路由变更都尝试启动（内部有防重，所以安全）
      this.maybeStartAutoJoin();
      void screenWakeLock.sync();
    };
    const wrap = (obj, key) => {
      const orig = obj[key];
      obj[key] = function (...args) {
        const ret = orig.apply(this, args);
        try { rearm(); } catch {}
        return ret;
      };
    };
    wrap(uw.history, 'pushState');
    wrap(uw.history, 'replaceState');
    uw.addEventListener('popstate', rearm);
    uw.addEventListener('visibilitychange', () => { if (!document.hidden) rearm(); });
  },

  // ===== 自动点击“正在上课”条：无需预先拿 lesson_id，复用官方路由逻辑 =====
  startAutoClickOnOnLessonBar() {
    if (_autoOnLessonClickStarted) return;
    _autoOnLessonClickStarted = true;

    // 仅在非课堂页（首页/课表页等）生效
    if (/\/lesson\//.test(location.pathname)) return;

    const uw = (gm && gm.uw) ? gm.uw : (window.unsafeWindow || window);

    async function tryApiJumpFirst() {
      if (_autoOnLessonClickInProgress) return false;
      _autoOnLessonClickInProgress = true;
      try {
        const list = await getOnLesson();              // ← 强化后的版本
        const arr = Array.isArray(list) ? list : [];
        // A) 严格：status===1
        let on = arr.find(x => (x?.status === 1) && (x.lessonId || x.lesson_id || x.id));
        // B) 回退：没有严格匹配，但有 lessonId 就用第一条
        if (!on) {
          const withId = arr.find(x => (x && (x.lessonId || x.lesson_id || x.id)));
          if (withId) {
            console.warn('[雨课堂助手][WARN][AutoJoin][API] 没有 status===1，但存在 lessonId，使用回退项：', {
              status: withId.status,
              keys: Object.keys(withId || {}),
              sample: withId
            });
            on = withId;
          }
        }
        if (!on) {
          // 详细日志：环境、主机、列表长度与前 3 项
          try {
            console.warn('[雨课堂助手][ERR][AutoJoin][API] EMPTY on-lesson list', {
              host: location.hostname,
              path: location.pathname,
              length: Array.isArray(list) ? list.length : -1,
              sample: Array.isArray(list) ? list.slice(0, 3) : list
            });
          } catch {}
          _autoOnLessonClickInProgress = false; 
          return false;
        }
        const lessonId = on.lessonId || on.lesson_id || on.id;
        let target = null;
        
        if (lessonId) target = `/lesson/fullscreen/v3/${lessonId}`;
        else     target = `/v2/web/lesson/${lessonId}`; 
        if (location.pathname === target) { _autoOnLessonClickInProgress = false; return true; }

        // 为了少日志，先 replace 再 assign（站内有时也会 push /index）
        history.replaceState(null, '', location.href);
        location.assign(target);
        return true;
      } catch (e) {
        console.warn('[雨课堂助手][ERR][AutoJoin][API] 跳转失败：', e, {
          host: location.hostname,
          path: location.pathname
        });
        _autoOnLessonClickInProgress = false;
        return false;
      }
    }

    function attachGuardAndTrigger(root = uw.document) {
      const bar = root.querySelector('.onlesson .jump_lesson__bar');
      if (!bar || bar.__ykt_guard_bound__) return false;
      if (_autoOnLessonClickInProgress) return false;

      bar.__ykt_guard_bound__ = true;
      console.log('[雨课堂助手][INFO][AutoJoin][DOM] 发现 onlesson 条，接管点击（捕获阶段）');

      const handler = async (ev) => {
        ev.preventDefault();
        ev.stopImmediatePropagation?.();
        ev.stopPropagation();
        if (_autoOnLessonClickInProgress) return;

        // 延时阶梯：考虑 WS 刚推完 banner 但接口还没更新
        const delays = [0, 250, 600, 1200, 2000, 3000];
        for (const d of delays) {
          if (d) await new Promise(r => setTimeout(r, d));
          if (await tryApiJumpFirst()) return;
        }
        console.warn('[雨课堂助手][WARN][AutoJoin][DOM] on-lesson 接口仍为空，放弃本次点击');
        try {
          console.group('%c[AutoJoin][DOM] on-lesson 仍为空，放弃本次点击', 'color:#f60');
          console.log('env:', { host: location.hostname, path: location.pathname, href: location.href });
          console.log('retryDelays(ms):', delays);
          console.log('hint:', '可能是域/路径不匹配、会话未带上、或 WS/接口不同步导致。请展开上方 [getOnLesson] 折叠日志查看每个候选 URL 的状态与响应片段。');
          console.groupEnd();
        } catch {}
      };

      bar.addEventListener('click', handler, { capture: true });
      // 触发一次我们自己的 click（优先进入捕获处理器）
      try {
        const W = bar.ownerDocument?.defaultView || uw;
        const ClickEvt = W.MouseEvent || uw.MouseEvent;
        bar.dispatchEvent(new ClickEvt('click', { bubbles: true, cancelable: true, view: W }));
      } catch (e) {
        // 兜底：部分环境对 MouseEvent 构造器有限制
        try { bar.click(); } catch (_) {}
      }
      return true;
    }

    // A) 首选：直接 API 跳转（若此时就能拿到 on-lesson，就不必等 DOM）
    tryApiJumpFirst().then((ok) => {
      if (ok) return;
      // B) DOM 渲染后接管点击
      if (attachGuardAndTrigger()) return;
      const mo = new uw.MutationObserver(() => {
        if (attachGuardAndTrigger()) { mo.disconnect(); return; }
      });
      mo.observe(uw.document.documentElement, { childList: true, subtree: true });
      // setTimeout(() => mo.disconnect(), 10000);
    });
  },
};
