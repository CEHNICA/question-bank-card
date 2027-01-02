    // workbench-render.js —— 从 eagle/workbench.js 拆出来的纯函数。
    // 只依赖别的函数与浏览器内置对象，不碰脚本顶层的 const/let
    // （classic script 之间那些看不见）。它们仍然是全局函数声明，
    // 页面里的调用点一个字都不用改。

    function escapeHtml(str) {
      if (!str) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }

    function renderEagleStemWithFiguresHtml(rawStem, stemFigures, qNum, opts) {
      const src = String(rawStem || '');
      const options = (opts && typeof opts === 'object') ? opts : {};
      // 解析专用图（anchor_host='analysis'）跟着解析走，题干里不出现
      const figs = (Array.isArray(stemFigures) ? stemFigures : []).filter(f => f && (f.anchor_host || 'stem') !== 'analysis');
      if (!figs.length) return formatEagleStemBlocksHtml(src);
      const docId = options.docId || '';
      const number = options.number == null ? qNum : options.number;
      const multi = options.multi || 'grid';
      const pubId = options.pubId || '';
      const rawFiguresAll = Array.isArray(options.rawFigures) ? options.rawFigures : null;
      const figIndexOf = (f) => (rawFiguresAll ? rawFiguresAll.indexOf(f) : -1);
      const keyOf = (f) => (typeof figureLayoutKey === 'function' ? figureLayoutKey(f, docId, number) : '');
      const layoutOf = (f) => {
        if (typeof figureLayoutOf !== 'function') return 'auto';
        const own = figureLayoutOf(f, docId, number);
        return own === 'auto' ? 'auto' : own;
      };
      const computeWrap = (f, hasAnchor) => {
        const lay = layoutOf(f);
        if (lay === 'inline' || lay === 'behind' || lay === 'block') return lay;
        if (typeof window !== 'undefined' && window.QBRender && typeof window.QBRender.computeFigureLayout === 'function') {
          const res = window.QBRender.computeFigureLayout({
            widthMm: f && f.width_mm != null ? Number(f.width_mm) : null,
            columnWidthMm: 178,
            layout: lay === 'float' ? 'right' : lay === 'float-left' ? 'left' : lay,
            hasAnchor,
            hasRowGroup: Boolean(f && typeof f.row_group === 'string' && f.row_group.trim()),
            stemLength: src.trim().length,
            mode: 'display',
          });
          if (res.wrapMode === 'left') return 'float-left';
          if (res.wrapMode === 'right') return 'float';
          return 'block';
        }
        if (lay === 'float' || lay === 'float-left') {
          const wMm = f && f.width_mm != null && Number.isFinite(Number(f.width_mm)) ? Number(f.width_mm) : null;
          const wrapMax = typeof EAGLE_FIGURE_WRAP_MAX_MM === 'number' ? EAGLE_FIGURE_WRAP_MAX_MM : 103.24;
          if (wMm !== null && wMm > wrapMax + 0.15) return 'block';
        }
        return lay;
      };
      // NOTE: 必须把 computeWrap 解析后的实际姿态传给 eagleFigureGridHtml，否则超宽（>103mm）环绕图
      // 虽已退回末尾，仍会被原始 layoutOf 重新包进 .eagle-q-figure-anchor 而被 72% 截断。
      const resolvedUnanchoredLayout = (f) => computeWrap(f, false);
      const resolvedAnchoredLayout = (f) => computeWrap(f, true);
      const kept = eagleFigureAnchors(src, figs);
      if (!kept.length) {
        // 与编辑预览对齐：未锚定但处于右上/左上环绕（含长题干 auto 浮图）的图挂在题干首部，让正文自然环绕。
        const topFloats = [];
        const tailFigs = [];
        figs.forEach((f) => {
          const resolved = computeWrap(f, false);
          if (resolved === 'float' || resolved === 'float-left') {
            topFloats.push({ f, layout: resolved });
          } else {
            tailFigs.push(f);
          }
        });
        if (topFloats.length) {
          const leadHtml = topFloats.map(({ f, layout }) =>
            eagleFigureHtml(f, qNum, {
              layout, anchored: true, topFloat: true, intentLayout: layoutOf(f), figKey: keyOf(f), docId, number, pubId, figIndex: figIndexOf(f),
            })
          ).join('');
          const tailHtml = tailFigs.length
            ? eagleFigureGridHtml(tailFigs, qNum, { multi, docId, number, pubId, rawFigures: rawFiguresAll, figKeyOf: keyOf, layoutFor: resolvedUnanchoredLayout, rawLayoutFor: layoutOf })
            : '';
          return leadHtml + formatEagleStemBlocksHtml(src) + tailHtml;
        }
        return formatEagleStemBlocksHtml(src) + eagleFigureGridHtml(figs, qNum, { multi, docId, number, pubId, rawFigures: rawFiguresAll, figKeyOf: keyOf, layoutFor: resolvedUnanchoredLayout, rawLayoutFor: layoutOf });
      }
      const used = new Set(kept.map(hit => hit.f));
      const parts = [];
      let cursor = 0;
      let idx = 0;
      while (idx < kept.length) {
        const hit = kept[idx];
        let endIdx = idx + 1;
        while (endIdx < kept.length && kept[endIdx].end === hit.end) endIdx += 1;
        parts.push(formatEagleStemBlocksHtml(src.slice(cursor, hit.end)));
        const batch = kept.slice(idx, endIdx).map(item => item.f);
        if (batch.length >= 2) {
          parts.push(eagleFigureGridHtml(batch, qNum, { multi, docId, number, pubId, rawFigures: rawFiguresAll, figKeyOf: keyOf, layoutFor: resolvedAnchoredLayout, rawLayoutFor: layoutOf }));
        } else {
          const layout = computeWrap(hit.f, true);
          const anchored = layout === 'auto' || layout === 'float' || layout === 'float-left';
          parts.push(eagleFigureHtml(hit.f, qNum, {
            layout: layout === 'auto' ? 'anchor' : layout, anchored, intentLayout: layoutOf(hit.f), figKey: keyOf(hit.f), docId, number, pubId, figIndex: figIndexOf(hit.f),
          }));
        }
        cursor = hit.end;
        idx = endIdx;
      }
      parts.push(formatEagleStemBlocksHtml(src.slice(cursor)));
      const unanchoredRest = figs.filter(f => !used.has(f));
      if (unanchoredRest.length) {
        parts.push(eagleFigureGridHtml(unanchoredRest, qNum, { multi, docId, number, pubId, rawFigures: rawFiguresAll, figKeyOf: keyOf, layoutFor: resolvedUnanchoredLayout, rawLayoutFor: layoutOf }));
      }
      return parts.join('');
    }

    function renderEagleAnalysisWithFiguresHtml(rawAnalysis, figures, qNum, opts) {
      const src = String(rawAnalysis || '');
      if (!src.trim()) return '';
      const options = (opts && typeof opts === 'object') ? opts : {};
      const figs = (Array.isArray(figures) ? figures : []).filter(f => f && (f.anchor_host || 'stem') === 'analysis');
      const docId = options.docId || '';
      const number = options.number == null ? qNum : options.number;
      const multi = options.multi || 'grid';
      const keyOf = (f) => (typeof figureLayoutKey === 'function' ? figureLayoutKey(f, docId, number) : '');
      const layoutOf = (f) => (typeof figureLayoutOf === 'function' ? figureLayoutOf(f, docId, number) : 'auto');
      const kept = eagleFigureAnchors(src, figs);
      if (!kept.length) {
        return escapeHtml(src.trim()) + eagleFigureGridHtml(figs, qNum, { multi, docId, number, figKeyOf: keyOf, layoutFor: layoutOf });
      }
      const used = new Set(kept.map(hit => hit.f));
      const parts = [];
      let cursor = 0;
      for (const hit of kept) {
        parts.push(escapeHtml(src.slice(cursor, hit.end)));
        const layout = layoutOf(hit.f);
        const anchored = layout === 'auto' || layout === 'float' || layout === 'float-left';
        parts.push(eagleFigureHtml(hit.f, qNum, { layout: layout === 'auto' ? 'anchor' : layout, anchored, figKey: keyOf(hit.f), docId, number }));
        cursor = hit.end;
      }
      parts.push(escapeHtml(src.slice(cursor)));
      parts.push(eagleFigureGridHtml(figs.filter(f => !used.has(f)), qNum, { multi, docId, number, figKeyOf: keyOf, layoutFor: layoutOf }));
      return parts.join('');
    }

    function formatEagleStemBlocksHtml(rawStem) {
      const normalized = String(rawStem || '').replace(/\r\n?/g, '\n');
      if (!normalized.trim()) return '';

      // 列表题卡也使用公共表格解析器，避免逐行包进 <p> 后把管道表打散。
      const renderer = typeof window !== 'undefined' && window.QBRender;
      const tables = renderer && (normalized.includes('|') || /<table/i.test(normalized))
        ? renderer.findTables(normalized) : [];
      if (tables.length) {
        const blocks = [];
        let from = 0;
        tables.forEach((table) => {
          blocks.push(formatEagleStemBlocksHtml(normalized.slice(from, table.start)));
          const host = document.createElement('div');
          renderer.renderTypeset(host, normalized.slice(table.start, table.end), { empty: '' });
          blocks.push(host.innerHTML);
          from = table.end;
        });
        blocks.push(formatEagleStemBlocksHtml(normalized.slice(from)));
        return blocks.join('');
      }

      const pClass = 'font-serif leading-relaxed mb-2 text-slate-800 text-sm sm:text-base';
      const mathBlockClass = `eagle-stem-math ${pClass} overflow-x-auto`;
      const pushTextLines = (chunk, out) => {
        if (!chunk) return;
        chunk.split('\n').forEach((line) => {
          if (line.trim()) {
            out.push(`<p class="${pClass}">${escapeHtml(line)}</p>`);
          }
        });
      };

      const tokenRe = /(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|(?<!\\)\$[^$\n]+\$|\\\([^\n]*?\\\)|\\begin\{(array|cases|rcases|aligned|align\*?|alignedat|gather\*?|gathered|matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|smallmatrix|split|multline\*?)\}[\s\S]*?\\end\{\2\})/g;
      const htmlParts = [];
      let cursor = 0;
      let match;

      while ((match = tokenRe.exec(normalized)) !== null) {
        const token = match[0];
        const isBareEnv = Boolean(match[2]);
        const isMultilineDisplay = token.includes('\n') && (token.startsWith('$$') || token.startsWith('\\['));
        if (!isBareEnv && !isMultilineDisplay) {
          continue;
        }
        const before = normalized.slice(cursor, match.index);
        // 避免把行尾反斜杠或半开定界符拆开；若前置切片只含空白则直接略过
        pushTextLines(before, htmlParts);
        const mathSource = isBareEnv ? `$$\n${token}\n$$` : token;
        htmlParts.push(`<div class="${mathBlockClass}">${escapeHtml(mathSource)}</div>`);
        cursor = match.index + token.length;
      }

      pushTextLines(normalized.slice(cursor), htmlParts);
      return htmlParts.join('');
    }

    function formatUpdateBytes(bytes) {
      const n = Number(bytes) || 0;
      if (n <= 0) return '0 MB';
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
      return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    }

    function formatUpdateSpeed(bps) {
      const n = Number(bps) || 0;
      if (n <= 0) return '测速中…';
      if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB/s`;
      return `${(n / 1024).toFixed(0)} KB/s`;
    }

    function formatUpdateEta(seconds) {
      const s = Number(seconds);
      if (!Number.isFinite(s) || s <= 0) return '';
      if (s < 60) return ` · 约剩 ${Math.ceil(s)} 秒`;
      const m = Math.floor(s / 60);
      const rem = Math.ceil(s % 60);
      return ` · 约剩 ${m} 分 ${rem} 秒`;
    }

    function applyUpdateProgressCard(prefix, progress) {
      const box = document.getElementById(`${prefix}Progress`);
      const stageEl = document.getElementById(`${prefix}ProgressStage`);
      const pctEl = document.getElementById(`${prefix}ProgressPct`);
      const fillEl = document.getElementById(`${prefix}ProgressFill`);
      const bytesEl = document.getElementById(`${prefix}ProgressBytes`);
      const speedEl = document.getElementById(`${prefix}ProgressSpeed`);
      if (!box) return;
      if (!progress || ['idle', 'failed', 'cancelled'].includes(progress.status)) {
        box.classList.add('hidden');
        if (fillEl) fillEl.classList.remove('is-indeterminate');
        return;
      }
      box.classList.remove('hidden');
      const status = String(progress.status || '');
      const total = Number(progress.bytes_total) || 0;
      const done = Number(progress.bytes_downloaded) || 0;
      const pct = Number(progress.percent) || 0;
      const indeterminate = status === 'preparing' || (status === 'downloading' && total <= 0);
      if (stageEl) stageEl.textContent = progress.stage_label || '正在从官网下载更新…';
      if (pctEl) pctEl.textContent = indeterminate ? '准备中' : `${pct.toFixed(total > 0 && pct < 100 ? 1 : 0)}%`;
      if (fillEl) {
        fillEl.classList.toggle('is-indeterminate', indeterminate);
        fillEl.style.width = indeterminate ? '38%' : `${Math.max(0, Math.min(100, pct))}%`;
      }
      if (bytesEl) {
        bytesEl.textContent = total > 0
          ? `${formatUpdateBytes(done)} / ${formatUpdateBytes(total)}`
          : (done > 0 ? `已下载 ${formatUpdateBytes(done)}` : '正在连接 tiyouju.com…');
      }
      if (speedEl) {
        if (status === 'ready') speedEl.textContent = '安装包已校验';
        else if (status === 'cancelling') speedEl.textContent = '正在停止下载…';
        else if (status === 'verifying') speedEl.textContent = '正在校验 SHA-256…';
        else if (status === 'backing_up') speedEl.textContent = '正在备份题库…';
        else if (status === 'launching' || status === 'succeeded') speedEl.textContent = '即将启动安装程序';
        else speedEl.textContent = `${formatUpdateSpeed(progress.speed_bps)}${formatUpdateEta(progress.eta_seconds)}`;
      }
    }

    /**
     * 题干速览气泡里的数学公式排版。
     *
     * 紧凑行、试题篮的题干在 data-tip-title 里放的是 LaTeX 源码（$...$），
     * 气泡正文先用 textContent 写入（不把题干当 HTML 注入），再让 KaTeX 只接管
     * 数学段；不传 data-tip-math 的气泡（文件夹名、来源等）完全不受影响。
     */
    function renderEagleTipMath(el) {
      if (!el || typeof window.renderMathInElement !== 'function') return;
      try {
        window.renderMathInElement(el, {
          delimiters: [
            { left: '$$', right: '$$', display: true },
            { left: '\\[', right: '\\]', display: true },
            { left: '$', right: '$', display: false },
            { left: '\\(', right: '\\)', display: false }
          ],
          throwOnError: false,
          errorColor: '#dc2626',
          strict: false,
          trust: true,
          macros: Object.assign({}, (window.QBRender && window.QBRender.KATEX_MACROS) || {})
        });
      } catch (err) {
        console.warn('KaTeX tip render error:', err);
      }
    }

    function showEagleHoverTip(anchor) {
      if (!anchor) return false;
      if (anchor.getAttribute('data-no-tip') === '1' || (anchor.closest && anchor.closest('[data-no-tip="1"]'))) {
        hideEagleHoverTip();
        return false;
      }
      let title = (anchor.getAttribute('data-tip-title') || '').trim();
      let body = (anchor.getAttribute('data-tip-body') || '').trim();
      const nativeTitle = (
        anchor.getAttribute('data-tip-native')
        || anchor.getAttribute('title')
        || ''
      ).trim();
      // 还没迁到 data-tip 的旧 title：统一收进毛玻璃气泡，并临时摘掉 title 防系统黄条抢戏。
      if (!title && !body && nativeTitle) {
        if (shouldSkipRedundantNativeTip(anchor, nativeTitle)) {
          hideEagleHoverTip();
          return false;
        }
        title = nativeTitle;
      }
      if (!title && !body) return false;
      const alwaysShowTip = anchor.getAttribute('data-tip-always') === '1';
      // 仅用于「看全被挡住的字」时：没被截断就不弹，避免「全部题库」这种完整可见还冒泡。
      if (!alwaysShowTip && anchor.getAttribute('data-tip-when-truncated') === '1' && !isEagleTipHostTruncated(anchor)) {
        hideEagleHoverTip();
        return false;
      }
      if (anchor.hasAttribute('title')) {
        anchor.setAttribute('data-tip-native', anchor.getAttribute('title') || '');
        anchor.removeAttribute('title');
      }
      const tip = ensureEagleHoverTipEl();
      const titleEl = tip.querySelector('.eagle-hover-tip-title');
      const bodyEl = tip.querySelector('.eagle-hover-tip-body');
      // 题干速览带 LaTeX 源码：整段放进正文层按正文样式排公式，不用标题的粗体。
      const mathTip = anchor.getAttribute('data-tip-math') === '1';
      if (titleEl) {
        // 只有一行原生 title 时，放进正文更像说明气泡；有独立 title/body 时保持分层。
        if ((mathTip && !body && title) || (!body && !(anchor.getAttribute('data-tip-title') || '').trim())) {
          titleEl.textContent = '';
          titleEl.style.display = 'none';
          body = title;
          title = '';
        } else {
          titleEl.textContent = title;
          titleEl.style.display = title ? '' : 'none';
        }
      }
      if (bodyEl) {
        bodyEl.textContent = body;
        bodyEl.style.display = body ? '' : 'none';
        // 先 textContent 写入（不把题干当 HTML 注入），再让 KaTeX 只接管数学段。
        const mathBody = mathTip && Boolean(body);
        bodyEl.classList.toggle('eagle-hover-tip-math', mathBody);
        if (mathBody) renderEagleTipMath(bodyEl);
      }
      const rect = anchor.getBoundingClientRect();
      tip.style.left = '0px';
      tip.style.top = '0px';
      const inFolderTree = Boolean(
        anchor.closest && anchor.closest('#folderTreeContainer, #leftFolderSidebar')
      );
      const treePeek = inFolderTree && (anchor.getAttribute('data-tip-when-truncated') === '1' || alwaysShowTip);
      tip.classList.toggle('is-tree-peek', treePeek);
      tip.classList.toggle('is-tree-peek-rich', treePeek && Boolean(body));
      tip.classList.add('is-open');
      const tipRect = tip.getBoundingClientRect();
      const gap = 10;
      let place = 'below';
      let top = rect.bottom + gap;
      let left = rect.right - tipRect.width;

      if (treePeek) {
        // 更好的办法：全名贴在左栏外侧，和当前行对齐，不再盖住下方文件夹。
        const sidebar = document.getElementById('leftFolderSidebar');
        const sideRect = sidebar ? sidebar.getBoundingClientRect() : rect;
        place = 'right';
        left = sideRect.right + 8;
        top = rect.top + (rect.height - tipRect.height) / 2;
        if (left + tipRect.width > window.innerWidth - 8) {
          left = Math.max(8, sideRect.left - tipRect.width - 8);
          place = 'left';
        }
        top = Math.max(8, Math.min(top, window.innerHeight - tipRect.height - 8));
      } else {
        if (top + tipRect.height > window.innerHeight - 8 && rect.top - gap - tipRect.height > 8) {
          place = 'above';
          top = rect.top - gap - tipRect.height;
        }
        left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));
      }
      tip.dataset.place = place;
      const tipScale = getEagleViewportZoomScale(tip);
      tip.style.left = `${Math.round(left / tipScale)}px`;
      tip.style.top = `${Math.round(top / tipScale)}px`;
      return true;
    }

    function renderInspectorFavoriteState(isFav) {
      const btn = document.getElementById('metaFavoriteBtn');
      const icon = document.getElementById('metaFavoriteIcon');
      const text = document.getElementById('metaFavoriteText');
      if (!btn) return;
      if (isFav) {
        btn.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] transition-all cursor-pointer font-medium bg-rose-50/90 text-rose-600 border border-rose-200/80 hover:bg-rose-100/80';
        if (icon) icon.innerHTML = getHeartIconSvg(true, 'w-3.5 h-3.5');
        if (text) text.innerText = '已收藏';
        btn.title = '已加入收藏（点击取消，快捷键：Ctrl+S）';
      } else {
        btn.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] transition-all cursor-pointer font-medium bg-white text-slate-500 border border-slate-200 hover:text-rose-600 hover:border-rose-200';
        if (icon) icon.innerHTML = getHeartIconSvg(false, 'w-3.5 h-3.5');
        if (text) text.innerText = '未收藏';
        btn.title = '点击加入收藏（快捷键：Ctrl+S）';
      }
    }

    function formatOneNoteAttemptShortTime(iso) {
      if (!iso) return '';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso).slice(5, 10);
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${m}-${day}`;
    }

    function getEagleViewportZoomScale(el) {
      const rawZoom = Number((typeof readEagleUiScale === 'function' ? readEagleUiScale() : 1) || 1);
      const fallback = (Number.isFinite(rawZoom) && rawZoom > 0.2) ? rawZoom : 1;
      if (el && el.offsetWidth > 0 && typeof el.getBoundingClientRect === 'function') {
        const rectW = el.getBoundingClientRect().width;
        if (Number.isFinite(rectW) && rectW > 0) {
          const ratio = rectW / el.offsetWidth;
          if (Number.isFinite(ratio) && ratio > 0.2) return ratio;
        }
      }
      const docZoom = Number(
        typeof document !== 'undefined' && document.documentElement && document.documentElement.style
          ? document.documentElement.style.zoom
          : 0
      );
      if (Number.isFinite(docZoom) && docZoom > 0.2) return docZoom;
      return fallback;
    }

    function positionEagleContextMenu(menuEl, e, fallbackWidth = 240, fallbackHeight = 420) {
      // 临时移除 hidden 并设 visibility 为 hidden，用于测量菜单真实 DOM 尺寸与当前 CSS zoom 比例
      menuEl.classList.remove('eagle-ctx-pop-down', 'eagle-ctx-pop-up');
      menuEl.style.visibility = 'hidden';
      menuEl.style.left = '0px';
      menuEl.style.top = '0px';
      menuEl.classList.remove('hidden');

      const scale = getEagleViewportZoomScale(menuEl);
      const rect = typeof menuEl.getBoundingClientRect === 'function'
        ? menuEl.getBoundingClientRect()
        : { width: 0, height: 0 };
      const actualWidth = rect.width || (menuEl.offsetWidth > 0 ? menuEl.offsetWidth * scale : fallbackWidth * scale);
      const actualHeight = rect.height || (menuEl.offsetHeight > 0 ? menuEl.offsetHeight * scale : fallbackHeight * scale);

      const vpW = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 1280;
      const rawVpH = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 720;
      const vpH = typeof getVisibleViewportHeight === 'function' ? getVisibleViewportHeight(rawVpH) : rawVpH;
      const margin = 12;

      const triggerBtn = e && (
        (e.currentTarget && e.currentTarget.tagName === 'BUTTON' && e.currentTarget)
        || (e.target && typeof e.target.closest === 'function' && e.target.closest('button'))
      );
      const btnRect = triggerBtn && typeof triggerBtn.getBoundingClientRect === 'function'
        ? triggerBtn.getBoundingClientRect()
        : null;
      const hasBtnRect = Boolean(btnRect && (btnRect.width > 0 || btnRect.height > 0));
      const hasPointer = Boolean(
        e && typeof e.clientX === 'number' && typeof e.clientY === 'number' && (e.clientX !== 0 || e.clientY !== 0)
      );
      const anchorToButton = hasBtnRect && ((e && e.type === 'click') || !hasPointer);

      let posX;
      let posY;
      let alignRight = false;
      let openAbove = false;
      if (anchorToButton) {
        // 点击「···」等按钮时优先右对齐锚定在按钮正下方/正上方，避免挤进右侧栏或冲出屏幕
        const gap = 6;
        alignRight = (btnRect.right - actualWidth >= margin);
        posX = alignRight ? (btnRect.right - actualWidth) : btnRect.left;
        posX = Math.max(margin, Math.min(posX, Math.max(margin, vpW - actualWidth - margin)));
        if (btnRect.bottom + gap + actualHeight <= vpH - margin) {
          posY = btnRect.bottom + gap;
          openAbove = false;
        } else if (btnRect.top - gap - actualHeight >= margin) {
          posY = btnRect.top - gap - actualHeight;
          openAbove = true;
        } else {
          posY = Math.max(margin, vpH - actualHeight - margin);
          openAbove = posY + actualHeight <= btnRect.top;
        }
      } else {
        const clickX = hasPointer ? e.clientX : 200;
        const clickY = hasPointer ? e.clientY : 200;

        // 水平智能防溢出（在视觉视口坐标系内计算，最后换算回 CSS zoom 前坐标）
        posX = clickX;
        if (posX + actualWidth > vpW - margin) {
          posX = Math.max(margin, vpW - actualWidth - margin);
          alignRight = true;
        }
        posX = Math.max(margin, posX);

        // 垂直智能防遮挡：当往下排会超出屏幕时，智能翻转到鼠标上方显示
        posY = clickY;
        if (posY + actualHeight > vpH - margin) {
          if (clickY - actualHeight >= margin) {
            posY = clickY - actualHeight;
            openAbove = true;
          } else {
            posY = Math.max(margin, vpH - actualHeight - margin);
          }
        }
      }

      menuEl.style.left = `${Math.round(posX / scale)}px`;
      menuEl.style.top = `${Math.round(posY / scale)}px`;
      menuEl.style.transformOrigin = `${openAbove ? 'bottom' : 'top'} ${alignRight ? 'right' : 'left'}`;
      if (menuEl.dataset) menuEl.dataset.placement = openAbove ? 'above' : 'below';
      menuEl.style.visibility = 'visible';
      void menuEl.offsetWidth;
      menuEl.classList.add(openAbove ? 'eagle-ctx-pop-up' : 'eagle-ctx-pop-down');
      if (typeof setActiveContextMenuTrigger === 'function') {
        setActiveContextMenuTrigger(anchorToButton ? triggerBtn : null);
      }
    }

    function renderOneNoteTimeline(data) {
      const panel = document.getElementById('onenoteTimelinePanel');
      if (!panel) return;
      const days = (data && Array.isArray(data.days)) ? data.days : [];
      const filteredQuestion = String((data && data.question_id) || '');
      const totalAttempts = Number((data && data.total_attempts) || 0);
      const totalQuestions = Number((data && data.total_questions) || 0);
      const headerHtml = `
        <div class="bg-white rounded-2xl border border-slate-200/90 px-5 py-4 flex flex-wrap items-center justify-between gap-3 shadow-xs">
          <div>
            <div class="flex items-center gap-2 flex-wrap">
              <h2 class="text-sm font-bold text-slate-900">${filteredQuestion ? '这道题的 OneNote 记录' : 'OneNote 刷题时间轴'}</h2>
              ${filteredQuestion ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200">只看这一题</span>' : ''}
            </div>
            <p class="text-[11px] text-slate-500 mt-0.5">累计 ${totalAttempts} 次刷题记录 · 覆盖 ${totalQuestions} 道试题 · 连续练习的每一页也会出现在这里，点击可直接回跳题卡或对应页面</p>
          </div>
          <div class="flex items-center gap-2">
            ${filteredQuestion ? '<button type="button" onclick="clearOneNoteTimelineFilter()" class="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer">看全部</button>' : ''}
            <button type="button" onclick="loadOneNoteTimeline()" class="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer">刷新</button>
            <button type="button" onclick="applyFolderNode('all')" class="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-700 cursor-pointer">返回题库</button>
          </div>
        </div>
      `;
      if (!days.length) {
        panel.innerHTML = headerHtml + `
          <div class="bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center space-y-2">
            <div class="text-xs font-semibold text-slate-700">${filteredQuestion ? '这道题还没有 OneNote 记录' : '还没有 OneNote 刷题记录'}</div>
            <p class="text-[11px] text-slate-400">选中试题后，在右侧栏点「记笔记」或批量「在 OneNote 连续做题」；每次练习都会按日期记在这里。</p>
          </div>
        `;
        return;
      }
      const dayCards = days.map((day) => {
        const itemsHtml = (day.items || []).map((item) => {
          const timeText = item.created_at ? String(item.created_at).slice(11, 16) : '';
          const metaText = [item.source_filename, item.section, item.question_type, item.number ? `#${item.number}` : ''].filter(Boolean).join(' · ');
          const objArg = escapeInlineJsArg(item.object_id || '');
          const qidArg = escapeInlineJsArg(item.publication_id || '');
          // 只有连续练习的页面才按 page_id 打开；单题笔记的刷次仍按 object_id 定位。
          const pageArg = item.practice ? escapeInlineJsArg(item.page_id || '') : '';
          return `
            <div class="flex items-start justify-between gap-3 p-3 rounded-xl border border-slate-200/80 bg-slate-50/70 hover:bg-white hover:border-emerald-300 transition-colors">
              <div class="min-w-0 flex-1 space-y-1">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="inline-flex items-center px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200 text-[10px] font-bold">${escapeHtml(item.label || `第${item.attempt || 1}刷`)}</span>
                  ${timeText ? `<span class="font-mono text-[10px] text-slate-400">${escapeHtml(timeText)}</span>` : ''}
                  ${metaText ? `<span class="text-[11px] text-slate-500 truncate">${escapeHtml(metaText)}</span>` : ''}
                </div>
                <div class="text-xs text-slate-800 line-clamp-2 leading-relaxed">${escapeHtml(item.stem_preview || '（原图题或无文字题干）')}</div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" onclick="jumpFromTimelineToQuestion('${qidArg}', false)" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-[11px] font-medium text-slate-700 cursor-pointer">看题卡</button>
                <button type="button" onclick="jumpFromTimelineToQuestion('${qidArg}', true, '${objArg}', '${pageArg}')" class="px-2.5 py-1 rounded-lg bg-purple-600 hover:bg-purple-700 text-[11px] font-semibold text-white cursor-pointer">直跳笔迹</button>
              </div>
            </div>
          `;
        }).join('');
        return `
          <section class="bg-white rounded-2xl border border-slate-200/90 p-4 space-y-2.5 shadow-xs">
            <div class="flex items-center justify-between border-b border-slate-100 pb-2">
              <div class="flex items-center gap-2">
                <span class="w-2 h-2 rounded-full bg-emerald-500"></span>
                <h3 class="text-xs font-bold text-slate-800 font-mono">${escapeHtml(day.date)}</h3>
              </div>
              <span class="text-[11px] text-slate-500">${Number(day.count || (day.items || []).length)} 次刷题</span>
            </div>
            <div class="space-y-2">${itemsHtml}</div>
          </section>
        `;
      }).join('');
      panel.innerHTML = headerHtml + dayCards;
    }

    function formatUploadBytes(bytes) {
      const n = Number(bytes || 0);
      if (!n || n <= 0) return '0 B';
      if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
      return `${Math.max(1, Math.round(n / 1024))} KB`;
    }

    function formatUploadTime(iso) {
      if (!iso) return '';
      try {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return '';
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      } catch (_) {
        return '';
      }
    }

    function renderCommPublishTaskState(task) {
      const progCard = document.getElementById('commPubProgressCard');
      const stageEl = document.getElementById('commPubProgressStage');
      const pctEl = document.getElementById('commPubProgressPercent');
      const barEl = document.getElementById('commPubProgressBar');
      const metaEl = document.getElementById('commPubProgressMeta');
      if (!task) {
        if (progCard) progCard.classList.add('hidden');
        syncCommPublishButtons();
        return;
      }
      if (progCard) progCard.classList.remove('hidden');
      const pct = Math.max(0, Math.min(100, Number(task.percent || 0)));
      if (stageEl) stageEl.textContent = task.message || '正在上传…';
      if (pctEl) pctEl.textContent = `${pct}%`;
      if (barEl) barEl.style.width = `${pct}%`;
      if (metaEl) {
        if (task.bytes_total > 0) {
          metaEl.textContent = `${formatUploadBytes(task.bytes_sent)} / ${formatUploadBytes(task.bytes_total)} · 点击右上角 ✕ 可取消或转入后台`;
        } else if (task.status === 'running') {
          metaEl.textContent = '正在准备与压缩题包，点击右上角 ✕ 可取消或转入后台';
        } else if (task.status === 'succeeded') {
          metaEl.textContent = `${task.questions || 0} 题 · ${formatUploadBytes(task.size)}`;
        } else if (task.status === 'cancelled') {
          metaEl.textContent = '已取消上传';
        } else if (task.status === 'failed') {
          metaEl.textContent = task.error || '上传失败';
        }
      }
      if (task.status === 'succeeded') {
        const noteExtra = task.onenote_count > 0 ? `，已附带 ${task.onenote_count} 题 OneNote 步骤图` : '';
        const skipExtra = task.onenote_skipped > 0 ? `（已跳过 ${task.onenote_skipped} 题无效 OneNote 页）` : '';
        const msg = task.pack_status === 'published'
          ? `已发布到资源社区（${task.questions || 0} 题${noteExtra}）${skipExtra}！`
          : `已上传提交审核（${task.questions || 0} 题${noteExtra}）${skipExtra}，审核通过后自动上架。`;
        setCommPublishStatus(msg, 'success');
      } else if (task.status === 'failed') {
        setCommPublishStatus(task.error || '上传社区失败。', 'error');
        if (task.needs_auth) void refreshCommunityAuthStatus(false);
      } else if (task.status === 'cancelled') {
        setCommPublishStatus('已取消本次上传。', 'info');
      }
      syncCommPublishButtons();
    }

    function renderCommunityImportBody(data) {
      const bodyEl = document.getElementById('commImportBody');
      const confirmBtn = document.getElementById('commImportConfirmBtn');
      if (!bodyEl) return;
      const report = data.report || {};
      const titleText = data.title || '社区题包';
      const totalQ = Number(data.questions || 0);
      const totalP = Number(data.papers || 0);
      const added = Number(report.publications_added || report.added_questions || 0);
      const skipped = Number(report.publications_skipped || report.skipped_existing || 0);
      bodyEl.innerHTML = `
        <div class="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5">
          <div class="font-bold text-slate-900 text-sm">${escapeHtml(titleText)}</div>
          <div class="text-[11px] text-slate-600">包含 ${totalP} 份资料 · ${totalQ} 道题 · 合并模式只增不减，不删原有题库</div>
          ${(added || skipped) ? `<div class="text-[11px] text-emerald-700 font-medium">预计新增 ${added} 题${skipped ? `，自动跳过已存在 ${skipped} 题` : ''}</div>` : ''}
        </div>
        <p class="text-[11px] text-slate-500 leading-relaxed">确认后会自动并入当前题库，导入后可立即在工作台查看并按原文件夹整理。</p>
      `;
      if (confirmBtn) confirmBtn.disabled = false;
    }

    function renderQuestions() {
      applyFilters();
    }

    function formatTagExactDateTime(isoStr) {
      const ms = Date.parse(String(isoStr || ''));
      if (!Number.isFinite(ms)) return '';
      const d = new Date(ms);
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function formatTagRelativeAndExactTime(isoStr, nowMs = Date.now()) {
      const ms = Date.parse(String(isoStr || ''));
      if (!Number.isFinite(ms)) {
        return { relative: '打标时间未记录', exact: '', ms: 0 };
      }
      const d = new Date(ms);
      const now = new Date(nowMs);
      const pad = (n) => String(n).padStart(2, '0');
      const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
      const exact = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
      const diffMs = Math.max(0, nowMs - ms);
      const diffDays = Math.floor(diffMs / 86400000);
      const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
      const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      const isYesterday = d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate();

      let relative = '';
      if (sameDay) {
        if (diffMs < 60000) relative = '刚刚';
        else if (diffMs < 3600000) relative = `${Math.floor(diffMs / 60000)} 分钟前`;
        else relative = `今天 ${hhmm}`;
      } else if (isYesterday) {
        relative = `昨天 ${hhmm}`;
      } else if (diffDays < 30) {
        relative = `${Math.max(1, diffDays)} 天前`;
      } else if (diffDays < 365) {
        const months = Math.max(1, Math.floor(diffDays / 30));
        const remDays = diffDays - months * 30;
        relative = remDays >= 10 ? `${months} 个月 ${remDays} 天前` : `${months} 个月前`;
      } else {
        const years = Math.floor(diffDays / 365);
        const remMonths = Math.floor((diffDays - years * 365) / 30);
        relative = remMonths > 0 ? `${years} 年 ${remMonths} 个月前` : `${years} 年前`;
      }
      return { relative, exact, ms };
    }

    function formatTagSourceLabel(source) {
      const map = {
        human: '人工添加',
        ai_accepted: '人工采纳 AI 建议',
        legacy_human: '旧版人工编辑',
        legacy_unknown: '旧标签待核对'
      };
      return map[String(source || '')] || '人工添加';
    }

    function buildQuestionLocatorText(q) {
      if (!q) return '';
      if (q.locator && q.locator.copy_text) return String(q.locator.copy_text);
      const sid = getQuestionShortId(q);
      const title = String(q.source || '未命名资料').trim();
      const numPart = q.number ? `第${q.number}题` : questionIdentity(q);
      return `[题有据题目 ${sid}] 《${title}》${numPart} (id: ${q.id})`;
    }

    function formatUsageShortDate(iso) {
      const raw = String(iso || '');
      return raw.length >= 10 ? raw.slice(0, 10) : '';
    }

    function renderUsageBadgeHtml(q) {
      if (!q || !q.usageCount) return '';
      const dateText = formatUsageShortDate(q.lastUsedAt);
      const tip = `已用 ${q.usageCount} 次 · 最近：${q.lastUsedTitle || '组卷导出'}${dateText ? ` (${dateText})` : ''}`;
      return `<button type="button" onclick="event.stopPropagation(); openUsageHistoryModal()" class="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-600 border border-slate-200 text-[10px] font-semibold cursor-pointer transition-colors shrink-0" title="${escapeHtml(tip)}">🕒 用过${q.usageCount}次</button>`;
    }

    function formatAiElapsed(ms) {
      const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
      const hours = Math.floor(totalSec / 3600);
      const mins = Math.floor((totalSec % 3600) / 60);
      const secs = totalSec % 60;
      const pad = (n) => String(n).padStart(2, '0');
      return hours > 0 ? `${pad(hours)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
    }

    function renderAiResultHtml(q, errs) {
      const a = q.aiAnswer || {};
      const pendingCount = (q.aiSuggestedTags || []).length;
      const engine = a.engine || 'AI';
      return `
        <div class="space-y-2.5 bg-emerald-50/60 p-3.5 rounded-lg border border-emerald-200">
          <div class="flex items-center justify-between gap-2">
            <span class="font-bold text-emerald-950 text-xs flex items-center gap-1.5">
              <span>⚡ AI 解析（${escapeHtml(engine)}）</span>
              <span class="text-[10px] px-1.5 py-0.2 rounded bg-emerald-200/60 text-emerald-900 font-mono">未核对</span>
            </span>
            <button
              onclick="saveAiSolutionToBank('${q.id}')"
              class="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-[11px] font-medium shadow-2xs transition-colors cursor-pointer shrink-0"
            >
              💾 采纳并保存为正式解析
            </button>
          </div>
          ${a.answer ? `<div class="font-semibold text-emerald-900 text-xs">【参考答案】${escapeHtml(a.answer)}</div>` : ''}
          <div class="eagle-analysis-body text-slate-800 leading-relaxed font-serif text-xs">${escapeHtml(String(a.analysis || '').trim())}</div>
          ${pendingCount ? `<div class="text-[11px] text-emerald-800">已同时生成 ${pendingCount} 条标签建议，去右侧「AI 建议」点一下即可采纳。</div>` : ''}
          ${(errs && errs.length) ? `<div class="text-[11px] text-rose-700">${errs.map(e => escapeHtml(e)).join('；')}</div>` : ''}
        </div>
      `;
    }

    function renderAiTagFailure(message) {
      const detail = String(message || '').trim();
      // Saved suggestions carry the message from the worker, including those
      // generated before the inspector could show a setup action.
      if (detail.includes('标签与答案 API 尚未配置并通过显式测试')) {
        return `
          <div class="eagle-ai-notice">
            <strong>标签与答案服务未就绪</strong>
            <span>在 <a href="/settings#ai" class="eagle-ai-notice-link" aria-label="打开标签与答案设置">设置</a> 中完成配置和连接测试。</span>
          </div>
        `;
      }
      return `
        <div class="eagle-ai-notice">
          <strong>上次生成失败</strong>
          ${detail ? `<details><summary>查看原因</summary><div class="eagle-ai-notice-detail">${escapeHtml(detail)}</div></details>` : ''}
        </div>
      `;
    }

    function renderAiSetupActionCard(cfg, qid, mode) {
      const providerName = eagleProviderLabel(cfg && cfg.provider);
      const readyFallback = pickReadyAnswerProvider(cfg);
      const readyLabel = eagleProviderLabel(readyFallback);
      const canSelfVerify = Boolean(cfg && cfg.configured && !cfg.verified);
      const canSwitchAndVerify = Boolean(!cfg?.configured && readyFallback);
      const isTags = mode === 'tags';
      const unverifiedReason = String((cfg && cfg.unverified_reason) || '').trim();

      const headline = canSelfVerify
        ? (unverifiedReason
          ? `「${providerName}${cfg.model ? ' · ' + cfg.model : ''}」上次连接校验失效（${unverifiedReason}），请重新点一次连接测试。`
          : `已保存「${providerName}${cfg.model ? ' · ' + cfg.model : ''}」密钥，首次使用需先点一次连接测试。`)
        : canSwitchAndVerify
          ? `当前答题服务「${providerName}」未填密钥；检测到你已配好「${readyLabel}」密钥，点下方一键切换即可使用。`
          : `还没有填好「${providerName}」密钥或模型参数，暂时无法直接调用 AI 生成${isTags ? '标签' : '答案'}。`;

      const actionHandler = `quickActivateEagleAi('${qid}', '${mode}', '${canSwitchAndVerify ? readyFallback : ''}')`;
      const actionLabel = canSelfVerify
        ? `⚡ 确认测试连接并立即生成${isTags ? '标签' : '解析'}`
        : `⚡ 一键改用 ${readyLabel} 并生成${isTags ? '标签' : '解析'}`;

      if (isTags) {
        return `
          <div class="eagle-ai-setup">
            <div class="eagle-ai-setup-title">需要先完成 API 就绪检查</div>
            <div>${escapeHtml(headline)}</div>
            <div class="flex flex-wrap items-center gap-3 pt-0.5">
              ${(canSelfVerify || canSwitchAndVerify) ? `
                <button type="button" onclick="${actionHandler}" class="eagle-ai-action is-primary">
                  ${escapeHtml(actionLabel.replace(/^⚡\s*/, ''))}
                </button>
              ` : ''}
              <a href="/settings#ai" class="eagle-ai-action">前往设置</a>
            </div>
          </div>
        `;
      }
      return `
        <div class="p-3.5 bg-amber-50/70 rounded-lg border border-amber-200 text-xs text-amber-950 space-y-2">
          <div class="font-semibold">AI 服务尚未就绪</div>
          <div class="leading-relaxed">${escapeHtml(headline)}</div>
          <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
            ${(canSelfVerify || canSwitchAndVerify) ? `
              <button type="button" onclick="${actionHandler}" class="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-medium cursor-pointer transition-colors">
                ${escapeHtml(actionLabel)}
              </button>
            ` : ''}
            <a href="/settings#ai" class="px-2 py-1 rounded bg-white border border-amber-300 hover:bg-amber-50 text-amber-900 font-medium inline-block">
              前往设置 →
            </a>
          </div>
        </div>
      `;
    }

    function copyTextToClipboard(text, successMsg = '题目与公式已复制到剪贴板！') {
      const fallbackCopy = () => {
        try {
          const textArea = document.createElement('textarea');
          textArea.value = text;
          textArea.style.position = 'fixed';
          textArea.style.left = '-9999px';
          textArea.style.top = '-9999px';
          textArea.setAttribute('readonly', '');
          document.body.appendChild(textArea);
          textArea.select();
          const ok = document.execCommand('copy');
          document.body.removeChild(textArea);
          if (ok) {
            showToast(successMsg, 'success');
          } else {
            showToast('复制失败，请手动选取复制', 'error');
          }
        } catch (err) {
          showToast('复制失败，请手动选取复制', 'error');
        }
      };

      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(text).then(() => {
          showToast(successMsg, 'success');
        }).catch(() => {
          fallbackCopy();
        });
      } else {
        fallbackCopy();
      }
    }

    function renderOpCropSelection(normRect) {
      const box = document.getElementById('opCropSelection');
      if (!box || !normRect) return;
      const [x0, y0, x1, y1] = normRect;
      box.style.left = `${(x0 / 10).toFixed(2)}%`;
      box.style.top = `${(y0 / 10).toFixed(2)}%`;
      box.style.width = `${Math.max(0.2, (x1 - x0) / 10).toFixed(2)}%`;
      box.style.height = `${Math.max(0.2, (y1 - y0) / 10).toFixed(2)}%`;
      box.classList.remove('hidden');
    }

    function renderQuickLookTypeset(el, rawText) {
      if (!el) return;
      const text = String(rawText || '').trim();
      if (!text) {
        el.innerHTML = '<span class="text-slate-400 italic">（空）</span>';
        return;
      }
      const qb = window.QBRender || window.QB;
      if (qb && typeof qb.renderTypeset === 'function') {
        qb.renderTypeset(el, text);
      } else {
        el.innerHTML = sanitizeMathHtml(escapeHtml(text).replace(/\n/g, '<br>'));
      }
    }

    function renderQuickLookStem(container, q) {
      if (!container) return;
      const qb = window.QBRender || window.QB;
      const questionImages = Array.isArray(q.questionImages) ? q.questionImages : [];
      const hasStructuredStem = Boolean(q.rawStem && String(q.rawStem).trim());
      const isSourceImage = Boolean(q.isSourceImage || (questionImages.length > 0 && !hasStructuredStem));
      const resolveRelativeUrl = (raw) => {
        const url = String(raw || '');
        if (url.startsWith('/') && typeof API_BASE !== 'undefined' && API_BASE) return API_BASE + url;
        return url;
      };
      if (qb && typeof qb.renderQuestion === 'function' && (isSourceImage || hasStructuredStem)) {
        qb.renderQuestion(container, {
          body_mode: isSourceImage ? 'source_image' : 'text',
          question_type: q.questionTypeCode || 'free_response',
          number: q.questionNumber || '',
          stem: q.rawStem || '',
          options: q.rawOptions || null,
          options_layout: q.optionsLayout || 'auto',
          figures: Array.isArray(q.rawFigures) ? q.rawFigures : [],
          question_images: questionImages
        }, {
          showNumber: false,
          showAnswer: 'none',
          trackSource: false,
          resolveUrl: (fig) => resolveRelativeUrl(fig && (fig.url || fig.file)),
          resolveQuestionImageUrl: (piece) => resolveRelativeUrl(piece && piece.url)
        });
      } else {
        container.classList.remove('qb-question', 'qb-source-image');
        container.innerHTML = sanitizeMathHtml(q.content || '<span class="text-slate-400">暂无题干内容</span>');
      }

      // 为题干内未绑定点击事件的图片统一绑定灯箱放大，并在图片载入完成后同步占位高度
      container.querySelectorAll('img').forEach((img, idx) => {
        if (!img.onclick) {
          img.title = img.title || '点击放大查看高清原图';
          img.onclick = (e) => {
            e.stopPropagation();
            previewImageModal(img.src, `${questionIdentity(q)} 配图 ${idx + 1}`);
          };
        }
        if (!img.complete) {
          const resync = () => {
            if (typeof syncQuickLookStemFrame === 'function') syncQuickLookStemFrame();
          };
          img.addEventListener('load', resync, { once: true });
          img.addEventListener('error', resync, { once: true });
        }
      });
    }

    function buildQuickLookFiguresHtml(figures, titlePrefix) {
      const list = Array.isArray(figures) ? figures.filter(f => f && f.url) : [];
      if (!list.length) return '';
      return `
        <div class="flex flex-wrap gap-3 pt-2">
          ${list.map((fig, idx) => {
            const safeUrl = escapeHtml(fig.url);
            const safeTitle = escapeHtml(`${titlePrefix} 配图 ${idx + 1}`);
            const safeCap = fig.caption ? escapeHtml(fig.caption) : '';
            return `
              <figure class="ql-fig-card inline-flex flex-col items-center gap-1">
                <img src="${safeUrl}" alt="${safeTitle}" onclick="event.stopPropagation(); previewImageModal('${safeUrl}', '${safeTitle}')" />
                ${safeCap ? `<figcaption class="text-[11px] text-slate-500 text-center max-w-[200px] truncate">${safeCap}</figcaption>` : ''}
              </figure>
            `;
          }).join('')}
        </div>
      `;
    }

    function renderQuickLookMeta(q) {
      const sourceEl = document.getElementById('qlSourceText');
      const paperBtn = document.getElementById('qlPaperBtn');
      const tagsContainer = document.getElementById('qlTagsContainer');

      const pageNum = q.paperPage || q.sourcePage || ((q.sourcePageIdx ?? 0) + 1);
      if (sourceEl) {
        const parts = [`出处：${q.source || '真题资料'}`];
        if (q.documentId) parts.push(`第 ${pageNum} 页`);
        if (q.section) parts.push(q.section);
        sourceEl.innerText = parts.join(' · ');
      }

      if (paperBtn) {
        const hasDoc = Boolean(q.documentId);
        paperBtn.disabled = !hasDoc;
        paperBtn.className = hasDoc
          ? 'px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1'
          : 'px-2.5 py-1 bg-slate-100 text-slate-400 border border-slate-200/70 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-not-allowed opacity-70 flex items-center gap-1';
        paperBtn.title = hasDoc ? `查看本题在原卷第 ${pageNum} 页的裁切区域` : '该题暂无关联原卷页面';
      }

      if (!tagsContainer) return;
      // 仅展示用户已确认的正式标签（过滤掉 needsReview 与未采纳的 aiSuggestedTags）
      const confirmedTags = Array.isArray(q.tags)
        ? q.tags.filter(t => t && !t.needsReview && (t.name || typeof t === 'string'))
        : [];

      if (!confirmedTags.length) {
        tagsContainer.innerHTML = '';
        tagsContainer.classList.add('hidden');
        tagsContainer.classList.remove('flex');
        return;
      }

      const kindStyle = {
        knowledge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        method: 'bg-sky-50 text-sky-700 border-sky-200',
        source: 'bg-amber-50 text-amber-700 border-amber-200'
      };
      tagsContainer.innerHTML = confirmedTags.map(t => {
        const name = typeof t === 'string' ? t : t.name;
        const cls = kindStyle[t.kind] || 'bg-slate-100 text-slate-700 border-slate-200';
        return `<span class="inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-medium ${cls}">${escapeHtml(name)}</span>`;
      }).join('');
      tagsContainer.classList.remove('hidden');
      tagsContainer.classList.add('flex');
    }

    function formatStage4ScoreText(val) {
      if (window.ExamExport && typeof window.ExamExport.formatScore === 'function') {
        return window.ExamExport.formatScore(val);
      }
      const n = Number(val);
      if (!Number.isFinite(n)) return '0';
      return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(1)));
    }

    function openSavedEaglePreview(q, fields) {
      const modal = document.createElement('dialog');
      modal.className = 'eagle-saved-preview';
      const heading = document.createElement('h2');
      heading.id = 'eagleSavedPreviewTitle';
      heading.textContent = `${questionIdentity(q)} · ${q.questionType}`;
      modal.setAttribute('aria-labelledby', heading.id);
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'px-3 py-1.5 rounded border border-slate-300 text-sm';
      close.textContent = '关闭';
      close.addEventListener('click', () => modal.close());
      const toolbar = document.createElement('header');
      toolbar.append(heading, close);
      const content = document.createElement('div');
      content.className = 'eagle-q-stem';
      content.innerHTML = sanitizeMathHtml(q.content);
      modal.append(toolbar, content);
      if (['answer', 'analysis', 'solution_figures'].some(key => Object.hasOwn(fields, key))) {
        const solution = document.createElement('div');
        solution.dataset.eagleSavedSolution = '';
        solution.className = 'mt-4 pt-3 border-t border-slate-200';
        solution.innerHTML = renderAnalysisContentHtml(q);
        modal.append(solution);
      }
      modal.addEventListener('close', () => modal.remove(), { once: true });
      document.body.append(modal);
      modal.showModal();
      triggerKaTeX(modal);
      paintEagleSavedFields(modal, fields);
    }

    function renderDedupItemSummaryCard(item) {
      const tagsHtml = (item.tags || []).slice(0, 4).map(t => (
        `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px]">${escapeHtml(t)}</span>`
      )).join('');
      const metaExtra = [
        item.page ? `P${item.page}` : '',
        item.section || item.origin || ''
      ].filter(Boolean).join(' · ');
      const canViewSource = Boolean(item.document_id || item.publication_id);
      const sourceBtnHtml = canViewSource
        ? `<button type="button" onclick="event.stopPropagation(); openDedupOriginalPaper('${escapeInlineJsArg(item.publication_id || '')}', '${escapeInlineJsArg(item.document_id || '')}', ${Number.isInteger(item.page_idx) ? item.page_idx : 0}, '${escapeInlineJsArg(item.source_filename || '')}')" class="px-2 py-0.5 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-[10px] font-medium shrink-0 cursor-pointer">📄 查看原卷</button>`
        : '';
      return `
        <div class="p-3 rounded-lg border border-slate-200 bg-white space-y-1.5 min-w-0">
          <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span class="font-bold text-slate-900 font-mono truncate">${escapeHtml(item.short_id || '')} · 《${escapeHtml(item.source_filename || '资料')}》${item.number ? ' 第 ' + item.number + ' 题' : ''}${metaExtra ? ' · ' + escapeHtml(metaExtra) : ''}</span>
            <div class="inline-flex items-center gap-1.5 shrink-0">
              <span class="px-1.5 py-0.5 rounded shrink-0 ${item.has_answer ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}">${item.has_answer ? '有解析' : '无解析'}</span>
              ${sourceBtnHtml}
            </div>
          </div>
          <div class="font-serif text-slate-800 leading-relaxed text-xs line-clamp-4">${escapeHtml(item.stem || '')}</div>
          ${tagsHtml ? `<div class="flex flex-wrap gap-1 pt-0.5">${tagsHtml}</div>` : ''}
        </div>
      `;
    }

    function renderInspectorDifficultyStars(q) {
      const starEl = document.getElementById('metaDifficultyStars');
      if (!starEl || !q) return;
      const raw = parseInt(q.difficultyStars, 10);
      const currentStars = (raw >= 1 && raw <= 5) ? raw : 0;

      const starsHtml = [1, 2, 3, 4, 5].map(starNum => {
        const isActive = starNum <= currentStars;
        return `
          <button
            type="button"
            class="star-clickable cursor-pointer text-base leading-none transition-all duration-150 transform hover:scale-130 active:scale-95 p-0.5 focus:outline-none ${
              isActive ? 'text-amber-500 font-bold' : 'text-slate-300 hover:text-amber-400'
            }"
            data-star="${starNum}"
            onclick="event.stopPropagation(); setQuestionDifficultyFromInspector('${q.id}', ${starNum})"
            onmouseenter="hoverInspectorDifficultyStars(${starNum})"
            onmouseleave="repaintInspectorDifficultyStars()"
            aria-label="评为 ${starNum} 星"
          >★</button>
        `;
      }).join('');

      starEl.innerHTML = starsHtml;
      // 记住"落库的那一档"，鼠标移出时只按它上色，不再重建 DOM。
      starEl.dataset.stars = String(currentStars);
    }

    /**
     * 只按已保存的星级重刷上色，不重建按钮。
     *
     * 以前鼠标移出星星走的是 resetInspectorDifficultyStars()，它会重写 innerHTML：
     * 指针从一颗星挪到另一颗时按钮整排被换掉，浏览器算不出同一次 click，
     * 于是"点星没反应，得点两下"。悬停只是预览，没必要动 DOM 结构。
     */
    function repaintInspectorDifficultyStars() {
      const starEl = document.getElementById('metaDifficultyStars');
      if (!starEl) return;
      const saved = parseInt(starEl.dataset.stars, 10);
      const active = (saved >= 1 && saved <= 5) ? saved : 0;
      starEl.querySelectorAll('.star-clickable').forEach(btn => {
        const on = parseInt(btn.dataset.star, 10) <= active;
        btn.classList.toggle('text-amber-500', on);
        btn.classList.toggle('font-bold', on);
        btn.classList.toggle('text-slate-300', !on);
      });
    }

    function resolveQuestionTextbookLeafInfo(q, bookDoc) {
      const bookLabel = parseTextbookTitle(bookDoc.name || bookDoc.filename).label;
      if (typeof isCustomTreeDoc === 'function' && isCustomTreeDoc(bookDoc.id)) {
        return {
          leafLabel: bookLabel,
          fullPath: '教材版本 / ' + bookLabel,
          chapterKey: '',
          sectionName: '',
          hasSectionNode: false
        };
      }
      if (typeof assignTextbookChapters === 'function') assignTextbookChapters();
      const overrides = typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {};
      const ov = overrides[String(bookDoc.id)];
      const secOv = (q && ov && ov.sections) ? ov.sections[String(q.id)] : null;
      if (secOv) {
        const ovCk = secOv.chapterKey !== undefined && secOv.chapterKey !== null ? String(secOv.chapterKey) : 'none';
        const ovSec = String(secOv.sectionName || '').trim();
        const ovGroup = String(secOv.chapterGroupName || '').trim();
        const chapLabel = ovGroup
          || (secOv.chapterNo !== null && secOv.chapterNo !== undefined
            ? ((typeof textbookChapterTitleOf === 'function' && textbookChapterTitleOf(bookDoc, secOv.chapterNo)) || ('第' + secOv.chapterNo + '章'))
            : (ovCk !== 'none' && Number.isFinite(Number(ovCk))
              ? ((typeof textbookChapterTitleOf === 'function' && textbookChapterTitleOf(bookDoc, Number(ovCk))) || ('第' + ovCk + '章'))
              : (secOv.label || '其他小节')));
        if (ovSec) {
          return {
            leafLabel: ovGroup ? `${ovGroup} · ${ovSec}` : ovSec,
            fullPath: `教材版本 / ${bookLabel} / ${chapLabel} / ${ovSec}`,
            chapterKey: ovCk,
            sectionName: ovSec,
            hasSectionNode: true
          };
        }
        return {
          leafLabel: chapLabel,
          fullPath: `教材版本 / ${bookLabel} / ${chapLabel}`,
          chapterKey: ovCk,
          sectionName: '',
          hasSectionNode: false
        };
      }
      const belongsDirectly = q && String(q.documentId || '') === String(bookDoc.id);
      if (!belongsDirectly) {
        return {
          leafLabel: bookLabel,
          fullPath: '教材版本 / ' + bookLabel,
          chapterKey: '',
          sectionName: '',
          hasSectionNode: false
        };
      }
      const ch = typeof chapterOfQuestion === 'function' ? chapterOfQuestion(q) : null;
      const tocSec = typeof sectionOfQuestion === 'function' ? sectionOfQuestion(q) : null;
      const sec = String(tocSec || (q && q.section) || '').trim();
      if (ch === null || ch === undefined) {
        const parts = typeof parseBookSectionParts === 'function' ? parseBookSectionParts(sec) : { isCompound: false };
        if (parts.isCompound && parts.groupName) {
          const sub = parts.subName || '';
          const ck = typeof textbookGroupKey === 'function' ? textbookGroupKey(parts.groupName) : 'none';
          return {
            leafLabel: sub ? `${parts.groupName} · ${sub}` : parts.groupName,
            fullPath: sub
              ? `教材版本 / ${bookLabel} / ${parts.groupName} / ${sub}`
              : `教材版本 / ${bookLabel} / ${parts.groupName}`,
            chapterKey: ck,
            sectionName: sub,
            hasSectionNode: Boolean(sub)
          };
        }
      }
      const ck = (ch === null || ch === undefined) ? 'none' : String(ch);
      const chapLabel = (ch === null || ch === undefined)
        ? '其他小节'
        : ((typeof textbookChapterTitleOf === 'function' && textbookChapterTitleOf(bookDoc, ch)) || ('第' + ch + '章'));
      if (sec) {
        return {
          leafLabel: sec,
          fullPath: `教材版本 / ${bookLabel} / ${chapLabel} / ${sec}`,
          chapterKey: ck,
          sectionName: sec,
          hasSectionNode: true
        };
      }
      if (ch !== null && ch !== undefined) {
        return {
          leafLabel: chapLabel,
          fullPath: `教材版本 / ${bookLabel} / ${chapLabel}`,
          chapterKey: ck,
          sectionName: '',
          hasSectionNode: false
        };
      }
      return {
        leafLabel: bookLabel,
        fullPath: `教材版本 / ${bookLabel}`,
        chapterKey: '',
        sectionName: '',
        hasSectionNode: false
      };
    }

    function buildPendingTagSuggestions(suggestion, existingTags) {
      if (!suggestion || !Array.isArray(suggestion.suggestions)) return [];
      if (suggestion.status && suggestion.status !== 'pending') return [];
      const formalTags = (Array.isArray(existingTags) ? existingTags : []).filter(t => t && !t.needsReview);
      const existingIds = new Set(formalTags.map(t => t.id ? String(t.id) : '').filter(Boolean));
      const existingNames = new Set(formalTags.map(t => t.name ? String(t.name) : '').filter(Boolean));
      const out = [];
      suggestion.suggestions.forEach((sg, idx) => {
        if (!sg) return;
        if (sg.decision) return;              // 已采纳 / 已拒绝的不再提示
        if (!sg.tag_id && !sg.name) return;   // 既没有现成标签也没有名字的没法落库
        if (sg.tag_id && existingIds.has(String(sg.tag_id))) return;
        if (sg.name && existingNames.has(String(sg.name))) return;
        out.push(Object.assign({}, sg, { _index: idx }));
      });
      return out;
    }

    function renderKnowledgePanel() {
      return;
    }

    function formatFolderCreatedLabel(ms) {
      if (!ms) return '创建时间未知';
      const cacheKey = (typeof ms === 'number' || typeof ms === 'string') ? String(ms) : '';
      const memo = formatFolderCreatedLabel._memo || (formatFolderCreatedLabel._memo = new Map());
      if (cacheKey && memo.has(cacheKey)) return memo.get(cacheKey);
      try {
        const date = new Date(ms);
        // try/catch 接不住 "Invalid Date"：new Date(坏值) 不会抛异常，只是把文本化成
        // "Invalid Date" 摆给老师看。无效就当不知道，不猜。
        if (Number.isNaN(date.getTime())) return '创建时间未知';
        let fmt = formatFolderCreatedLabel._fmt;
        if (!fmt && typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
          fmt = new Intl.DateTimeFormat('zh-CN', {
            hour12: false,
            year: 'numeric',
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
          });
          formatFolderCreatedLabel._fmt = fmt;
        }
        const out = fmt ? fmt.format(date) : date.toLocaleString('zh-CN', { hour12: false });
        if (cacheKey) {
          if (memo.size > 2000) memo.clear();
          memo.set(cacheKey, out);
        }
        return out;
      } catch (e) {
        return '创建时间未知';
      }
    }

    function buildUserFolderChildMap(list) {
      // 挂在试卷/教材下面的自建夹，父资料一时不在列表里（归档进回收站、列表还没刷新）时，
      // 绝不能把整棵子树当根级夹抛到「文件夹」根上——删掉一本书，它下面几十个章节夹会一起
      // 平铺出来，看起来就是整棵树乱套。这类夹子先收到这一个虚拟父下单独显示。
      const detachedParent = '__detached__';
      const byId = new Map(list.map(x => [x.id, x]));
      const childMap = new Map();
      list.forEach(item => {
        let pid = '__root__';
        if (item.parentId) {
          const parentId = typeof canonicalDocNodeParentId === 'function'
            ? canonicalDocNodeParentId(item.parentId)
            : item.parentId;
          if (byId.has(parentId)) pid = parentId;
          else if (typeof isSystemFolderParentId === 'function' && isSystemFolderParentId(parentId)) {
            pid = isActiveSystemFolderParentId(parentId) ? parentId : detachedParent;
          }
        }
        if (!childMap.has(pid)) childMap.set(pid, []);
        childMap.get(pid).push(item);
      });
      return { byId, childMap };
    }

    function buildUserFolderTreeNodesForParent(parentKey, inheritedMode = null, preloaded = null) {
      const list = (preloaded && preloaded.foldersList)
        || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      if (!list.length) return [];
      const { childMap } = (preloaded && preloaded.userChildMap) || buildUserFolderChildMap(list);
      const effectiveParentKey = (!parentKey || parentKey === '__root__') ? 'section:folders' : String(parentKey);
      const parentMode = inheritedMode || getExplicitFolderSortMode(effectiveParentKey) || resolveFolderSortMode('section:folders');
      const placements = (preloaded && preloaded.placements)
        || (typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {});
      const overrides = (preloaded && preloaded.overrides)
        || (typeof readDocFolderOverridesCached === 'function'
          ? readDocFolderOverridesCached()
          : (typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {}));
      const preloadedCtx = (preloaded && preloaded.foldersList === list && preloaded.userChildMap)
        ? preloaded
        : Object.assign({}, preloaded || {}, {
            overrides,
            foldersList: list,
            placements,
            chaptersAssigned: true,
          });
      const build = (item, curParentMode = parentMode) => {
        const nodeId = 'userfolder:' + item.id;
        const folderMode = getExplicitFolderSortMode(nodeId) || curParentMode;
        const ufKids = (childMap.get(item.id) || []).map(child => build(child, folderMode));
        const docKids = typeof buildPlacedDocTreeNodesForParent === 'function'
          ? buildPlacedDocTreeNodesForParent(item.id, folderMode, preloadedCtx)
          : [];
        const kids = sortFolderTreeNodes(ufKids.concat(docKids), folderMode);
        const memberSet = collectUserFolderQuestionIds(item.id, list, null, preloadedCtx);
        const createdAtMs = folderCreatedAtMs(item);
        const sortRaw = Number(item.sortOrder);
        return {
          id: nodeId,
          type: 'userfolder',
          folderId: item.id,
          parentId: item.parentId || null,
          label: item.name,
          icon: folderIconFor(nodeId, kids.length > 0),
          count: memberSet.size,
          createdAtMs,
          createdLabel: formatFolderCreatedLabel(createdAtMs),
          sortOrder: Number.isFinite(sortRaw) ? sortRaw : undefined,
          children: kids
        };
      };
      return sortFolderTreeNodes((childMap.get(parentKey || '__root__') || []).map(child => build(child, parentMode)), parentMode);
    }

    function buildUserFolderTreeNodes(inheritedMode = null, preloaded = null) {
      return buildUserFolderTreeNodesForParent('__root__', inheritedMode, preloaded);
    }

    function buildCustomSmartFolderTreeNodes(inheritedMode = null) {
      const list = readCustomSmartFolders();
      if (!list.length) return [];
      const byId = new Map(list.map(x => [x.id, x]));
      const childMap = new Map();
      list.forEach(item => {
        const pid = (item.parentId && byId.has(item.parentId)) ? item.parentId : '__root__';
        if (!childMap.has(pid)) childMap.set(pid, []);
        childMap.get(pid).push(item);
      });
      const sectionMode = inheritedMode || resolveFolderSortMode('section:custom');
      const build = (item, parentMode = sectionMode) => {
        const nodeId = 'custom:' + item.id;
        const customMode = getExplicitFolderSortMode(nodeId) || parentMode;
        const kids = sortFolderTreeNodes((childMap.get(item.id) || []).map(child => build(child, customMode)), customMode);
        const createdAtMs = folderCreatedAtMs(item);
        const sortRaw = Number(item.sortOrder);
        return {
          id: nodeId,
          type: 'custom',
          customId: item.id,
          parentId: item.parentId || null,
          label: item.name,
          icon: '🔖',
          count: countQuestionsForFilterSpec(item.filter),
          ruleSummary: typeof summarizeSmartFolderFilter === 'function' ? summarizeSmartFolderFilter(item.filter) : '',
          createdAtMs,
          createdLabel: formatFolderCreatedLabel(createdAtMs),
          sortOrder: Number.isFinite(sortRaw) ? sortRaw : undefined,
          children: kids
        };
      };
      return sortFolderTreeNodes((childMap.get('__root__') || []).map(child => build(child, sectionMode)), sectionMode);
    }

    function escapeInlineJsArg(val) {
      return String(val || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    }

    function buildFlattenedFolderOptions(list, excludedIds) {
      const byParent = new Map();
      (list || []).forEach(item => {
        const pid = item.parentId && list.some(p => p.id === item.parentId) ? item.parentId : '__root__';
        if (!byParent.has(pid)) byParent.set(pid, []);
        byParent.get(pid).push(item);
      });
      const out = [];
      const walk = (pid, depth) => {
        (byParent.get(pid) || []).forEach(item => {
          out.push({ item, depth, disabled: !!(excludedIds && excludedIds.has(item.id)) });
          walk(item.id, depth + 1);
        });
      };
      walk('__root__', 0);
      return out;
    }

    function renderFilterGroupHead(label, kind, bgClass) {
      return `<span class="inline-flex items-center gap-1 pl-1.5 pr-1 py-0.5 rounded border text-xs font-bold ${bgClass}"><span>${label}</span><button onclick="removeFilterChip('group', '${kind}')" class="font-bold cursor-pointer opacity-60 hover:opacity-100" aria-label="清空该维度">×</button></span>`;
    }
