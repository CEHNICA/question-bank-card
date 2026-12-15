/* 题有据全站统一撤销服务（#91）：单实现、按作用域分栈、全站唯一 capture 阶段 Ctrl+Z/Ctrl+Shift+Z/Ctrl+Y 入口。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.Undo = api;
    root.UndoService = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : window, function (root) {
  "use strict";

  const EDITABLE_SELECTOR =
    'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="range"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';

  function isNativeEditable(target) {
    if (!target || typeof target !== "object") return false;
    if (typeof target.closest === "function") {
      return Boolean(target.closest(EDITABLE_SELECTOR));
    }
    const tag = String(target.tagName || "").toUpperCase();
    if (tag === "TEXTAREA" || tag === "SELECT") return true;
    if (tag === "INPUT") {
      const t = String(target.type || "text").toLowerCase();
      return !["checkbox", "radio", "button", "submit", "reset", "range"].includes(t);
    }
    return Boolean(target.isContentEditable);
  }

  function findExplicitUndoScope(target) {
    if (!target || typeof target.closest !== "function") return "";
    const host = target.closest("[data-undo-scope]");
    return host ? String(host.getAttribute("data-undo-scope") || "").trim() : "";
  }

  function createService({ doc = null, maxSize = 100, autoAttach = true } = {}) {
    const scopes = new Map();
    const scopeStack = [];
    const listeners = new Set();
    let explicitActiveScope = "";
    let attachedDoc = null;

    function ensureScopeRecord(scopeId) {
      const id = String(scopeId || "default").trim() || "default";
      if (!scopes.has(id)) {
        scopes.set(id, {
          id,
          undoStack: [],
          redoStack: [],
          adapter: null,
          busy: false,
          maxSize,
        });
      }
      return scopes.get(id);
    }

    function emit(event) {
      listeners.forEach((fn) => {
        try {
          fn(event);
        } catch (_) {
          /* subscriber error must never break undo */
        }
      });
    }

    function canUndo(scopeId) {
      const id = scopeId || resolveActiveScope();
      if (!id || !scopes.has(id)) return false;
      const rec = scopes.get(id);
      if (rec.busy) return false;
      if (rec.adapter && typeof rec.adapter.canUndo === "function") {
        return Boolean(rec.adapter.canUndo());
      }
      return rec.undoStack.length > 0;
    }

    function canRedo(scopeId) {
      const id = scopeId || resolveActiveScope();
      if (!id || !scopes.has(id)) return false;
      const rec = scopes.get(id);
      if (rec.busy) return false;
      if (rec.adapter && typeof rec.adapter.canRedo === "function") {
        return Boolean(rec.adapter.canRedo());
      }
      return rec.redoStack.length > 0;
    }

    function peekUndoLabel(scopeId) {
      const id = scopeId || resolveActiveScope();
      if (!id || !scopes.has(id)) return "";
      const rec = scopes.get(id);
      if (rec.adapter) {
        return typeof rec.adapter.peekUndoLabel === "function" ? String(rec.adapter.peekUndoLabel() || "") : "";
      }
      const top = rec.undoStack[rec.undoStack.length - 1];
      return top ? String(top.label || "") : "";
    }

    function peekRedoLabel(scopeId) {
      const id = scopeId || resolveActiveScope();
      if (!id || !scopes.has(id)) return "";
      const rec = scopes.get(id);
      if (rec.adapter) {
        return typeof rec.adapter.peekRedoLabel === "function" ? String(rec.adapter.peekRedoLabel() || "") : "";
      }
      const top = rec.redoStack[rec.redoStack.length - 1];
      return top ? String(top.label || "") : "";
    }

    function push(scopeId, cmd) {
      const rec = ensureScopeRecord(scopeId);
      if (!cmd || typeof cmd !== "object") return false;
      // Excalidraw 规则：只在真实变更时入栈并清空 redo 栈
      if (cmd.changed === false) return false;
      if (typeof cmd.revert !== "function" || typeof cmd.apply !== "function") {
        throw new Error("Undo command must provide apply() and revert() functions");
      }
      const now = Date.now();
      const entry = {
        label: String(cmd.label || "操作"),
        apply: cmd.apply,
        revert: cmd.revert,
        coalesceKey: cmd.coalesceKey ? String(cmd.coalesceKey) : "",
        coalesceMs: Number.isFinite(Number(cmd.coalesceMs)) ? Number(cmd.coalesceMs) : 500,
        at: now,
      };
      if (cmd.execute === true) {
        entry.apply();
      }
      const prev = rec.undoStack[rec.undoStack.length - 1];
      if (
        prev &&
        entry.coalesceKey &&
        prev.coalesceKey === entry.coalesceKey &&
        now - prev.at <= entry.coalesceMs
      ) {
        // 连续输入/滑块/同类微调在时间窗内合并为一条语义命令，保留最早的 revert
        prev.apply = entry.apply;
        prev.label = entry.label;
        prev.at = now;
      } else {
        rec.undoStack.push(entry);
        if (rec.undoStack.length > rec.maxSize) {
          rec.undoStack.splice(0, rec.undoStack.length - rec.maxSize);
        }
      }
      rec.redoStack.length = 0;
      emit({ type: "push", scopeId: rec.id, label: entry.label });
      return true;
    }

    function perform(scopeId, direction) {
      const id = scopeId || resolveActiveScope();
      if (!id || !scopes.has(id)) return { ok: false, reason: "no_scope" };
      const rec = scopes.get(id);
      if (rec.busy) return { ok: false, reason: "busy" };

      if (rec.adapter) {
        const isUndo = direction === "undo";
        const checkFn = isUndo ? rec.adapter.canUndo : rec.adapter.canRedo;
        const execFn = isUndo ? rec.adapter.undo : rec.adapter.redo;
        if (typeof execFn !== "function") return { ok: false, reason: "unsupported" };
        if (typeof checkFn === "function" && !checkFn()) {
          if (typeof rec.adapter.onEmpty === "function") rec.adapter.onEmpty(direction);
          return { ok: false, reason: "empty" };
        }
        const label = isUndo ? peekUndoLabel(id) : peekRedoLabel(id);
        rec.busy = true;
        try {
          const out = execFn();
          if (out && typeof out.then === "function") {
            return out
              .then((val) => {
                rec.busy = false;
                if (val === false) {
                  emit({ type: "error", scopeId: id, direction, label });
                  return { ok: false, scopeId: id, direction, label };
                }
                emit({ type: direction, scopeId: id, label });
                return { ok: true, scopeId: id, direction, label };
              })
              .catch((error) => {
                rec.busy = false;
                emit({ type: "error", scopeId: id, direction, label, error });
                return { ok: false, scopeId: id, direction, label, error };
              });
          }
          rec.busy = false;
          if (out === false) {
            emit({ type: "error", scopeId: id, direction, label });
            return { ok: false, scopeId: id, direction, label };
          }
          emit({ type: direction, scopeId: id, label });
          return { ok: true, scopeId: id, direction, label };
        } catch (error) {
          rec.busy = false;
          emit({ type: "error", scopeId: id, direction, label, error });
          return { ok: false, scopeId: id, direction, label, error };
        }
      }

      const sourceStack = direction === "undo" ? rec.undoStack : rec.redoStack;
      const targetStack = direction === "undo" ? rec.redoStack : rec.undoStack;
      if (sourceStack.length === 0) return { ok: false, reason: "empty" };
      const entry = sourceStack.pop();
      const actionFn = direction === "undo" ? entry.revert : entry.apply;
      rec.busy = true;
      try {
        const res = actionFn();
        if (res && typeof res.then === "function") {
          return res
            .then((val) => {
              rec.busy = false;
              if (val === false) {
                sourceStack.push(entry);
                emit({ type: "error", scopeId: id, direction, label: entry.label });
                return { ok: false, scopeId: id, direction, label: entry.label };
              }
              targetStack.push(entry);
              emit({ type: direction, scopeId: id, label: entry.label });
              return { ok: true, scopeId: id, direction, label: entry.label };
            })
            .catch((error) => {
              rec.busy = false;
              // 后端回滚失败时恢复本地栈，绝不假装已撤销
              sourceStack.push(entry);
              emit({ type: "error", scopeId: id, direction, label: entry.label, error });
              return { ok: false, scopeId: id, direction, label: entry.label, error };
            });
        }
        rec.busy = false;
        if (res === false) {
          sourceStack.push(entry);
          emit({ type: "error", scopeId: id, direction, label: entry.label });
          return { ok: false, scopeId: id, direction, label: entry.label };
        }
        targetStack.push(entry);
        emit({ type: direction, scopeId: id, label: entry.label });
        return { ok: true, scopeId: id, direction, label: entry.label };
      } catch (error) {
        rec.busy = false;
        sourceStack.push(entry);
        emit({ type: "error", scopeId: id, direction, label: entry.label, error });
        return { ok: false, scopeId: id, direction, label: entry.label, error };
      }
    }

    function undo(scopeId) {
      return perform(scopeId, "undo");
    }

    function redo(scopeId) {
      return perform(scopeId, "redo");
    }

    function resolveActiveScope(targetEl = null) {
      const explicit = findExplicitUndoScope(targetEl);
      if (explicit && scopes.has(explicit)) return explicit;

      for (let i = scopeStack.length - 1; i >= 0; i -= 1) {
        const id = scopeStack[i];
        const rec = scopes.get(id);
        if (!rec) continue;
        if (!rec.adapter || typeof rec.adapter.isActive !== "function" || rec.adapter.isActive()) {
          return id;
        }
      }

      const activeAdapters = [];
      scopes.forEach((rec) => {
        if (rec.adapter && typeof rec.adapter.isActive === "function" && rec.adapter.isActive()) {
          activeAdapters.push({ id: rec.id, priority: Number(rec.adapter.priority) || 0 });
        }
      });
      if (activeAdapters.length > 0) {
        activeAdapters.sort((a, b) => b.priority - a.priority);
        return activeAdapters[0].id;
      }

      if (explicitActiveScope && scopes.has(explicitActiveScope)) return explicitActiveScope;
      return "";
    }

    function handleGlobalKeydown(event) {
      if (!event || event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
      if (event.altKey) return false;
      const modified = Boolean(event.ctrlKey || event.metaKey);
      if (!modified || (event.ctrlKey && event.metaKey)) return false;

      const rawKey = String(event.key || "");
      const key = rawKey.length === 1 ? rawKey.toLowerCase() : rawKey;
      const isUndoKey = key === "z" && !event.shiftKey;
      const isRedoKey = (key === "z" && Boolean(event.shiftKey)) || (key === "y" && !event.shiftKey);
      if (!isUndoKey && !isRedoKey) return false;

      const explicitScope = findExplicitUndoScope(event.target);
      if (isNativeEditable(event.target) && !explicitScope) {
        // 原生输入框且未显式接入 UndoService → 不拦截，交给浏览器原生撤销
        return false;
      }

      const activeId = explicitScope || resolveActiveScope(event.target);
      if (!activeId || !scopes.has(activeId)) return false;

      const rec = scopes.get(activeId);
      const direction = isUndoKey ? "undo" : "redo";
      const hasAction = direction === "undo" ? canUndo(activeId) : canRedo(activeId);
      const handlesEmpty = Boolean(rec.adapter && typeof rec.adapter.onEmpty === "function");
      if (!hasAction && !handlesEmpty) return false;

      if (typeof event.preventDefault === "function") event.preventDefault();
      if (typeof event.stopPropagation === "function") event.stopPropagation();
      if (!event.repeat) {
        void perform(activeId, direction);
      }
      return true;
    }

    function attach(targetDoc) {
      const d = targetDoc || (typeof document !== "undefined" ? document : null);
      if (!d || typeof d.addEventListener !== "function" || attachedDoc === d) return;
      detach();
      d.addEventListener("keydown", handleGlobalKeydown, true);
      attachedDoc = d;
    }

    function detach() {
      if (attachedDoc && typeof attachedDoc.removeEventListener === "function") {
        attachedDoc.removeEventListener("keydown", handleGlobalKeydown, true);
      }
      attachedDoc = null;
    }

    function scope(scopeId) {
      const rec = ensureScopeRecord(scopeId);
      return {
        id: rec.id,
        push: (cmd) => push(rec.id, cmd),
        undo: () => undo(rec.id),
        redo: () => redo(rec.id),
        canUndo: () => canUndo(rec.id),
        canRedo: () => canRedo(rec.id),
        peekUndo: () => peekUndoLabel(rec.id),
        peekRedo: () => peekRedoLabel(rec.id),
        clear: () => {
          rec.undoStack.length = 0;
          rec.redoStack.length = 0;
          emit({ type: "clear", scopeId: rec.id });
        },
        size: () => ({ undo: rec.undoStack.length, redo: rec.redoStack.length }),
        registerAdapter: (adapter) => {
          rec.adapter = adapter || null;
          emit({ type: "adapter", scopeId: rec.id });
        },
        unregisterAdapter: () => {
          rec.adapter = null;
          emit({ type: "adapter", scopeId: rec.id });
        },
        notify: () => emit({ type: "sync", scopeId: rec.id }),
      };
    }

    function pushActiveScope(scopeId) {
      const id = String(scopeId || "").trim();
      if (!id) return;
      ensureScopeRecord(id);
      const idx = scopeStack.indexOf(id);
      if (idx >= 0) scopeStack.splice(idx, 1);
      scopeStack.push(id);
      emit({ type: "scope", scopeId: id });
    }

    function popActiveScope(scopeId) {
      const id = String(scopeId || "").trim();
      const idx = scopeStack.lastIndexOf(id);
      if (idx >= 0) {
        scopeStack.splice(idx, 1);
        emit({ type: "scope", scopeId: resolveActiveScope() });
      }
    }

    function subscribe(fn) {
      if (typeof fn !== "function") return () => {};
      listeners.add(fn);
      return () => listeners.delete(fn);
    }

    function bindButton(buttonEl, { scopeId = "", kind = "undo", defaultTitle = "" } = {}) {
      if (!buttonEl) return () => {};
      const isUndo = kind !== "redo";
      const baseTitle = defaultTitle || (isUndo ? "撤销 (Ctrl+Z)" : "重做 (Ctrl+Y)");
      const sync = () => {
        const targetId = scopeId || resolveActiveScope();
        const available = isUndo ? canUndo(targetId) : canRedo(targetId);
        const label = isUndo ? peekUndoLabel(targetId) : peekRedoLabel(targetId);
        buttonEl.disabled = !available;
        buttonEl.title = available && label ? `${isUndo ? "撤销" : "重做"}：${label}` : baseTitle;
      };
      const onClick = () => {
        const targetId = scopeId || resolveActiveScope();
        void perform(targetId, isUndo ? "undo" : "redo");
      };
      buttonEl.addEventListener("click", onClick);
      const unsub = subscribe(sync);
      sync();
      return () => {
        buttonEl.removeEventListener("click", onClick);
        unsub();
      };
    }

    if (autoAttach) attach(doc);

    return {
      scope,
      push,
      undo,
      redo,
      canUndo,
      canRedo,
      peekUndoLabel,
      peekRedoLabel,
      resolveActiveScope,
      pushActiveScope,
      popActiveScope,
      subscribe,
      bindButton,
      handleGlobalKeydown,
      attach,
      detach,
      notify: (scopeId) => emit({ type: "sync", scopeId: scopeId || resolveActiveScope() }),
      listScopes: () => [...scopes.keys()],
      get activeScope() {
        return explicitActiveScope || resolveActiveScope();
      },
      set activeScope(val) {
        explicitActiveScope = String(val || "").trim();
        if (explicitActiveScope) ensureScopeRecord(explicitActiveScope);
        emit({ type: "scope", scopeId: explicitActiveScope });
      },
    };
  }

  const singleton = createService({
    doc: root && root.document ? root.document : null,
    autoAttach: Boolean(root && root.document),
  });

  return Object.assign(singleton, {
    createService,
    isNativeEditable,
    findExplicitUndoScope,
  });
});
