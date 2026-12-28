// workbench-ai.js —— 从 eagle/workbench.js 拆出的 AI 批量标签/答案生成队列与统一编辑回写同步模块。
    let recentEagleSave = null;
    let recentEagleSaveTimer = 0;
    // ================= 真 AI 生成链路（B1：一次点击 = 排队两个后台任务） =================
    const AI_POLL_INTERVAL_MS = 2500;
    const AI_POLL_TIMEOUT_MS = 300000;
    const AI_QUEUE_SLOW_WARN_MS = 15000;
    const AI_RUNNING_SLOW_WARN_MS = 60000;
    // 排队/生成超过这个时间仍没结果，就不当「进行中」了——否则右栏会一直转圈、
    // 「重新生成」按钮也被锁死（真机上见过卡了将近两天的 queued）。
    const AI_TAG_STALE_MS = AI_POLL_TIMEOUT_MS;

    // 追踪每道题的 AI 标签建议生成进度（用于在右栏卡片实时显示阶段与已耗时）
    const aiTagJobStateByQuestion = new Map();
    const aiTagPollingPausedQuestions = new Set();
    let aiTagTimerHandle = null;

    /**
     * 判断 AI 标签生成建议是否已超时失效
     * @param {Object} suggestion 建议对象
     * @returns {boolean}
     */
    function isTagSuggestionStale(suggestion) {
      if (!suggestion) return false;
      if (suggestion.status !== 'queued' && suggestion.status !== 'running') return false;
      return tagSuggestionAgeMs(suggestion) >= AI_TAG_STALE_MS;
    }

    /**
     * 解析题目当前的 AI 标签生成进行中状态（优先本地实时追踪，其次后端 queued/running 建议）
     * @param {Object} q 题目对象
     * @returns {Object|null} 进度对象或 null
     */
    function resolveTagSuggestionProgress(q) {
      if (!q || !q.id) return null;
      // 轮询超时后进了暂停集合：不要再拿后端 queued 冒充「正在进行」。
      if (aiTagPollingPausedQuestions.has(q.id)) return null;
      const active = aiTagJobStateByQuestion.get(q.id);
      if (active) {
        const age = Math.max(0, Date.now() - (active.startedAt || active.queuedAt || Date.now()));
        if (age >= AI_TAG_STALE_MS) {
          aiTagJobStateByQuestion.delete(q.id);
          aiTagPollingPausedQuestions.add(q.id);
          return null;
        }
        return active;
      }
      const suggestion = q.tagSuggestion;
      if (!suggestion || (suggestion.status !== 'queued' && suggestion.status !== 'running')) return null;
      if (isTagSuggestionStale(suggestion)) return null;
      const createdAt = Date.parse(suggestion.created_at || '') || Date.now();
      const updatedAt = Date.parse(suggestion.updated_at || '') || createdAt;
      return {
        status: suggestion.status,
        startedAt: suggestion.status === 'running' ? updatedAt : createdAt,
        queuedAt: createdAt,
        jobIds: suggestion.job_id ? [String(suggestion.job_id)] : [],
        fromServerSuggestion: true
      };
    }

    /**
     * 获取队列较久或长耗时提示文案
     * @param {string} status 任务状态
     * @param {number} elapsedMs 已耗时毫秒
     * @returns {string} 提示文本（无提示返回空串）
     */
    function getAiTagStatusHintText(status, elapsedMs, progress) {
      if (progress && progress.executor === 'assistant') {
        return '该排队属于旧版助手待办，点下方「⚡ 优先重生成」直接用已配 API 生成。';
      }
      if (progress && progress.workerActive === false && status === 'queued') {
        return '后台工作者当前未启动；请确认通过桌面应用或 tiyouju start 打开，也可点「× 取消」。';
      }
      if (status === 'queued' && elapsedMs >= AI_QUEUE_SLOW_WARN_MS) {
        return (progress && Number(progress.priority) < 10)
          ? '当前处于后台低优队列；点「⚡ 优先插队」立刻排到最前面。'
          : '排队有点久。可稍等，或点「↻ 取消并重试」重新排在队首。';
      }
      if (status === 'running' && elapsedMs >= AI_RUNNING_SLOW_WARN_MS) {
        return '还在生成中，复杂题可能要一两分钟；不需要继续等待可点「× 取消」。';
      }
      return '';
    }

    function stopAiTagTimerIfIdle() {
      const curr = questionsData.find(q => q.id === currentActiveQuestionId) || null;
      const hasCurrentProgress = Boolean(curr && resolveTagSuggestionProgress(curr));
      if (aiTagJobStateByQuestion.size === 0 && !hasCurrentProgress) {
        if (aiTagTimerHandle != null && typeof clearTimeout === 'function') {
          clearTimeout(aiTagTimerHandle);
        }
        aiTagTimerHandle = null;
        return true;
      }
      return false;
    }

    function tickAiTagElapsedDisplay() {
      aiTagTimerHandle = null;
      if (stopAiTagTimerIfIdle()) return;
      const curr = questionsData.find(q => q.id === currentActiveQuestionId) || null;
      const progress = curr ? resolveTagSuggestionProgress(curr) : null;
      if (progress) {
        const elapsedMs = Math.max(0, Date.now() - (progress.startedAt || Date.now()));
        const elapsedEl = document.getElementById('aiTagElapsedText');
        if (elapsedEl) {
          elapsedEl.innerText = formatAiElapsed(elapsedMs);
        }
        const hintEl = document.getElementById('aiTagStatusHint');
        if (hintEl) {
          const hintText = getAiTagStatusHintText(progress.status, elapsedMs, progress);
          if (hintText) {
            hintEl.innerText = hintText;
            hintEl.classList.remove('hidden');
          } else {
            hintEl.innerText = '';
            hintEl.classList.add('hidden');
          }
        }
      }
      if (typeof setTimeout === 'function') {
        aiTagTimerHandle = setTimeout(tickAiTagElapsedDisplay, 1000);
      }
    }

    function ensureAiTagTimer() {
      if (aiTagTimerHandle != null || typeof setTimeout !== 'function') return;
      aiTagTimerHandle = setTimeout(tickAiTagElapsedDisplay, 1000);
    }

    /**
     * 恢复对后端仍处于 queued/running 的标签建议任务的轮询
     * @param {Object} q 题目对象
     */
    function resumeTagSuggestionPollingIfNeeded(q) {
      if (!q || !q.id) return;
      if (aiTagJobStateByQuestion.has(q.id) || aiTagPollingPausedQuestions.has(q.id)) return;
      const suggestion = q.tagSuggestion;
      if (!suggestion || (suggestion.status !== 'queued' && suggestion.status !== 'running')) return;
      // 已经过期的旧队列不要自动续轮询，否则一打开题库又空转五分钟。
      if (isTagSuggestionStale(suggestion)) {
        aiTagPollingPausedQuestions.add(q.id);
        return;
      }
      const createdAt = Date.parse(suggestion.created_at || '') || Date.now();
      const updatedAt = Date.parse(suggestion.updated_at || '') || createdAt;
      aiTagJobStateByQuestion.set(q.id, {
        status: suggestion.status,
        startedAt: suggestion.status === 'running' ? updatedAt : createdAt,
        queuedAt: createdAt,
        jobIds: suggestion.job_id ? [String(suggestion.job_id)] : [],
        polling: true
      });
      ensureAiTagTimer();
      pollTagSuggestionUntilSettled(q.id, { silent: true });
    }

    /**
     * 轮询指定题目的标签建议任务直到完成、失败或超时
     * @param {string} qid 题目 ID
     * @param {Object} opts 配置项（silent 为 true 时静默刷新界面不弹成功提示）
     */
    async function pollTagSuggestionUntilSettled(qid, opts = {}) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) {
        aiTagJobStateByQuestion.delete(qid);
        stopAiTagTimerIfIdle();
        return;
      }
      const state = aiTagJobStateByQuestion.get(qid);
      if (!state) return;

      const deadline = Date.now() + AI_POLL_TIMEOUT_MS;
      while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, AI_POLL_INTERVAL_MS));
        const currentState = aiTagJobStateByQuestion.get(qid);
        if (!currentState) return;

        const { jobs: list, workerActive, error: jobReadError } = await fetchLibraryJobs(qid, 'tags');
        if (jobReadError) {
          // 读不到任务状态，不是「任务还在跑」。空转到 5 分钟再谎报「仍在后台排队」是骗人。
          aiTagJobStateByQuestion.delete(qid);
          aiTagPollingPausedQuestions.add(qid);
          if (q.tagJobReadError !== jobReadError) {
            q.tagJobReadError = jobReadError;
            if (currentActiveQuestionId === qid) renderRightInspector();
          }
          stopAiTagTimerIfIdle();
          showToast('读不到标签建议的任务状态：' + jobReadError + '。后台可能还在跑，过一会儿点「重新生成建议」再试一次。', 'error');
          return;
        }
        q.tagJobReadError = '';
        let mine = currentState.jobIds.length
          ? list.filter(j => currentState.jobIds.includes(String(j.id)))
          : list.filter(j => j && j.kind === 'tags' && (j.status === 'queued' || j.status === 'running'));
        if (!mine.length && !currentState.jobIds.length && list.length) {
          mine = [list[0]];
        }
        if (!mine.length) continue;

        if (!currentState.jobIds.length) {
          currentState.jobIds = mine.map(j => String(j.id));
        }

        const activeJobs = mine.filter(j => j.status === 'queued' || j.status === 'running');
        if (activeJobs.length) {
          const runningJob = activeJobs.find(j => j.status === 'running');
          const primaryJob = runningJob || activeJobs[0];
          const nextStatus = runningJob ? 'running' : 'queued';
          const nextQueueAhead = (primaryJob && typeof primaryJob.queue_ahead === 'number') ? primaryJob.queue_ahead : null;
          const nextPriority = (primaryJob && typeof primaryJob.priority === 'number') ? primaryJob.priority : currentState.priority || 0;
          const nextExecutor = (primaryJob && primaryJob.executor) || currentState.executor || 'api';
          const changed = currentState.status !== nextStatus
            || currentState.queueAhead !== nextQueueAhead
            || currentState.priority !== nextPriority
            || currentState.executor !== nextExecutor
            || currentState.workerActive !== workerActive;
          currentState.queueAhead = nextQueueAhead;
          currentState.priority = nextPriority;
          currentState.executor = nextExecutor;
          currentState.workerActive = workerActive;
          if (currentState.status !== nextStatus) {
            currentState.status = nextStatus;
            const refTime = runningJob
              ? (Date.parse(runningJob.started_at || runningJob.updated_at || '') || Date.now())
              : (Date.parse(activeJobs[0].created_at || '') || currentState.startedAt);
            currentState.startedAt = refTime;
            if (q.tagSuggestion) q.tagSuggestion.status = nextStatus;
          }
          if (changed && currentActiveQuestionId === qid) renderRightInspector();
          continue;
        }

        const failed = mine.filter(j => j.status === 'failed');
        aiTagJobStateByQuestion.delete(qid);
        aiTagPollingPausedQuestions.delete(qid);
        await refreshQuestionSolution(q);
        if (currentActiveQuestionId === qid) renderRightInspector();
        stopAiTagTimerIfIdle();
        if (!opts.silent) {
          if (failed.length) showToast('生成失败：' + (failed[0].error || '未知错误'), 'error');
          else showToast('标签建议已生成，在右侧点一下即可采纳', 'success');
        }
        return;
      }

      // 超过前端轮询窗口时保留后端真实状态展示，并暂停自动续轮询以免后台空转
      aiTagJobStateByQuestion.delete(qid);
      aiTagPollingPausedQuestions.add(qid);
      await refreshQuestionSolution(q);
      if (currentActiveQuestionId === qid) renderRightInspector();
      stopAiTagTimerIfIdle();
      if (!opts.silent) {
        showToast('仍在后台排队或处理中，已显示实时耗时；可稍后刷新或点重新生成查看', 'info');
      }
    }

    async function queueLibraryJob(kind, publicationId, extra) {
      const payload = Object.assign({ kind: kind, ids: [publicationId] }, extra || {});
      const res = await fetch(`${API_BASE}/api/library/jobs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-QB-Request': '1',
          'Referer': window.location.href
        },
        body: JSON.stringify(payload)
      });
      let body = null;
      try { body = await res.json(); } catch (e) { body = null; }
      if (!res.ok) throw new Error((body && body.error) || `排队失败（HTTP ${res.status}）`);
      return body || {};
    }

    // 读不到任务状态 ≠ 没有任务。
    // 以前这里失败就返回空数组，轮询会一路空转到 5 分钟超时，
    // 最后对外说「AI 还在后台跑」——那是拿「读不到」冒充「还在跑」。
    // 现在失败必须把原因带出来，由调用方如实告诉用户。
    async function fetchLibraryJobs(publicationId, scope) {
      const suffix = scope === 'tags' ? '&tag_scope=true' : '&solution_scope=true';
      try {
        const res = await fetch(`${API_BASE}/api/library/jobs?ids=${encodeURIComponent(publicationId)}${suffix}`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
        });
        if (!res.ok) {
          return { jobs: [], error: `读取任务状态失败（HTTP ${res.status}）` };
        }
        const body = await res.json();
        return {
          jobs: Array.isArray(body.jobs) ? body.jobs : [],
          workerActive: typeof body.worker_active === 'boolean' ? body.worker_active : null,
          error: ''
        };
      } catch (e) {
        return { jobs: [], workerActive: null, error: `读取任务状态失败：${(e && e.message) || '网络错误'}` };
      }
    }

    // AI 初稿的真正去处。
    // 后端在 solution_scope=true 时只把 AI 结果写进 job.result，
    // 不写 publication.extras.ai_answer —— 所以 /api/library/{id}/solution 的
    // ai_answer 字段是 null，AI 草稿只能从任务结果里取。
    // 把后端回填的答案/解析/标签建议写回前端题目对象（真值，不造假）
    async function refreshQuestionSolution(q) {
      try {
        // 后台跑完的答案任务，结果只在 job.result 里，先把它捞回来。
        try {
          const { jobs } = await fetchLibraryJobs(q.id, 'answer');
          applyAnswerJobResult(q, jobs);
        } catch (e) { /* 拿不到就当没有 */ }
        const res = await fetch(`${API_BASE}/api/library/${q.id}`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
        });
        // 读不到详情不是「没有详情」。记下来，渲染层才能说「读不到」而不是说「没有」。
        if (!res.ok) {
          if (q) q.detailReadError = `读取失败（HTTP ${res.status}）`;
          return null;
        }
        const data = await res.json();
        // 单题详情接口的载荷是 {publication:{...}, versions, history, ...}，
        // 取错字段会让 AI 标签建议整块丢失（右栏永远显示「暂无待采纳建议」）。
        const item = data.publication || data.item || data;
        applyAiPayloadToQuestion(q, item);
        if (q) q.detailReadError = '';
        return item;
      } catch (e) {
        console.warn('refreshQuestionSolution failed:', e);
        if (q) q.detailReadError = (e && e.message) || '读取失败';
        return null;
      }
    }

    const EAGLE_PROVIDER_LABELS = {
      minimax: 'MiniMax',
      modelscope: '魔搭',
      siliconflow: '硅基流动',
      deepseek: 'DeepSeek',
      nvidia: '英伟达 NIM',
      zhipu: '智谱 BigModel',
      openrouter: 'OpenRouter 免费池',
      gemini: 'Google Gemini',
      opencode_go: 'OpenCode Go',
      doubao: '豆包',
      custom: '其他兼容服务'
    };

    function eagleProviderLabel(key) {
      return EAGLE_PROVIDER_LABELS[key] || key || '未选择';
    }

    async function fetchLibraryAiStatusSafe() {
      try {
        const cfgRes = await fetch(`${API_BASE}/api/settings/library-ai`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
        });
        if (cfgRes.ok) return await cfgRes.json();
      } catch (e) { /* 读不到则交由后端排队接口返回具体提示 */ }
      return null;
    }

    async function quickActivateEagleAi(qid, mode, switchProvider) {
      const q = questionsData.find(item => item.id === qid);
      const box = document.getElementById(`analysis_box_${qid}`) || document.getElementById(`qlAiStatusHost_${qid}`);
      if (mode === 'answer' && box) {
        box.innerHTML = aiBoxSpinner(switchProvider ? `正在切换到「${eagleProviderLabel(switchProvider)}」并测试连接…` : '正在运行一次连接测试，请稍候…');
      } else {
        showToast(switchProvider ? `正在切换到「${eagleProviderLabel(switchProvider)}」并测试连接…` : '正在测试 API 连接…', 'info');
      }
      try {
        if (switchProvider) {
          const saveRes = await fetch(`${API_BASE}/api/settings/api-config`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-QB-Request': '1',
              'Referer': window.location.href
            },
            body: JSON.stringify({
              answering: {
                mode: 'api',
                provider: switchProvider,
                features: { ai_answer: true, knowledge_tags: true }
              }
            })
          });
          const saveBody = await saveRes.json().catch(() => null);
          if (!saveRes.ok) throw new Error((saveBody && saveBody.error) || `切换服务失败（HTTP ${saveRes.status}）`);
        }
        const testRes = await fetch(`${API_BASE}/api/settings/api-config/test`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({ target: 'answering', confirm: true })
        });
        const testBody = await testRes.json().catch(() => null);
        if (!testRes.ok || (testBody && testBody.ok === false)) {
          throw new Error((testBody && (testBody.error || testBody.message)) || `连接测试失败（HTTP ${testRes.status}）`);
        }
        if (q) {
          q.tagIssue = null;
          q.tagJobReadError = '';
        }
        if (mode === 'tags') {
          await enableKnowledgeTagsAndGenerate(qid, { skipPrompt: true });
        } else {
          await requestAiReAnalysis(qid);
        }
      } catch (e) {
        const msg = (e && e.message) || '连接测试失败';
        if (mode === 'answer' && box) {
          box.innerHTML = aiBoxError(msg + '（请点击前往「设置 → API 配置」检查模型 ID 与密钥余额）');
        } else if (q) {
          q.tagJobReadError = msg;
          if (currentActiveQuestionId === qid) renderRightInspector();
          showToast(msg, 'error');
        }
      }
    }

    async function enableKnowledgeTagsAndGenerate(qid, { skipPrompt = false } = {}) {
      const q = questionsData.find(item => item.id === qid);
      try {
        const res = await fetch(`${API_BASE}/api/settings/features`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({ features: { knowledge_tags: true } })
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error((body && body.error) || `开启失败（HTTP ${res.status}）`);
        if (q) q.tagIssue = null;
        if (!skipPrompt) showToast('已开启「AI 标签建议」', 'success');
        await regenerateTagSuggestions(qid, { skipPrecheck: true });
      } catch (e) {
        showToast((e && e.message) || '未能开启 AI 标签建议', 'error');
      }
    }

    async function requestAiReAnalysis(qid) {
      const box = document.getElementById(`analysis_box_${qid}`) || document.getElementById(`qlAiStatusHost_${qid}`);
      if (!box) return;
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;

      box.classList.remove('hidden');
      const btn = document.getElementById(`btn_analysis_${qid}`);
      if (btn) {
        btn.innerText = '收起解析';
        btn.setAttribute('aria-expanded', 'true');
      }
      box.innerHTML = aiBoxSpinner('正在检查服务配置并排队 AI 任务…');

      const cfg = await fetchLibraryAiStatusSafe();
      if (cfg && cfg.api_ready === false) {
        box.innerHTML = renderAiSetupActionCard(cfg, qid, 'answer');
        return;
      }

      const features = (cfg && cfg.features) || {};
      // 明确点击单题「AI 一键生成推导与解析」时，即使全局开关关闭也始终生成这道题的答案；
      // 若全局「AI 标签建议」已开启，则顺便一起生成标签建议。
      const wantAnswer = true;
      const wantTags = features.knowledge_tags === true;

      box.innerHTML = aiBoxSpinner(wantTags ? '正在排队 AI 任务（答案解析 + 标签建议）…' : '正在排队 AI 答案解析任务…');

      const startedAt = Date.now();
      const jobIds = [];
      const tagJobIds = [];
      const problems = [];
      if (wantAnswer) {
        try {
          const res = await queueLibraryJob('answer', qid, { solution_scope: true, executor: 'api', priority: 'high' });
          (res.jobs || []).forEach(j => jobIds.push(String(j.id)));
        } catch (e) { problems.push('答案解析：' + e.message); }
      }
      if (wantTags) {
        try {
          const res = await queueLibraryJob('tags', qid, { retry: true, api_only: true, priority: 'high' });
          (res.jobs || []).forEach(j => {
            const id = String(j.id);
            jobIds.push(id);
            tagJobIds.push(id);
          });
          if (tagJobIds.length) {
            aiTagPollingPausedQuestions.delete(qid);
            const firstTagJob = res.jobs[0];
            aiTagJobStateByQuestion.set(qid, {
              status: firstTagJob.status === 'running' ? 'running' : 'queued',
              priority: typeof firstTagJob.priority === 'number' ? firstTagJob.priority : 10,
              queueAhead: typeof firstTagJob.queue_ahead === 'number' ? firstTagJob.queue_ahead : null,
              executor: firstTagJob.executor || 'api',
              startedAt: Date.parse(firstTagJob.started_at || firstTagJob.created_at || '') || Date.now(),
              queuedAt: Date.parse(firstTagJob.created_at || '') || Date.now(),
              jobIds: tagJobIds,
              polling: true
            });
            ensureAiTagTimer();
            if (currentActiveQuestionId === qid) renderRightInspector();
          }
        } catch (e) { problems.push('标签建议：' + e.message); }
      }
      if (!jobIds.length) {
        box.innerHTML = aiBoxError('没能排上队：' + (problems.join('；') || '未知错误'));
        return;
      }
      if (problems.length) showToast(problems.join('；'), 'error');

      const deadline = Date.now() + AI_POLL_TIMEOUT_MS;
      let settled = false;
      let jobReadError = '';
      while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, AI_POLL_INTERVAL_MS));
        const fetched = await Promise.all([fetchLibraryJobs(qid, 'answer'), fetchLibraryJobs(qid, 'tags')]);
        jobReadError = fetched.map(f => f.error).filter(Boolean).join('；');
        if (jobReadError) {
          // 读不到任务状态就停，别空转到超时再对外说「还在后台跑」。
          break;
        }
        const mine = fetched.flatMap(f => f.jobs).filter(j => jobIds.includes(String(j.id)));
        if (!mine.length) continue;

        // 同步更新右栏 AI 标签建议的实时状态与耗时
        if (tagJobIds.length) {
          const tagMine = fetched[1].jobs.filter(j => tagJobIds.includes(String(j.id)));
          const activeTag = tagMine.find(j => j.status === 'queued' || j.status === 'running');
          if (activeTag) {
            const state = aiTagJobStateByQuestion.get(qid);
            if (state && state.status !== activeTag.status) {
              state.status = activeTag.status;
              if (activeTag.status === 'running') {
                state.startedAt = Date.parse(activeTag.started_at || activeTag.updated_at || '') || Date.now();
              }
              if (currentActiveQuestionId === qid) renderRightInspector();
            }
          } else if (tagMine.length && aiTagJobStateByQuestion.has(qid)) {
            aiTagJobStateByQuestion.delete(qid);
            await refreshQuestionSolution(q);
            if (currentActiveQuestionId === qid) renderRightInspector();
            stopAiTagTimerIfIdle();
          }
        }

        const active = mine.filter(j => j.status === 'queued' || j.status === 'running');
        const done = mine.filter(j => j.status === 'done');
        const failed = mine.filter(j => j.status === 'failed');
        if (active.length) {
          box.innerHTML = aiBoxSpinner(`AI 正在处理（已完成 ${done.length}/${mine.length} · 已耗时 ${formatAiElapsed(Date.now() - startedAt)}）…`);
          continue;
        }
        settled = true;
        if (aiTagJobStateByQuestion.has(qid)) {
          aiTagJobStateByQuestion.delete(qid);
          stopAiTagTimerIfIdle();
        }
        await refreshQuestionSolution(q);
        applyAnswerJobResult(q, mine);
        renderRightInspector();
        const errs = failed.map(j => `${j.kind === 'tags' ? '标签建议' : '答案解析'}：${j.error || '失败'}`);
        const hasAi = q.aiAnswer && (q.aiAnswer.analysis || q.aiAnswer.answer);
        box.innerHTML = (errs.length && !hasAi) ? aiBoxError(errs.join('；')) : renderAiResultHtml(q, errs);
        triggerKaTeX(box);
        applyFilters();
        // 若快速审题弹窗正好停在当前题，同步刷新其中的解析分层区
        const qlModal = document.getElementById('quickLookModal');
        const activeQlQ = filteredQuestions[quickLookQuestionIndex];
        if (qlModal && !qlModal.classList.contains('hidden') && activeQlQ && activeQlQ.id === qid) {
          renderQuickLookModal();
        }
        break;
      }
      if (!settled) {
        if (aiTagJobStateByQuestion.has(qid)) {
          aiTagJobStateByQuestion.delete(qid);
          aiTagPollingPausedQuestions.add(qid);
          stopAiTagTimerIfIdle();
          if (currentActiveQuestionId === qid) renderRightInspector();
        }
        if (jobReadError) {
          // 读不到 ≠ 还在跑。这句必须说人话。
          box.innerHTML = aiBoxError('读不到 AI 任务状态：' + jobReadError + '。这里显示的是「读不到」，不是「还在后台跑」。过一会儿点「重新生成建议」再试一次。');
          showToast('读不到 AI 任务状态：' + jobReadError, 'error');
        } else {
          box.innerHTML = aiBoxError('AI 还在后台跑（超过 5 分钟没回），过一会儿刷新题库就能看到结果。');
        }
      }
    }

    async function cancelTagSuggestionJob(qid, { silent = false } = {}) {
      const q = questionsData.find(item => item.id === qid);
      const tracked = aiTagJobStateByQuestion.get(qid);
      let jobIds = tracked && Array.isArray(tracked.jobIds) ? tracked.jobIds.slice() : [];
      if (!jobIds.length && q && q.tagSuggestion && q.tagSuggestion.job_id) {
        jobIds = [String(q.tagSuggestion.job_id)];
      }
      if (!jobIds.length) {
        const { jobs } = await fetchLibraryJobs(qid, 'tags');
        jobIds = jobs.filter(j => j && (j.status === 'queued' || j.status === 'running')).map(j => String(j.id));
      }
      if (jobIds.length) {
        const resp = await fetch(`${API_BASE}/api/library/jobs/cancel`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({ ids: jobIds, solution_scope: false })
        });
        if (!resp.ok) {
          const err = await resp.json().catch(() => null);
          throw new Error((err && err.error) || `取消失败（HTTP ${resp.status}）`);
        }
      }
      aiTagJobStateByQuestion.delete(qid);
      aiTagPollingPausedQuestions.delete(qid);
      if (q) await refreshQuestionSolution(q);
      if (currentActiveQuestionId === qid) renderRightInspector();
      stopAiTagTimerIfIdle();
      if (!silent) showToast('已取消本次标签排队，可随时重新生成', 'info');
    }

    async function prioritizeTagSuggestionJob(qid) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      try {
        const res = await queueLibraryJob('tags', qid, { retry: false, api_only: true, priority: 'high' });
        const refJob = (res.jobs && res.jobs[0]) || null;
        if (refJob) {
          const state = aiTagJobStateByQuestion.get(qid);
          if (state) {
            state.priority = typeof refJob.priority === 'number' ? refJob.priority : 10;
            state.queueAhead = typeof refJob.queue_ahead === 'number' ? refJob.queue_ahead : 0;
            state.executor = refJob.executor || 'api';
          }
        }
        if (currentActiveQuestionId === qid) renderRightInspector();
        showToast('已将该题插队到队列最前面，并行通道将优先处理', 'success');
      } catch (e) {
        showToast('插队失败：' + (e && e.message ? e.message : '未知错误'), 'error');
      }
    }

    // 只重跑标签建议（右侧「生成建议 / 取消并重试」入口：始终走直连 API + 高优先级插队）
    async function regenerateTagSuggestions(qid, opts = {}) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      const forceRestart = Boolean(opts && opts.forceRestart);
      if (aiTagJobStateByQuestion.has(qid)) {
        if (!forceRestart) {
          showToast('标签建议正在生成中，可点「× 取消」或「↻ 取消并重试」', 'info');
          return;
        }
        try {
          await cancelTagSuggestionJob(qid, { silent: true });
        } catch (e) {
          showToast('未能取消原任务：' + (e && e.message ? e.message : '未知错误'), 'error');
          return;
        }
      }
      if (!opts.skipPrecheck && !forceRestart) {
        const cfg = await fetchLibraryAiStatusSafe();
        if (cfg && cfg.api_ready === false) {
          q.tagIssue = { kind: 'api', cfg };
          q.tagJobReadError = '';
          if (currentActiveQuestionId === qid) renderRightInspector();
          showToast('当前尚未完成答题/标签 API 就绪测试，请按右侧卡片提示一键处理', 'error');
          return;
        }
        if (cfg && cfg.features && cfg.features.knowledge_tags === false) {
          q.tagIssue = { kind: 'feature_off', cfg };
          q.tagJobReadError = '';
          if (currentActiveQuestionId === qid) renderRightInspector();
          showToast('「AI 标签建议」尚未开启，点右侧按钮即可一键开启并生成', 'info');
          return;
        }
      }
      q.tagIssue = null;
      aiTagPollingPausedQuestions.delete(qid);
      const localStart = Date.now();
      aiTagJobStateByQuestion.set(qid, {
        status: 'queuing',
        priority: 10,
        queueAhead: null,
        executor: 'api',
        workerActive: null,
        startedAt: localStart,
        queuedAt: localStart,
        jobIds: [],
        polling: true
      });
      if (currentActiveQuestionId === qid) renderRightInspector();
      ensureAiTagTimer();
      showToast('已优先排在队列最前，正在生成标签建议…', 'info');

      try {
        const res = await queueLibraryJob('tags', qid, { retry: true, api_only: true, priority: 'high' });
        let jobs = (res.jobs || []).map(j => String(j.id));
        let refJob = (res.jobs && res.jobs[0]) || null;

        // 若后端因为已有活跃任务而跳过新建，则自动挂载到该题已有的 queued/running 任务上
        if (!jobs.length) {
          const { jobs: existing } = await fetchLibraryJobs(qid, 'tags');
          const activeExisting = existing.find(j => j && (j.status === 'queued' || j.status === 'running'));
          if (activeExisting) {
            jobs = [String(activeExisting.id)];
            refJob = activeExisting;
          }
        }

        if (!jobs.length) {
          aiTagJobStateByQuestion.delete(qid);
          if (currentActiveQuestionId === qid) renderRightInspector();
          stopAiTagTimerIfIdle();
          showToast(res.message || '没能排上队', 'error');
          return;
        }

        const state = aiTagJobStateByQuestion.get(qid);
        if (state) {
          state.jobIds = jobs;
          state.status = refJob && refJob.status === 'running' ? 'running' : 'queued';
          if (refJob) {
            state.priority = typeof refJob.priority === 'number' ? refJob.priority : 10;
            state.queueAhead = typeof refJob.queue_ahead === 'number' ? refJob.queue_ahead : null;
            state.executor = refJob.executor || 'api';
            state.queuedAt = Date.parse(refJob.created_at || '') || state.queuedAt;
            state.startedAt = refJob.status === 'running'
              ? (Date.parse(refJob.started_at || refJob.updated_at || '') || state.startedAt)
              : (Date.parse(refJob.created_at || '') || state.startedAt);
          }
        }
        if (currentActiveQuestionId === qid) renderRightInspector();
        ensureAiTagTimer();

        await pollTagSuggestionUntilSettled(qid, { silent: false });
      } catch (e) {
        aiTagJobStateByQuestion.delete(qid);
        if (currentActiveQuestionId === qid) renderRightInspector();
        stopAiTagTimerIfIdle();
        showToast('生成失败：' + e.message, 'error');
      }
    }

    async function saveAiSolutionToBank(qid, answer, analysis) {
      const q = questionsData.find(item => item.id === qid);
      if (!answer && q && q.aiAnswer) answer = q.aiAnswer.answer || '';
      if (!analysis && q && q.aiAnswer) analysis = q.aiAnswer.analysis || '';
      try {
        let baseRevision = q?.savedSolution?.id || null;
        if (baseRevision === null) {
          try {
            const revRes = await fetch(`${API_BASE}/api/library/${qid}/solution`, {
              headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
              cache: 'no-store'
            });
            if (revRes.ok) {
              const revData = await revRes.json();
              baseRevision = revData?.base_revision || revData?.solution?.id || null;
            }
          } catch (e) { /* 读取失败时退回已有值 */ }
        }
        const res = await fetch(`${API_BASE}/api/library/${qid}/solution`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({
            answer: answer,
            analysis: analysis,
            base_revision: baseRevision,
            sync_library: true
          })
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          showToast(errData?.error || `同步正式解析失败 (HTTP ${res.status})`, 'error');
          return;
        }
        const savedData = await res.json().catch(() => ({}));
        if (q) {
          q.savedSolution = savedData.solution || { answer, analysis };
          q.rawAnswer = answer;
          q.rawAnalysis = analysis;
          q.hasAnswer = Boolean(answer) || q.hasAnswer;
          q.hasAnalysis = Boolean(analysis) || q.hasAnalysis;
        }
        if (typeof renderQuestions === 'function') renderQuestions();
        showToast('已成功将解析采纳并同步至题库！', 'success');
      } catch (e) {
        showToast(e?.message || '同步正式解析请求失败', 'error');
      }
    }


    // ================= 统一编辑同步与 ID 迁移（由 LibraryUnifiedEditor 保存后触发） =================
    function replaceQuestionIdInList(list, oldId, newId) {
      const prev = Array.isArray(list) ? list.map(String) : [];
      return Array.from(new Set(prev.map(id => id === oldId ? newId : id)));
    }

    function migrateQuestionIdInFolderData(folders, overrides, oldId, newId) {
      let foldersChanged = false;
      const nextFolders = (Array.isArray(folders) ? folders : []).map(folder => {
        if (!folder || !Array.isArray(folder.questionIds)) return folder;
        const prevIds = folder.questionIds.map(String);
        const nextIds = replaceQuestionIdInList(prevIds, oldId, newId);
        if (nextIds.length === prevIds.length && nextIds.every((id, index) => id === prevIds[index])) {
          return folder;
        }
        foldersChanged = true;
        return Object.assign({}, folder, { questionIds: nextIds });
      });

      let overridesChanged = false;
      const nextOverrides = {};
      const sourceOverrides = overrides && typeof overrides === 'object' ? overrides : {};
      Object.keys(sourceOverrides).forEach(docId => {
        const entry = sourceOverrides[docId];
        if (!entry || typeof entry !== 'object') {
          nextOverrides[docId] = entry;
          return;
        }
        const nextEntry = Object.assign({}, entry);
        ['added', 'removed'].forEach(field => {
          if (!Array.isArray(entry[field])) return;
          const prevIds = entry[field].map(String);
          const nextIds = replaceQuestionIdInList(prevIds, oldId, newId);
          if (nextIds.length === prevIds.length && nextIds.every((id, index) => id === prevIds[index])) return;
          nextEntry[field] = nextIds;
          overridesChanged = true;
        });
        if (entry.sections && typeof entry.sections === 'object'
          && Object.prototype.hasOwnProperty.call(entry.sections, oldId)) {
          const directKeys = new Set(Object.keys(entry.sections));
          const nextSections = {};
          Object.keys(entry.sections).forEach(key => {
            const targetKey = key === oldId ? newId : key;
            if (targetKey !== key && directKeys.has(targetKey)) return;
            if (!Object.prototype.hasOwnProperty.call(nextSections, targetKey)) {
              nextSections[targetKey] = entry.sections[key];
            }
          });
          nextEntry.sections = nextSections;
          overridesChanged = true;
        }
        nextOverrides[docId] = nextEntry;
      });

      return {
        folders: foldersChanged ? nextFolders : folders,
        overrides: overridesChanged ? nextOverrides : overrides,
        foldersChanged,
        overridesChanged
      };
    }

    function migrateQuestionIdAfterEdit(q, oldId, newId, newPub) {
      if (!q || !oldId || !newId || oldId === newId) return;
      const previousId = String(oldId);
      const targetId = String(newId);
      q.id = targetId;
      q.publicationId = targetId;
      if (newPub && typeof newPub.version === 'number') q.version = newPub.version;
      replaceSetQuestionId(basketQuestionIds, previousId, targetId);
      replaceSetQuestionId(favoritesSet, previousId, targetId);
      replaceSetQuestionId(selectedQuestionIds, previousId, targetId);
      replaceSetQuestionId(expandedAnalysisQuestionIds, previousId, targetId);
      if (typeof readUserFolders === 'function' && typeof readDocFolderOverrides === 'function'
        && typeof writeUserFolders === 'function' && typeof writeDocFolderOverrides === 'function') {
        const migrated = migrateQuestionIdInFolderData(
          readUserFolders(),
          readDocFolderOverrides(),
          previousId,
          targetId
        );
        if (migrated.foldersChanged) writeUserFolders(migrated.folders);
        if (migrated.overridesChanged) writeDocFolderOverrides(migrated.overrides);
        if ((migrated.foldersChanged || migrated.overridesChanged) && typeof renderFolderTree === 'function') {
          renderFolderTree();
        }
      }
      if (currentActiveQuestionId === oldId) currentActiveQuestionId = targetId;
      eagleVirtualList.invalidateQuestion(previousId);
      const oldCard = document.getElementById(`qcard_${previousId}`);
      if (oldCard) oldCard.id = `qcard_${targetId}`;
    }

    function buildEagleCardContentHtml(q, rawStem, rawOptions, rawFigures, rawQuestionImages) {
      const qNum = q?.questionNumber || q?.number || 1;
      const optionFiguresMap = {};
      const stemFigures = [];
      (Array.isArray(rawFigures) ? rawFigures : []).forEach(f => {
        const slot = (f.slot || '').trim().toUpperCase();
        if (['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].includes(slot)) optionFiguresMap[slot] = f;
        else stemFigures.push(f);
      });
      let formattedStem = formatEagleStemBlocksHtml(String(rawStem || ''));
      if (q?.isSourceImage && Array.isArray(rawQuestionImages) && rawQuestionImages.length > 0) {
        formattedStem += rawQuestionImages.map((img, idx) => {
          const imgUrl = (img.url && img.url.startsWith('/') && API_BASE) ? (API_BASE + img.url) : (img.url || '');
          if (!imgUrl) return '';
          const pageHint = Number.isInteger(img.page_idx) ? ` · 原卷第 ${img.page_idx + 1} 页` : '';
          return `<div class="my-2 eagle-q-figure"><img src="${escapeHtml(imgUrl)}" alt="原图题第 ${idx + 1} 段${escapeHtml(pageHint)}" loading="lazy" class="max-w-full inline-block rounded-lg border border-slate-200 bg-white p-1.5 shadow-2xs" /></div>`;
        }).join('');
      } else if (stemFigures.length > 0) {
        const pubId = String(q?.publicationId || q?.id || '');
        formattedStem = renderEagleStemWithFiguresHtml(String(rawStem || ''), stemFigures, qNum, {
          docId: q.documentId || '',
          number: q.number == null ? qNum : q.number,
          multi: figureMultiOf(q.documentId || '', q.number == null ? qNum : q.number),
          pubId,
          rawFigures: Array.isArray(rawFigures) ? rawFigures : [],
        });
      }
      const optHtml = renderAdaptiveOptionsHtml(
        rawOptions || {},
        optionFiguresMap,
        qNum,
        String(q?.publicationId || q?.id || ''),
        Array.isArray(rawFigures) ? rawFigures : []
      );
      return `<div data-eagle-saved-field="stem">${formattedStem}</div>${optHtml}`;
    }

    function renderUnifiedSaveList() {
      const list = document.getElementById('questionListContainer');
      const scrollTop = list?.scrollTop ?? 0;
      renderQuestions();
      if (list) {
        list.scrollTop = scrollTop;
        eagleVirtualList.syncWindow(false);
      }
    }

    function revealSavedEagleQuestion(qid, fields) {
      const q = questionsData.find(item => String(item.id) === String(qid))
        || serverSearchItems.find(item => String(item.id) === String(qid));
      if (!q) return false;
      const label = savedEagleFieldsLabel(fields);
      const message = `${questionIdentity(q)} · ${label ? '已更新' + label : '已保存'}`;
      const index = filteredQuestions.findIndex(item => String(item.id) === String(qid));
      const quickLook = document.getElementById('quickLookModal');
      const quickLookOpen = quickLook && !quickLook.classList.contains('hidden');
      if (index === -1) {
        if (quickLookOpen) closeQuickLookModal();
        showToast(`${message}（${q.questionType}）`, 'success', {
          label: '查看此题',
          run: () => openSavedEaglePreview(q, fields)
        });
        return true;
      }

      if (recentEagleSave) recentEagleSave.clear();
      const list = document.getElementById('questionListContainer');
      const clear = () => {
        list?.querySelectorAll('.eagle-recent-edit').forEach(el => el.classList.remove('eagle-recent-edit'));
        document.getElementById('quickLookModal')?.querySelectorAll('.eagle-recent-edit')
          .forEach(el => el.classList.remove('eagle-recent-edit'));
        recentEagleSave = null;
      };
      recentEagleSave = { qid: String(qid), fields, clear };
      clearTimeout(recentEagleSaveTimer);
      recentEagleSaveTimer = setTimeout(clear, 6500);

      if (['answer', 'analysis', 'solution_figures'].some(key => Object.hasOwn(fields, key))) {
        expandedAnalysisQuestionIds.add(q.id);
        eagleVirtualList.refreshSingleQuestion(q.id);
      }
      eagleVirtualList.scrollToQuestionId(qid);
      const card = document.getElementById(`qcard_${qid}`);
      if (card) {
        focusQuestion(q.id, { trackRecent: false });
        const mark = paintEagleSavedFields(card, fields);
        if (list && mark.getBoundingClientRect().bottom > list.getBoundingClientRect().bottom) {
          alignQuestionCard(mark);
        }
      }

      if (quickLookOpen) {
        quickLookQuestionIndex = index;
        renderQuickLookModal();
        paintEagleSavedFields(quickLook, fields);
      } else if (!card || currentViewMode !== 'card') {
        openSavedEaglePreview(q, fields);
      } else {
        card.tabIndex = -1;
        card.focus({ preventScroll: true });
      }
      showToast(message, 'success');
      return true;
    }

    function applyUnifiedSaveToEagle(item, solution, meta = {}) {
      const oldId = String(meta.previousId || item?.id || '');
      const newPub = meta.publication || null;
      const targetQid = String(newPub?.id || item?.id || oldId);
      const matches = (card) => [oldId, targetQid].includes(String(card.id));
      const q = questionsData.find(matches) || serverSearchItems.find(matches);
      if (!q) return;

      if (targetQid && oldId && targetQid !== oldId) {
        migrateQuestionIdAfterEdit(q, oldId, targetQid, newPub);
      }

      if (meta.questionChanged) {
        const pubContent = newPub?.content || item?.content || {};
        const nextType = newPub?.question_type || item?.question_type || q.questionTypeCode || 'free_response';
        const nextStem = pubContent.stem ?? q.rawStem ?? '';
        const nextOpts = (pubContent.options && typeof pubContent.options === 'object') ? pubContent.options : (q.rawOptions || {});
        const nextFigs = Array.isArray(pubContent.figures) ? pubContent.figures : (q.figures || q.rawFigures || []);
        const nextQImgs = Array.isArray(pubContent.question_images) ? pubContent.question_images : (q.questionImages || []);
        const nextSourceImg = pubContent.body_mode === 'source_image' || (nextQImgs.length > 0 && !String(nextStem).trim());

        q.isSourceImage = nextSourceImg;
        q.questionImages = nextQImgs;
        q.rawStem = nextStem;
        q.rawOptions = nextOpts;
        q.rawFigures = nextFigs;
        q.figures = nextFigs;
        if (typeof clearLocalFigureLayoutOverridesForQuestion === 'function') {
          clearLocalFigureLayoutOverridesForQuestion(q);
        }
        q.questionTypeCode = nextType;
        q.questionType = LIBRARY_TYPE_NAMES[nextType] || '题型未定';
        if (newPub?.score != null || item?.score != null) {
          q.score = Number(newPub?.score ?? item?.score);
        }
        q.content = buildEagleCardContentHtml(q, nextStem, nextOpts, nextFigs, nextQImgs);
        q.solutionNeedsReview = Boolean(newPub?.solution_needs_review ?? item?.solution_needs_review);
        if (q.solutionNeedsReview && targetQid !== oldId) q.savedSolution = null;
      }
      serverSearchItems = serverSearchItems.map(card => matches(card) ? q : card);

      if (solution) {
        q.savedSolution = solution;
        const solHasFigs = Boolean(Array.isArray(solution.figures) && solution.figures.length);
        q.hasAnswer = Boolean(solution.answer || solution.analysis || solHasFigs || q.rawAnswer);
        q.hasAnalysis = Boolean(solution.analysis || solHasFigs || q.rawAnalysis);
        q.solutionNeedsReview = false;
      }

      if (typeof eagleVirtualList.invalidateQuestion === 'function') {
        if (oldId && oldId !== targetQid) eagleVirtualList.invalidateQuestion(oldId);
        eagleVirtualList.invalidateQuestion(targetQid);
      }
      if (!eagleVirtualList.refreshSingleQuestion(targetQid)) {
        const cardEl = document.getElementById(`qcard_${targetQid}`);
        if (cardEl) {
          cardEl.outerHTML = currentViewMode === 'card'
            ? renderSingleQuestionCardHtml(q)
            : renderCompactQuestionRowHtml(q);
          const newCard = document.getElementById(`qcard_${targetQid}`);
          if (newCard) triggerKaTeX(newCard);
        }
      }
      renderUnifiedSaveList();
      if (currentActiveQuestionId === targetQid && typeof renderRightInspector === 'function') {
        renderRightInspector();
      }
      if (typeof renderQuickLookModal === 'function' && window.quickLookQuestionId
        && String(window.quickLookQuestionId) === targetQid) {
        renderQuickLookModal();
      }
      if (!solution && !meta.solutionPending && typeof refreshQuestionSolution === 'function') {
        refreshQuestionSolution(q).then(() => {
          if (String(q.id) !== targetQid) return;
          renderUnifiedSaveList();
          if (currentActiveQuestionId === targetQid && typeof renderRightInspector === 'function') {
            renderRightInspector();
          }
        }).catch(() => {});
      }
    }

