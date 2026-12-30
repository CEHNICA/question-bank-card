"use strict";
const { eagleSource, functionRange, functionSource } = require("./test_eagle_source");

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// functionRange 把「函数名括号后面第一个 {」当成函数体开头。applyUnifiedSaveToEagle 的
// 签名里有默认参数 meta = {}，会被当成函数体在签名处就收尾。把签名括号里的花括号换成
// 等长空格再取区间（偏移不变），仍然按函数名定位。
function blankSignatureBraces(source, name) {
  const at = source.indexOf(`function ${name}(`);
  if (at < 0) return source;
  const open = source.indexOf("(", at);
  const close = source.indexOf(")", open);
  if (open < 0 || close < 0) return source;
  return source.slice(0, open) + source.slice(open, close).replace(/[{}]/g, " ") + source.slice(close);
}


test('Eagle 7大核心Bug修复综合验证套件', async (t) => {
  const content = eagleSource();

  const helpersJs = fs.readFileSync(path.join(__dirname, 'qb-editor-helpers.js'), 'utf8');
  const unifiedJs = fs.readFileSync(path.join(__dirname, 'library-unified-editor.js'), 'utf8');

  await t.test('Bug 1 & Bug 2: 题卡统一编辑保留分值与选项 A–H 完整性', () => {
    // 1. 统一工作台样式与共享脚本接入（含 A–H 动态选项与预览光标联动）
    assert.ok(content.includes('/question-editor.css'), 'Eagle 页应接入 /question-editor.css');
    assert.ok(content.includes('/qb-editor-helpers.js'), 'Eagle 页应接入 /qb-editor-helpers.js');
    assert.ok(content.includes('/library-unified-editor.js'), 'Eagle 页应接入 /library-unified-editor.js');
    assert.match(helpersJs, /const OPTION_KEYS\s*=\s*\["A",\s*"B",\s*"C",\s*"D",\s*"E",\s*"F",\s*"G",\s*"H"\]/, '共享助手应声明 A–H 选项键');

    // 2. 光标联动支持题干/答案/解析及全部动态选项输入
    assert.ok(helpersJs.includes('bindPreviewCursorSync'), '共享助手应提供 bindPreviewCursorSync');
    assert.ok(unifiedJs.includes('buildInputsMap'), '统一工作台应映射题干/答案/解析及动态选项输入框');
    assert.ok(unifiedJs.includes('`${field} 选项`'), '应为选项输入框生成「X 选项」预览联动标签');

    // 3. 统一保存同步与分值/选项持久化
    assert.ok(content.includes('function applyUnifiedSaveToEagle('), '应定义 applyUnifiedSaveToEagle 同步题卡状态');
    assert.ok(content.includes('function buildEagleCardContentHtml('), '应定义 buildEagleCardContentHtml 渲染卡片 A–H 选项');
    assert.ok(content.includes("item?.score"), '统一保存同步应支持后端返回的题目分值同步');
    assert.ok(content.includes("['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].includes(slot)"), '卡片选项与配图渲染应完整支持 A–H');
  });

  await t.test('Bug 3: 未入库题试题篮导出兜底转换', () => {
    assert.ok(content.includes('function convertQuestionDataToExportItem('), '应包含 convertQuestionDataToExportItem 转换方法');
    assert.ok(content.includes('localQ = questionsData.find('), 'loadExportItems 应在 missing 时从 questionsData 兜底');
    assert.ok(content.includes('items.push(convertQuestionDataToExportItem(localQ'), '兜底题目应成功转入导出 items');
  });

  await t.test('Bug 4 & Bug 7: Escape 快捷键联动与 isTyping 判空覆盖', () => {
    // Escape 联动
    assert.ok(content.includes("if (typeof closeSolutionEditor === 'function') closeSolutionEditor();"), 'Escape 应联动关闭答案解析编辑器');

    // isTyping 扩展
    assert.ok(content.includes('document.activeElement.isContentEditable'), 'isTyping 应检查 isContentEditable 防止富文本打字被拦截');
  });

  await t.test('Bug 5: 原卷扫描件 404 容错降级提示', () => {
    assert.ok(content.includes('img.onerror = () => {'), '原卷 img 应注册 onerror 事件处理');
    assert.ok(content.includes('opErrorNotice'), '应生成 opErrorNotice 友好提示卡片');
    assert.ok(content.includes('未找到高清原卷扫描件'), '应展示未找到高清原卷扫描件文案');
  });

  await t.test('Bug 6: 试题复制安全上下文 fallback 兜底', () => {
    assert.ok(content.includes('function copyTextToClipboard('), '应包含 copyTextToClipboard 统一复制方法');
    assert.ok(content.includes("document.execCommand('copy')"), '应包含 execCommand fallback');
    assert.ok(content.includes('copyTextToClipboard(textToCopy'), 'copyQuestionText 应调用 copyTextToClipboard');
  });

  await t.test('标签浮层搜索必须按输入收列表', () => {
    const slice = functionSource(content, 'renderTagFilterDropdownList');
    assert.ok(slice, '必须定义 renderTagFilterDropdownList()');
    assert.match(slice, /dropTagSearchInput/, '重画标签列表时必须读取搜索框');
    assert.match(slice, /matchTagByQuery/, '必须走和联想框同一套名字/别名/拼音匹配');
    assert.match(slice, /没有匹配/, '一个都对不上时要有空态，不能继续铺全表');
    assert.match(content, /id="dropTagSearchInput"[\s\S]{0,180}oninput="renderTagFilterDropdownList\(\)"/);
  });

  await t.test('筛选条一个维度只有一个值时不画组头', () => {
    const slice = functionSource(content, 'renderInlineActiveChips');
    assert.ok(slice, '必须定义 renderInlineActiveChips()');
    assert.match(slice, /tagChips\.length > 1[\s\S]{0,160}renderFilterGroupHead\('标签·'/, '标签只在多值时画「标签·全含/任一」组头');
    assert.match(slice, /typeChips\.length > 1[\s\S]{0,80}renderFilterGroupHead\('题型'/, '题型只在多值时画组头');
    assert.match(slice, /starChips\.length > 1[\s\S]{0,80}renderFilterGroupHead\('评分'/, '评分只在多值时画组头');
    assert.match(slice, /statusChips\.length > 1[\s\S]{0,80}renderFilterGroupHead\('完整度与笔记'/, '完整度只在多值时画组头');
    assert.doesNotMatch(
      slice,
      /if \(tagChips\.length\) \{\s*const logicLabel[\s\S]{0,80}renderFilterGroupHead/,
      '不得无条件地给单值标签再画一颗组头'
    );
  });

  await t.test('顶栏关键词搜索覆盖右侧详情字段', () => {
    const slice = functionSource(content, 'questionMatchesKeyword');
    assert.ok(slice, '必须抽出 questionMatchesKeyword()');
    assert.match(slice, /getQuestionAnnotation/, '必须搜自定义名称/注释/链接');
    assert.match(slice, /q\.tags/, '必须搜本题已贴标签');
    assert.match(slice, /matchTagByQuery/, '标签要命中别名/拼音');
    assert.match(slice, /readUserFolders/, '必须搜所属自定义文件夹名');
    assert.match(slice, /isQuestionInDocFolder/, '必须搜所属试卷/教材名');
    assert.match(slice, /onenote/, '必须搜 OneNote 页标题');
    assert.match(
      content,
      /if \(s\.keyword && !questionMatchesKeyword\(q, s\.keyword\)\) return false;/,
      'questionMatchesFilterSpec 必须走 questionMatchesKeyword'
    );
    assert.match(
      content,
      /aria-label="搜索题目、答案、解析、标签"/,
      '搜索框无障碍标签写明搜索范围'
    );
    assert.match(
      content,
      /title="搜索题目、答案、解析、标签，按 \/ 聚焦"/,
      '悬停提示写明搜索范围与快捷键'
    );
    assert.match(content, /placeholder="搜索题目、答案、解析、标签…"/, '占位文案说明搜索范围');
  });

  await t.test('筛选条项目与文件夹不得双写同一份卷子', () => {
    assert.match(content, /function folderCoversPaperChip\(/, '必须有 folderCoversPaperChip()');
    assert.match(content, /function clearActiveFolderScope\(/, '关掉文件夹时要清被覆盖的项目条件');
    const slice = functionSource(content, 'renderInlineActiveChips');
    assert.ok(slice, '必须定义 renderInlineActiveChips()');
    assert.match(slice, /folderCoversPaperChip\(folderNode\)/, '画项目胶囊前必须检查文件夹是否已覆盖');
    assert.match(slice, /paperId && !paperCoveredByFolder/, '被覆盖时不得再画项目胶囊');
    assert.match(slice, /clearActiveFolderScope\(\)/, '文件夹胶囊的 × 必须走 clearActiveFolderScope');
  });

  await t.test('复制题目为图片能力验证 (copyQuestionImage)', () => {
    // 1. 函数定义与后端接口调用
    assert.ok(content.includes('async function copyQuestionImage(qid, button = null)'), '应包含 copyQuestionImage 函数');
    assert.ok(content.includes('/api/library/copy-image'), '应调用 /api/library/copy-image 后端出图接口');
    assert.ok(content.includes("mode: 'combined'"), '出图模式应为 combined 完整题面与配图');
    assert.ok(content.includes('正在生成…'), '出图期间按钮需显示正在生成提示');

    // 2. 界面挂载点：右键菜单、快速审题弹窗（右侧属性面板已不再重复放复制图片）
    assert.ok(content.includes("copyQuestionImage('${q.id}')"), '右键菜单中应能触发 copyQuestionImage');
    assert.ok(content.includes('id="qlCopyImageBtn"'), '快速审题中应包含 qlCopyImageBtn 按钮');

    // 3. 全局快捷键与说明
    assert.ok(content.includes("e.ctrlKey && e.shiftKey && (e.key === 'C' || e.key === 'c')"), '应支持 Ctrl+Shift+C 快捷键');
    assert.ok(content.includes('Ctrl + Shift + C'), '快捷键指南弹窗应声明 Ctrl + Shift + C');
  });

  await t.test('试题卡片右键菜单与操作栏优雅收纳 (openQuestionContextMenu)', () => {
    // 1. 试题专属右键菜单定义：已整合为单一「编辑」入口
    assert.ok(content.includes('function openQuestionContextMenu(e, qid)'), '应包含 openQuestionContextMenu 函数');
    assert.ok(content.includes('复制题目图片'), '右键菜单应包含复制题目图片选项');
    assert.ok(content.includes('全屏快速审题'), '右键菜单应包含全屏快速审题选项');
    assert.ok(content.includes("openSolutionEditorForId('${q.id}', { focusField: 'stem' })"), '右键菜单应统一调用 openSolutionEditorForId 定位到题干编辑');
    assert.ok(!content.includes('修改与校订题目'), '右键菜单不应保留分裂的「修改与校订题目」旧入口');
    assert.ok(!content.includes('编辑答案与解析'), '右键菜单不应保留分裂的「编辑答案与解析」旧入口');
    // 核验证据在题卡按钮上，右键不再重复
    assert.ok(content.includes('核验证据'), '题卡应保留核验证据入口');
    assert.ok(!content.includes('核验证据 (原卷扫描件)'), '右键不应再重复核验证据');

    // 2. 卡片与紧凑行挂载 oncontextmenu 与 ··· 更多按钮
    assert.ok(content.includes("oncontextmenu=\"openQuestionContextMenu(event, '${q.id}')\""), '卡片与行节点应绑定 oncontextmenu');
    assert.ok(content.includes("openQuestionContextMenu(event, '${q.id}')"), '卡片更多按钮点击应触发 openQuestionContextMenu');
  });

  await t.test('Eagle 统一编辑工作台接入与题干版本迁移持久化', () => {
    assert.ok(content.includes('eagle-solution-editor.js'), 'Eagle 页必须加载 /eagle-solution-editor.js');
    assert.ok(content.includes('library-unified-editor.js'), 'Eagle 页必须加载 /library-unified-editor.js');
    assert.ok(content.includes('function openSolutionEditorFromQuickLook('), '应定义 openSolutionEditorFromQuickLook()');
    assert.ok(content.includes('function openEditFromQuickLook('), '应定义 openEditFromQuickLook()');
    assert.ok(content.includes('function openSolutionEditorForId('), '应定义 openSolutionEditorForId()');
    assert.ok(content.includes('window.renderQuickLook ='), '应暴露 window.renderQuickLook 供保存后联动刷新');
    assert.ok(content.includes("'quickLookQuestionId'"), '应暴露 window.quickLookQuestionId');
    assert.ok(content.includes("onclick=\"openSolutionEditorFromQuickLook()\""), 'QuickLook 解析区按钮应接入统一编辑工作台并聚焦答案解析');
    assert.ok(content.includes("openSolutionEditorForId('${q.id}')"), '题卡解析编辑入口应保留');

    const saveRange = functionRange(blankSignatureBraces(content, 'applyUnifiedSaveToEagle'), 'applyUnifiedSaveToEagle');
    const saveSlice = content.slice(saveRange.start, saveRange.end);
    assert.ok(saveRange.start > 0 && saveRange.end > saveRange.start, '应定义 applyUnifiedSaveToEagle 与转发兼容入口');
    assert.ok(
      functionRange(content, 'openEditQuestionModal').start > 0,
      '应定义 openEditQuestionModal 转发兼容入口'
    );
    assert.ok(saveSlice.includes('migrateQuestionIdAfterEdit'), '题干改版生成新 UUID 后应迁移前端题卡 ID');
    assert.ok(saveSlice.includes('buildEagleCardContentHtml'), '保存同步时应重建前端题卡排版正文');

    assert.ok(unifiedJs.includes('nextBaseRevision = null'), '题干发布新版本后再保存解析应清空旧版 base_revision 触发安全资产迁移');
    assert.ok(unifiedJs.includes('base_revision: nextBaseRevision ?? null'), '保存正式解析应携带 base_revision');
    assert.ok(!unifiedJs.includes('close();\n      saveCurrent('), '后端保存失败时不得关闭工作台丢弃用户输入');
  });

  await t.test('打开已关联 OneNote 笔记期间必须显示等待条直到唤醒完成', () => {
    const openSlice = functionSource(content, 'openOneNotePage');
    const createSlice = functionSource(content, 'createOneNotePage');
    assert.ok(openSlice && createSlice, '应定义 openOneNotePage 与 createOneNotePage');
    assert.ok(openSlice.includes('showOneNoteBusy(qid, ONE_NOTE_OPEN_STEPS)'), 'openOneNotePage 应显示顶部等待条与按钮忙态');
    assert.ok(openSlice.includes('/onenote/open?wait=1'), 'openOneNotePage 应同步等待唤醒结束再关闭等待条');
    assert.ok(openSlice.includes('hideOneNoteBusy(token)'), 'openOneNotePage 必须在 finally 中收起等待条');
  });

  await t.test('跨行 $$ \\begin{array}...\\end{array} $$ 与裸数学环境必须整块保留给 KaTeX 渲染', () => {
    const vm = require('node:vm');
    const katex = require(path.join(__dirname, 'vendor/katex/katex.min.js'));
    assert.ok(content.includes('function formatEagleStemBlocksHtml(rawStem)'), '应定义共享题干块格式化函数 formatEagleStemBlocksHtml');

    ['convertPaperQuestionToItem', 'convertLibraryListItem', 'buildEagleCardContentHtml'].forEach((fnName) => {
      const fnSlice = functionSource(content, fnName);
      assert.ok(fnSlice, `应定义 ${fnName}`);
      assert.ok(fnSlice.includes('formatEagleStemBlocksHtml('), `${fnName} 应调用共享 formatEagleStemBlocksHtml`);
      assert.ok(!/rawStem[\s\S]{0,40}\.split\(['"]\\n['"]\)/.test(fnSlice), `${fnName} 不应再按行拆分 rawStem 破坏跨行公式`);
    });

    const escSrc = functionSource(content, 'escapeHtml');
    const fmtSrc = functionSource(content, 'formatEagleStemBlocksHtml');
    assert.ok(escSrc && fmtSrc, '应能提取 escapeHtml 与 formatEagleStemBlocksHtml 源码');
    const sandbox = {};
    vm.runInNewContext(`${escSrc}\n${fmtSrc}`, sandbox);

    const arrayStem = [
      '下表是拉力 $F$（单位：$\\mathrm{N}$）与弹簧伸长长度 $x$（单位：$\\mathrm{cm}$）的相关数据：',
      '$$',
      '\\begin{array}{|c|c|c|c|c|c|}',
      '\\hline',
      'F & 1 & 2 & 3 & 4 & 5 \\\\',
      '\\hline',
      'x & 14.2 & 28.8 & 41.3 & 57.5 & 70.2 \\\\',
      '\\hline',
      '\\end{array}',
      '$$',
      '描点画出弹簧伸长长度随拉力变化的图象。',
    ].join('\n');

    const renderedHtml = sandbox.formatEagleStemBlocksHtml(arrayStem);
    const mathDivs = [...renderedHtml.matchAll(/<div class="eagle-stem-math[^"]*overflow-x-auto[^"]*">([\s\S]*?)<\/div>/g)];
    assert.equal(mathDivs.length, 1, '跨行 $$...$$ 表格必须保留在同一个 .eagle-stem-math 块内');
    assert.equal((renderedHtml.match(/<p /g) || []).length, 2, '表格前后的两行普通文本应各自保持 <p>');

    const unescapedLatex = mathDivs[0][1]
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#039;/g, "'")
      .replace(/^\$\$|\$\$$/g, '')
      .trim();
    const katexHtml = katex.renderToString(unescapedLatex, { displayMode: true, throwOnError: true });
    assert.ok(katexHtml.includes('katex-display') && katexHtml.includes('arraycolsep'), '真实 KaTeX 应成功把整块 array 渲染为数学表格');

    const bareCasesHtml = sandbox.formatEagleStemBlocksHtml('解方程组：\n\\begin{cases}\nx + y = 3 \\\\\nx - y = 1\n\\end{cases}');
    const bareMatch = bareCasesHtml.match(/<div class="eagle-stem-math[^"]*">([\s\S]*?)<\/div>/);
    assert.ok(bareMatch && bareMatch[1].startsWith('$$') && bareMatch[1].endsWith('$$'), '未外包定界符的跨行 cases 环境也应自动包裹成 $$...$$ 整块');
    const bareTex = bareMatch[1].replace(/^\$\$|\$\$$/g, '').trim();
    assert.ok(katex.renderToString(bareTex, { displayMode: true, throwOnError: true }).includes('katex-display'));
  });

  await t.test('统一编辑换新版本号后同步迁移自建文件夹与资料文件夹引用', () => {
    const vm = require('node:vm');
    const helpers = [
      functionSource(content, 'replaceQuestionIdInList'),
      functionSource(content, 'migrateQuestionIdInFolderData'),
    ].join('\n');
    assert.ok(helpers.includes('function migrateQuestionIdInFolderData('), '应定义文件夹引用迁移纯函数');
    const sandbox = {};
    vm.runInNewContext(`${helpers}\nglobalThis.migrate = migrateQuestionIdInFolderData;`, sandbox);
    const folders = [
      { id: 'uf1', name: '9题', questionIds: ['old', 'q2', 'old'] },
      { id: 'uf2', name: '不动', questionIds: ['q3'] },
    ];
    const overrides = {
      doc1: {
        added: ['old', 'q2'],
        removed: ['old', 'q5'],
        sections: { old: { label: '旧' }, q8: { label: '保' }, new: { label: '已有' } },
      },
      doc2: { added: ['q9'] },
    };
    const migrated = sandbox.migrate(folders, overrides, 'old', 'new');
    const out = JSON.parse(JSON.stringify(migrated));
    assert.deepEqual(out.folders[0].questionIds, ['new', 'q2'], '文件夹内旧版本号应替换为新版本号并去重');
    assert.deepEqual(out.folders[1].questionIds, ['q3'], '无旧引用的文件夹保持不变');
    assert.deepEqual(out.overrides.doc1.added, ['new', 'q2']);
    assert.deepEqual(out.overrides.doc1.removed, ['new', 'q5']);
    assert.deepEqual(out.overrides.doc1.sections, {
      new: { label: '已有' },
      q8: { label: '保' },
    }, '资料文件夹章节映射应迁移，已有新版本键优先保留');
    assert.deepEqual(out.overrides.doc2, { added: ['q9'] });
    assert.equal(out.foldersChanged, true);
    assert.equal(out.overridesChanged, true);

    const unchanged = JSON.parse(JSON.stringify(
      sandbox.migrate([{ id: 'uf3', questionIds: ['q1'] }], { doc3: { added: ['q1'] } }, 'old', 'new'),
    ));
    assert.equal(unchanged.foldersChanged, false);
    assert.equal(unchanged.overridesChanged, false);

    const migrateRange = functionSource(content, 'migrateQuestionIdAfterEdit');
    assert.match(migrateRange, /migrateQuestionIdInFolderData/, '编辑版本迁移应调用文件夹纯函数');
    assert.match(migrateRange, /readUserFolders/, '编辑版本迁移应读取自建文件夹');
    assert.match(migrateRange, /writeUserFolders/, '编辑版本迁移应写回并同步自建文件夹');
    assert.match(migrateRange, /readDocFolderOverrides/, '编辑版本迁移应读取资料文件夹覆盖');
    assert.match(migrateRange, /writeDocFolderOverrides/, '编辑版本迁移应写回资料文件夹覆盖');
    assert.match(migrateRange, /renderFolderTree/, '迁移后应重绘文件夹树，更新计数');
  });
});
