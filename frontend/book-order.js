/*
 * 按原书（PDF）的先后顺序排题。
 *
 * 教材小节里题型会被拆成「例题」「练习」两个子文件夹，但学生按书做题时
 * 需要看到例题、练习穿插的原始版面顺序。版面锚点（source_anchor_seq）是
 * 同一份 PDF 内的版面块序号，优先用它；老数据没有锚点时，退回页码 + bbox
 * 阅读位置兜底；既没锚点也没位置的题放最后，不打扰其余题。
 *
 * 不同 PDF 的锚点/页码不能直接比较，所以先按来源文档分组，组内按原书顺序排。
 */
(function (root, factory) {
  const value = factory();
  if (typeof module === "object" && module.exports) module.exports = value;
  else root.QBBookOrder = value;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const NO_POSITION = Number.MAX_SAFE_INTEGER;

  function finiteNumber(value) {
    if (value === null || value === undefined || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function compareText(a, b) {
    const left = String(a == null ? "" : a);
    const right = String(b == null ? "" : b);
    if (left === right) return 0;
    try {
      return left.localeCompare(right, "zh-Hans-CN", { numeric: true, sensitivity: "base" });
    } catch (_error) {
      return left < right ? -1 : 1;
    }
  }

  function compareNumber(a, b) {
    const left = finiteNumber(a);
    const right = finiteNumber(b);
    if (left !== null && right !== null && left !== right) return left - right;
    if (left !== null && right === null) return -1;
    if (left === null && right !== null) return 1;
    return compareText(a, b);
  }

  function regionPosition(region) {
    if (!region || typeof region !== "object") {
      return { hasPage: false, pageIdx: NO_POSITION, y: NO_POSITION, x: NO_POSITION };
    }
    const page = finiteNumber(region.page_idx);
    const bbox = Array.isArray(region.bbox) ? region.bbox : [];
    const x = finiteNumber(bbox[0]);
    const y = finiteNumber(bbox[1]);
    return {
      hasPage: page !== null && page >= 0,
      pageIdx: page !== null && page >= 0 ? page : NO_POSITION,
      y: y === null ? NO_POSITION : y,
      x: x === null ? NO_POSITION : x,
    };
  }

  function positionOf(question) {
    const q = question || {};
    const regions = Array.isArray(q.regions) ? q.regions : [];
    let best = { hasPage: false, pageIdx: NO_POSITION, y: NO_POSITION, x: NO_POSITION };
    for (const region of regions) {
      const candidate = regionPosition(region);
      if (!candidate.hasPage) continue;
      if (
        !best.hasPage ||
        candidate.pageIdx < best.pageIdx ||
        (candidate.pageIdx === best.pageIdx &&
          (candidate.y < best.y || (candidate.y === best.y && candidate.x < best.x)))
      ) {
        best = candidate;
      }
    }
    if (!best.hasPage) {
      const directIdx = finiteNumber(q.sourcePageIdx);
      if (directIdx !== null && directIdx >= 0) {
        best = { hasPage: true, pageIdx: directIdx, y: NO_POSITION, x: NO_POSITION };
      } else {
        const printedPage = finiteNumber(q.paperPage) || finiteNumber(q.sourcePage) || finiteNumber(q.page);
        if (printedPage !== null && printedPage > 0) {
          best = { hasPage: true, pageIdx: printedPage - 1, y: NO_POSITION, x: NO_POSITION };
        }
      }
    }
    return best;
  }

  function anchorOf(question) {
    return finiteNumber(question && question.source_anchor_seq);
  }

  function documentKeyOf(question) {
    const q = question || {};
    return String(
      q.documentId || q.document_id || q.source || q.sourceFilename || q.source_filename || q.paperId || ""
    ).trim();
  }

  function compareFallback(a, b) {
    const posA = positionOf(a);
    const posB = positionOf(b);
    if (posA.hasPage !== posB.hasPage) return posA.hasPage ? -1 : 1;
    if (posA.hasPage) {
      if (posA.pageIdx !== posB.pageIdx) return posA.pageIdx - posB.pageIdx;
      if (posA.y !== posB.y) return posA.y - posB.y;
      if (posA.x !== posB.x) return posA.x - posB.x;
    }
    return 0;
  }

  function compareWithinDocument(a, b) {
    const anchorA = anchorOf(a);
    const anchorB = anchorOf(b);
    const hasA = anchorA !== null;
    const hasB = anchorB !== null;
    if (hasA && hasB && anchorA !== anchorB) return anchorA - anchorB;
    if (hasA !== hasB) return hasA ? -1 : 1;
    const fallback = compareFallback(a, b);
    if (fallback !== 0) return fallback;
    const numberCompare = compareNumber(a && (a.questionNumber != null ? a.questionNumber : a.number), b && (b.questionNumber != null ? b.questionNumber : b.number));
    if (numberCompare !== 0) return numberCompare;
    return compareText(a && a.id, b && b.id);
  }

  function sortByOriginalOrder(questions) {
    const list = Array.isArray(questions) ? questions.slice() : [];
    if (list.length <= 1) return list;
    const groups = new Map();
    for (const q of list) {
      const key = documentKeyOf(q);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(q);
    }
    const orderedKeys = Array.from(groups.keys()).sort((left, right) => {
      if (!left && right) return 1;
      if (left && !right) return -1;
      return compareText(left, right);
    });
    const result = [];
    for (const key of orderedKeys) {
      const group = groups.get(key);
      group.sort(compareWithinDocument);
      for (const item of group) result.push(item);
    }
    return result;
  }

  function sectionPart(section) {
    const raw = String(section == null ? "" : section).trim();
    if (!raw) return "";
    const segments = raw.split(/\s+·\s+|\s*\/\s*/);
    const rightRaw = (segments[segments.length - 1] || raw).trim();
    const cleaned = rightRaw
      .replace(/\s*(?:第\s*)?[\d０-９]+(?:\s*[-—~～]\s*[\d０-９]+)?\s*$/, "")
      .replace(/\s*[（(]\s*[\d０-９一二三四五六七八九十]+\s*[)）]\s*$/, "")
      .trim();
    return cleaned === "例题" || cleaned === "练习" ? cleaned : "";
  }

  return {
    positionOf,
    sectionPart,
    documentKeyOf,
    compareWithinDocument,
    sortByOriginalOrder,
  };
});