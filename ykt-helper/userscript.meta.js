import { BrowserTargets } from '../ykt-helper-desktop/packages/contracts/src/browser.ts';

const entries = BrowserTargets.flatMap(({ startUrl }) => {
  const { origin } = new URL(startUrl);
  return ['/', '/web', '/web/*', '/m/v2*'].map(path => `// @match        ${origin}${path}`);
});

export const meta = `
// ==UserScript==
// @name         AI雨课堂助手（JS版）
// @namespace    https://github.com/ZaytsevZY/yuketang-helper-auto
// @version      1.21.3
// @description  课堂习题提示，AI解答习题
// @license      MIT
// @icon         https://www.google.com/s2/favicons?sz=64&domain=yuketang.cn
${entries.join('\n')}
// @match        https://*.yuketang.cn/lesson/fullscreen/v3/*
// @match        https://*.yuketang.cn/v2/web/*
// @grant        GM_addStyle
// @grant        GM_notification
// @grant        GM_xmlhttpRequest
// @grant        GM_openInTab
// @grant        GM_getTab
// @grant        GM_getTabs
// @grant        GM_saveTab
// @grant        unsafeWindow
// @run-at       document-start
// @require      https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js
// @require      https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-svg.min.js
// ==/UserScript==
`;
