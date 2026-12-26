/* ==========================================================================
 * 题有据 · 坐标系内置安全数学引擎入口（单源复导出自 whiteboard-ink-engine.js）
 * ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./whiteboard-ink-engine.js'));
  } else {
    root.WhiteboardMathEngine = factory(root.WhiteboardInkEngine);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (inkEngine) {
  'use strict';
  if (inkEngine && inkEngine.MathEngine) {
    return inkEngine.MathEngine;
  }
  return (typeof globalThis !== 'undefined' && globalThis.WhiteboardMathEngine) || {};
}));
