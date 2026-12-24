import { BrowserEnvironment, parseLessonPage } from '@ykt/contracts';
import { describe, expect, it } from 'vitest';

import {
  environmentForUrl,
  isAllowedYuketangUrl,
  isClassroomUrl,
  resolveYuketangNavigation,
  targetForEnvironment,
} from '../../apps/desktop/main/browser-policy.js';

describe('embedded browser policy', () => {
  it.each([
    'https://www.yuketang.cn/web',
    'https://pro.yuketang.cn/web',
    'https://changjiang.yuketang.cn/v2/web/index',
    'https://huanghe.yuketang.cn/web',
    'https://school.yuketang.cn/',
  ])('allows Yuketang HTTPS navigation: %s', (url) => {
    expect(isAllowedYuketangUrl(url)).toBe(true);
  });

  it.each([
    'http://www.yuketang.cn/web',
    'https://yuketang.cn.example.com/',
    'file:///C:/Windows/System32/config',
    'javascript:alert(1)',
    'not a url',
  ])('rejects navigation outside the trusted origin: %s', (url) => {
    expect(isAllowedYuketangUrl(url)).toBe(false);
  });

  it('recognizes Huanghe classroom and archived report URLs only on its exact host', () => {
    const host = 'https://huanghe.yuketang.cn';
    expect(targetForEnvironment(BrowserEnvironment.Huanghe)).toMatchObject({
      label: '黄河雨课堂',
      startUrl: host + '/web',
    });
    expect(environmentForUrl(host + '/v2/web/index')).toBe('huanghe');
    expect(
      environmentForUrl('https://huanghe.yuketang.cn.example.org/web'),
    ).toBeUndefined();
    for (const [path, archived] of [
      ['/lesson/fullscreen/v3/123/ppt/4', false],
      ['/v2/web/student-lesson-report/5/123', true],
      ['/m/v2/lesson/student/123/overview', true],
    ] as const) {
      expect(parseLessonPage(host + path)).toEqual({
        environment: 'huanghe',
        lessonId: '123',
        archived,
      });
    }
  });

  it('maps the existing environment entry points', () => {
    expect(targetForEnvironment(BrowserEnvironment.Changjiang).startUrl).toBe(
      'https://changjiang.yuketang.cn/web',
    );
    expect(environmentForUrl('https://pro.yuketang.cn/v2/web/index')).toBe(
      BrowserEnvironment.Pro,
    );
  });

  it('recognizes only classroom routes for the screen wake lock', () => {
    expect(
      isClassroomUrl('https://pro.yuketang.cn/lesson/fullscreen/v3/123'),
    ).toBe(true);
    expect(
      isClassroomUrl('https://www.yuketang.cn/m/v2/lesson/student/123'),
    ).toBe(true);
    expect(isClassroomUrl('https://pro.yuketang.cn/web')).toBe(false);
  });

  it('resolves address bar input without leaving Yuketang', () => {
    expect(
      resolveYuketangNavigation(
        'pro.yuketang.cn/web',
        'https://pro.yuketang.cn/lesson/1',
      ),
    ).toBe('https://pro.yuketang.cn/web');
    expect(
      resolveYuketangNavigation('/web', 'https://pro.yuketang.cn/lesson/1'),
    ).toBe('https://pro.yuketang.cn/web');
    expect(() =>
      resolveYuketangNavigation(
        'https://example.com',
        'https://pro.yuketang.cn/web',
      ),
    ).toThrow('只能打开雨课堂 HTTPS 地址');
  });
});
