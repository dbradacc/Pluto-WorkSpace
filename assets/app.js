// Pluto WorkSpace - Task Management v1.2.0
(() => {
  const TASK_RENDER_BATCH_SIZE = 50;

  function createEmptyMetrics() {
    return {
      total: 0,
      upcoming: 0,
      overdue: 0,
      completed: 0,
      mine: 0,
      collaborativeTasks: 0,
      sharedTasks: 0,
      collaboratorCount: 0,
    };
  }

  function getNow() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  const state = {
    mode: 'login',
    user: null,
    tasks: [],
    filter: 'ALL',
    dateFilter: null,
    eventsConnected: false,
    eventSource: null,
    metrics: createEmptyMetrics(),
  };

  let pendingTaskRenderId = null;

  const authShell = document.getElementById('auth-shell');
  const authTitle = document.getElementById('auth-title');
  const authSubtitle = document.getElementById('auth-subtitle');
  const authForm = document.getElementById('auth-form');
  const authMessage = document.getElementById('auth-message');
  const authSwitchText = document.getElementById('auth-switch-text');
  const toggleAuth = document.getElementById('toggle-auth');
  const dashboard = document.getElementById('dashboard');
  const createTaskForm = document.getElementById('create-task-form');
  const createMessage = document.getElementById('create-message');
  const taskList = document.getElementById('task-list');
  const focusList = document.getElementById('focus-list');
  const calendarGrid = document.getElementById('calendar-grid');
  const calendarMonth = document.getElementById('calendar-month');
  const clockDisplay = document.getElementById('clock-display');
  const clockDate = document.getElementById('clock-date');
  const clockTimeInline = document.getElementById('clock-time');
  const timezonePill = document.getElementById('timezone-pill');
  const userChip = document.getElementById('user-chip');
  const userName = document.getElementById('user-name');
  const logoutBtn = document.getElementById('logout-btn');
  const summaryGrid = document.getElementById('summary-grid');
  const filterBar = document.getElementById('filter-bar');
  const viewMenu = document.querySelector('.dropdown-menu');
  const viewMenuButton = document.getElementById('view-menu-btn');
  const logButton = document.getElementById('log-btn');
  const logModal = document.getElementById('log-modal');
  const logOutput = document.getElementById('log-output');
  const closeLog = document.getElementById('close-log');
  const logBackdrop = logModal?.querySelector('[data-close-modal]');
  
  /* Weather elements */
const weatherPanel    = document.getElementById('weather-panel');
const weatherTemp     = document.getElementById('weather-temp');
const weatherLocation = document.getElementById('weather-location');
const weatherDesc     = document.getElementById('weather-desc');
const weatherWind     = document.getElementById('weather-wind');
const weatherHum      = document.getElementById('weather-hum');
const weatherTime     = document.getElementById('weather-time');


  if (logButton) logButton.classList.add('hidden');
  if (logModal) logModal.setAttribute('aria-hidden', 'true');

  async function requestJSON(url, options = {}) {
    const init = { credentials: 'same-origin', ...options };
    init.headers = {
      Accept: 'application/json',
      ...(options.headers || {}),
    };
    if (init.body && !Object.keys(init.headers).some((key) => key.toLowerCase() === 'content-type')) {
      init.headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(url, init);
    const text = await res.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (parseErr) {
        if (res.ok) {
          console.warn('Unexpected non-JSON response', { url, text: text.slice(0, 200) });
        }
      }
    }

    if (!res.ok) {
      const message = (data && data.error) || (text && text.trim()) || `Request failed with status ${res.status}`;
      const error = new Error(message);
      error.status = res.status;
      error.payload = data;
      error.responseText = text;
      throw error;
    }

    return data || {};
  }

  function showLogModal() {
    if (!logModal) return;
    logModal.classList.remove('hidden');
    logModal.setAttribute('aria-hidden', 'false');
  }

  function hideLogModal() {
    if (!logModal) return;
    logModal.classList.add('hidden');
    logModal.setAttribute('aria-hidden', 'true');
  }

  const closeLogModal = () => {
    hideLogModal();
    logButton?.focus({ preventScroll: true });
  };

  if (logButton && logModal && logOutput) {
    logButton.addEventListener('click', async () => {
      logOutput.textContent = 'Loadingâ€¦';
      showLogModal();
      logButton.disabled = true;
      try {
        const data = await requestJSON('/api/system/error-log');
        const lines = Array.isArray(data.lines) ? data.lines : [];
        logOutput.textContent = lines.length ? lines.join('\n') : 'No errors logged. ðŸŽ‰';
        setTimeout(() => logOutput.focus({ preventScroll: false }), 10);
      } catch (err) {
        logOutput.textContent = err.message;
      } finally {
        window.PlutoMotion?.refresh?.(logModal);
        logButton.disabled = false;
      }
    });
  }

  closeLog?.addEventListener('click', closeLogModal);
  logBackdrop?.addEventListener('click', closeLogModal);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && logModal && !logModal.classList.contains('hidden')) {
      closeLogModal();
    }
  });

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pluralize(count, singular, plural = `${singular}s`) {
    return `${count} ${count === 1 ? singular : plural}`;
  }

  function formatDateInput(iso) {
    return iso ? iso.slice(0, 10) : '';
  }

  function formatHumanDate(iso) {
    if (!iso) return 'No due date';
    const date = new Date(iso);
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'Europe/Bucharest',
    }).format(date);
  }

  function formatTimeDistance(iso) {
    if (!iso) return 'Whenever inspiration strikes';
    const now = new Date();
    const target = new Date(iso);
    const diff = target.getTime() - now.getTime();
    const days = Math.round(diff / (1000 * 60 * 60 * 24));
    if (Number.isNaN(days)) return 'No due date';
    if (diff < 0) return `Overdue by ${Math.abs(days)} day${Math.abs(days) === 1 ? '' : 's'}`;
    if (days === 0) return 'Due today';
    if (days === 1) return 'Due tomorrow';
    if (days < 7) return `Due in ${days} days`;
    return `Due ${formatHumanDate(iso)}`;
  }

  function badgeClass(status) {
    if (status === 'OVERDUE') return 'status-badge status-OVERDUE';
    if (status === 'COMPLETED') return 'status-badge status-COMPLETED';
    if (status === 'CANCELED') return 'status-badge status-CANCELED';
    return 'status-badge status-UPCOMING';
  }

  // Cache for clock values to avoid unnecessary DOM updates
  const clockCache = {
    bucharestTime: '',
    timezoneHTML: ''
  };

  function updateClock() {
    // Skip if page is not visible (tab is inactive)
    if (document.hidden) return;
    
    const now = new Date();
    
    // Define timezones to display
    const timezones = [
      { name: 'Bucharest', zone: 'Europe/Bucharest', emoji: '🇷🇴' },
      { name: 'London', zone: 'Europe/London', emoji: '🇬🇧' },
      { name: 'New York', zone: 'America/New_York', emoji: '🇺🇸' }
    ];
    
    // Get Bucharest time for the header pill (keep existing functionality)
    const bucharestTime = now.toLocaleTimeString('en-GB', {
      timeZone: 'Europe/Bucharest',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    
    // Only update if time has changed
    if (bucharestTime !== clockCache.bucharestTime) {
      clockCache.bucharestTime = bucharestTime;
      
      // Update header elements if they exist
      if (clockTimeInline) clockTimeInline.textContent = bucharestTime;
      if (timezonePill) {
        const tzName = new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Europe/Bucharest',
          timeZoneName: 'short',
        }).formatToParts(now).find((part) => part.type === 'timeZoneName')?.value || 'GMT+02';
        timezonePill.textContent = `Europe/Bucharest · ${tzName}`;
      }
      
      // Build multi-timezone display
      let timezoneHTML = '';
      timezones.forEach((tz) => {
        const time = now.toLocaleTimeString('en-GB', {
          timeZone: tz.zone,
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
        
        timezoneHTML += `
          <div class="timezone-item">
            <div class="timezone-name">${tz.emoji} ${tz.name}</div>
            <div class="timezone-time">${time}</div>
          </div>
        `;
      });
      
      // Only update if content has changed
      if (timezoneHTML !== clockCache.timezoneHTML) {
        clockCache.timezoneHTML = timezoneHTML;
        
        // Update the clock panel content
        if (clockDisplay && clockDate) {
          const clockPanel = clockDisplay.closest('.panel');
          if (clockPanel && !clockPanel.classList.contains('world-clock-initialized')) {
            clockPanel.classList.add('world-clock-initialized');
            const h3 = clockPanel.querySelector('h3');
            if (h3) h3.textContent = 'World Clock';
            
            // Replace content structure
            clockDisplay.className = 'world-clock-grid';
            clockDisplay.innerHTML = timezoneHTML;
            if (clockDate) clockDate.style.display = 'none';
          } else if (clockDisplay.classList.contains('world-clock-grid')) {
            clockDisplay.innerHTML = timezoneHTML;
          }
        }
      }
    }
  }

  function getTasksByDate() {
    const tasksByDate = new Map();
    if (!state.tasks || !Array.isArray(state.tasks)) return tasksByDate;
    
    state.tasks.forEach((task) => {
      if (!task.dueAt || task.status === 'CANCELED') return; // Include completed tasks
      const dueDate = new Date(task.dueAt);
      const dateKey = `${dueDate.getFullYear()}-${String(dueDate.getMonth() + 1).padStart(2, '0')}-${String(dueDate.getDate()).padStart(2, '0')}`;
      if (!tasksByDate.has(dateKey)) {
        tasksByDate.set(dateKey, []);
      }
      tasksByDate.get(dateKey).push(task);
    });
    return tasksByDate;
  }

  function generateCalendar(baseDate = new Date()) {
    const tzDate = new Date(baseDate.toLocaleString('en-US', { timeZone: 'Europe/Bucharest' }));
    const year = tzDate.getFullYear();
    const month = tzDate.getMonth();
    calendarMonth.textContent = new Intl.DateTimeFormat('en-GB', {
      month: 'long',
      year: 'numeric',
      timeZone: 'Europe/Bucharest',
    }).format(tzDate);

    const firstOfMonth = new Date(Date.UTC(year, month, 1));
    const startDay = (firstOfMonth.getUTCDay() + 6) % 7; // Monday first
    const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const previousMonthDays = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const today = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Bucharest' }));
    const tasksByDate = getTasksByDate();

    const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const fragments = [];
    names.forEach((name) => {
      fragments.push(`<span class="dow">${name}</span>`);
    });

    for (let i = 0; i < 42; i += 1) {
      if (i < startDay) {
        const day = previousMonthDays - startDay + i + 1;
        fragments.push(`<span class="muted">${day}</span>`);
        continue;
      }
      if (i >= startDay + daysInMonth) {
        const day = i - (startDay + daysInMonth) + 1;
        fragments.push(`<span class="muted">${day}</span>`);
        continue;
      }
      const day = i - startDay + 1;
      const cellDate = new Date(Date.UTC(year, month, day));
      const isToday = cellDate.getUTCFullYear() === today.getFullYear()
        && cellDate.getUTCMonth() === today.getMonth()
        && cellDate.getUTCDate() === today.getDate();
      
      // Check if this date has tasks
      const dateKey = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      const dateTasks = tasksByDate.get(dateKey) || [];
      const hasTasks = dateTasks.length > 0;
      const hasCompleted = hasTasks && dateTasks.some(t => t.status === 'COMPLETED');
      const hasOverdue = hasTasks && dateTasks.some(t => t.computedStatus === 'OVERDUE');
      const hasUpcoming = hasTasks && dateTasks.some(t => t.status !== 'COMPLETED' && t.computedStatus !== 'OVERDUE');
      
      const dateStr = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      let classes = 'day';
      if (isToday) classes += ' today';
      if (hasTasks) {
        classes += ' has-tasks';
        // Priority: overdue > upcoming > completed
        if (hasOverdue) classes += ' overdue';
        else if (hasUpcoming) classes += ' upcoming';
        else if (hasCompleted) classes += ' completed';
      }
      
      fragments.push(`<button type="button" class="${classes}" data-date="${dateStr}" ${hasTasks ? `title="${dateTasks.length} task${dateTasks.length > 1 ? 's' : ''}"` : ''}>${day}</button>`);
    }

    calendarGrid.innerHTML = fragments.join('');
    
    // Add click handlers to date buttons
    calendarGrid.querySelectorAll('button.day').forEach((btn) => {
      btn.addEventListener('click', () => {
        const date = btn.getAttribute('data-date');
        if (date) {
          // Filter tasks by this date
          filterTasksByDate(date);
        }
      });
    });
  }

  function filterTasksByDate(dateStr) {
    // Set a custom filter state for date filtering
    state.dateFilter = dateStr;
    renderTasks();
    
    // Scroll to task list
    const taskListSection = document.querySelector('#task-list')?.closest('section');
    if (taskListSection) {
      taskListSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function setAuthMode(mode) {
    state.mode = mode;
    authMessage.textContent = '';
    if (mode === 'signup') {
      authTitle.textContent = 'Create your Pluto WorkSpace';
      authSubtitle.textContent = 'Pick a username and password to unlock the collaborative dashboard.';
      authSwitchText.textContent = 'Already have access?';
      toggleAuth.textContent = 'Sign in';
      authForm.querySelector('button[type="submit"]').textContent = 'Create account';
    } else {
      authTitle.textContent = 'Welcome back to Pluto WorkSpace';
      authSubtitle.textContent = 'Sign in with your credentials to continue orchestrating your day.';
      authSwitchText.textContent = 'Need an account?';
      toggleAuth.textContent = 'Create one';
      authForm.querySelector('button[type="submit"]').textContent = 'Continue';
    }
  }

  toggleAuth.addEventListener('click', () => {
    setAuthMode(state.mode === 'login' ? 'signup' : 'login');
  });

  // Auth form submit handler - CRITICAL: Do not modify
  if (authForm) {
    authForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      authMessage.textContent = '';
      const formData = new FormData(authForm);
      const payload = Object.fromEntries(formData.entries());
      payload.username = String(payload.username || '').trim();
      payload.password = String(payload.password || '');
      try {
        const endpoint = state.mode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
        const data = await requestJSON(endpoint, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        state.user = data.user;
        updateMetrics();
        authShell.classList.add('hidden');
        dashboard.classList.remove('hidden');
        userName.textContent = state.user.username;
        userChip.classList.remove('hidden');
        logButton?.classList.remove('hidden');
        loadTasks();
        connectEvents();
        initWeather();
        window.PlutoMotion?.refresh(document.body);
      } catch (err) {
        authMessage.textContent = err.message;
      }
    });
  } else {
    console.error('Auth form not found - check HTML structure');
  }

  logoutBtn.addEventListener('click', async () => {
    try {
      await requestJSON('/api/auth/logout', { method: 'POST' });
    } catch (err) {
      console.warn('Logout failed', err);
    }
    state.user = null;
    state.tasks = [];
    state.metrics = createEmptyMetrics();
    state.filter = 'ALL';
    state.eventsConnected = false;
    if (state.eventSource) {
      state.eventSource.close();
      state.eventSource = null;
    }
    dashboard.classList.add('hidden');
    authShell.classList.remove('hidden');
    userChip.classList.add('hidden');
    logButton?.classList.add('hidden');
    hideLogModal();
    taskList.innerHTML = '';
    summaryGrid.innerHTML = '';
    focusList.innerHTML = '';
    window.PlutoMotion?.refresh(document.body);
  });

  // Create task form handler
  if (createTaskForm) {
    createTaskForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      event.stopPropagation();
      createMessage.textContent = '';
      const formData = new FormData(createTaskForm);
      const payload = Object.fromEntries(formData.entries());
      payload.title = String(payload.title || '').trim();
      payload.description = String(payload.description || '').trim();
      if (!payload.title) {
        createMessage.textContent = 'Title is required.';
        return;
      }
      if (payload.dueAt && !/^\d{4}-\d{2}-\d{2}$/.test(payload.dueAt)) {
        createMessage.textContent = 'Please use YYYY-MM-DD format for the due date.';
        return;
      }
      try {
        const data = await requestJSON('/api/tasks', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        createTaskForm.reset();
        state.tasks = data.tasks;
        updateMetrics();
        renderSummary();
        renderFilter();
        renderTasks();
        renderFocus();
        generateCalendar(); // Regenerate calendar to show task highlights
        // No need to call PlutoMotion.refresh - renderTasks handles it
      } catch (err) {
        createMessage.textContent = err.message;
      }
    });
  }

  function computeTaskMetrics(tasks, user) {
    if (!Array.isArray(tasks) || tasks.length === 0) {
      return createEmptyMetrics();
    }

    const metrics = createEmptyMetrics();
    metrics.total = tasks.length;
    const collaboratorSet = new Set();
    const userId = user?.id ?? null;

    tasks.forEach((task) => {
      if (!task) return;
      const status = task.computedStatus;
      if (status === 'UPCOMING' || status === 'OVERDUE') {
        metrics.upcoming += 1;
      }
      if (status === 'OVERDUE') {
        metrics.overdue += 1;
      }
      if (task.status === 'COMPLETED') {
        metrics.completed += 1;
      }

      const ownerId = task.owner?.id ?? null;
      const isMine = Boolean(userId && ownerId === userId);
      if (isMine) {
        metrics.mine += 1;
      }

      const collaborators = Array.isArray(task.collaborators) ? task.collaborators : [];
      let hasNonSelfCollaborator = false;
      collaborators.forEach((col) => {
        if (!col) return;
        if (!userId || col.id !== userId) {
          collaboratorSet.add(`${col.id}:${col.username}`);
          hasNonSelfCollaborator = true;
        }
      });

      const hasCollaborators = collaborators.length > 0;
      if (userId && (!isMine || hasNonSelfCollaborator)) {
        metrics.collaborativeTasks += 1;
      }
      if (hasCollaborators || (userId && !isMine)) {
        metrics.sharedTasks += 1;
      }
    });

    metrics.collaboratorCount = collaboratorSet.size;
    return metrics;
  }

  function updateMetrics() {
    state.metrics = computeTaskMetrics(state.tasks, state.user);
  }

  function getFilteredTasks() {
    if (!state.tasks.length) return [];
    let filtered = state.tasks;
    
    // Apply date filter first if set
    if (state.dateFilter) {
      filtered = filtered.filter((t) => {
        if (!t.dueAt) return false;
        const taskDate = new Date(t.dueAt);
        const filterDate = new Date(state.dateFilter + 'T00:00:00');
        return taskDate.getFullYear() === filterDate.getFullYear() &&
               taskDate.getMonth() === filterDate.getMonth() &&
               taskDate.getDate() === filterDate.getDate();
      });
    }
    
    // Apply status filter
    switch (state.filter) {
      case 'UPCOMING':
        return filtered.filter((t) => t.computedStatus === 'UPCOMING' || t.computedStatus === 'OVERDUE');
      case 'COMPLETED':
        return filtered.filter((t) => t.status === 'COMPLETED');
      case 'MINE':
        return filtered.filter((t) => state.user && t.owner.id === state.user.id);
      case 'COLLAB':
        return filtered.filter((t) => {
          if (!state.user) return false;
          if (t.owner.id !== state.user.id) return true;
          return (t.collaborators || []).some((col) => col.id !== state.user.id);
        });
      default:
        return filtered;
    }
  }

  function renderFilter() {
    const counts = {
      ALL: state.metrics.total,
      UPCOMING: state.metrics.upcoming,
      COMPLETED: state.metrics.completed,
      MINE: state.metrics.mine,
      COLLAB: state.metrics.collaborativeTasks,
    };
    filterBar.querySelectorAll('.filter-chip').forEach((chip) => {
      const filter = chip.dataset.filter;
      const label = chip.dataset.label || chip.textContent;
      const value = counts[filter] ?? 0;
      chip.classList.toggle('active', state.filter === filter);
      chip.textContent = `${label} (${value})`;
    });
    if (viewMenuButton) {
      const activeLabel = filterBar.querySelector(`.filter-chip[data-filter="${state.filter}"]`);
      if (activeLabel) {
        const baseLabel = activeLabel.dataset.label || activeLabel.textContent;
        viewMenuButton.textContent = `${baseLabel} ▾`;
      }
    }
  }

  function renderFocus() {
    if (!focusList) return;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const nextWeek = new Date(today);
    nextWeek.setDate(nextWeek.getDate() + 7);

    // Get tasks due today or overdue
    let focusTasks = state.tasks.filter((task) => {
      if (task.status === 'COMPLETED' || task.status === 'CANCELED') return false;
      if (!task.dueAt) return false;
      const dueDate = new Date(task.dueAt);
      dueDate.setHours(0, 0, 0, 0);
      return dueDate.getTime() === today.getTime() || (dueDate.getTime() < today.getTime() && task.computedStatus === 'OVERDUE');
    });

    // If less than 3 tasks, add upcoming tasks from next 7 days
    if (focusTasks.length < 3) {
      const upcomingTasks = state.tasks.filter((task) => {
        if (task.status === 'COMPLETED' || task.status === 'CANCELED') return false;
        if (!task.dueAt) return false;
        const dueDate = new Date(task.dueAt);
        dueDate.setHours(0, 0, 0, 0);
        return dueDate.getTime() > today.getTime() && dueDate.getTime() <= nextWeek.getTime();
      }).sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
      
      focusTasks = [...focusTasks, ...upcomingTasks].slice(0, Math.max(3, focusTasks.length));
    } else {
      focusTasks = focusTasks.slice(0, 5);
    }

    if (focusTasks.length === 0) {
      focusList.innerHTML = '<div style="color:var(--text-soft);font-size:14px;">No upcoming tasks. You\'re all caught up! 🎉</div>';
      return;
    }

    focusList.innerHTML = focusTasks.map((task) => {
      const isOverdue = task.computedStatus === 'OVERDUE';
      const borderColor = isOverdue ? 'rgba(248,113,113,0.3)' : 'rgba(56,189,248,0.16)';
      const bgColor = isOverdue ? 'rgba(248,113,113,0.08)' : 'rgba(10,18,34,0.8)';
      
      return `
      <button type="button" class="focus-task-item" data-task-id="${task.id}" data-action="scroll-to-task" style="width:100%;text-align:left;padding:12px;background:${bgColor};border-radius:16px;border:1px solid ${borderColor};cursor:pointer;transition:all 0.2s ease;">
        <div style="font-weight:500;font-size:14px;margin-bottom:4px;color:${isOverdue ? '#f87171' : 'var(--text)'};">${escapeHtml(task.title)}</div>
        <div style="font-size:12px;color:var(--text-muted);">${formatTimeDistance(task.dueAt)}</div>
      </button>
    `;
    }).join('');

    // Add click handlers to focus items
    focusList.querySelectorAll('[data-action="scroll-to-task"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const taskId = btn.getAttribute('data-task-id');
        scrollToTask(taskId);
      });
    });
  }

  function scrollToTask(taskId) {
    // Find the task card in the DOM
    const taskCard = document.querySelector(`[data-task="${taskId}"]`);
    if (taskCard) {
      taskCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      // Add a highlight effect
      taskCard.style.boxShadow = '0 0 0 3px rgba(56, 189, 248, 0.5), 0 30px 70px rgba(56, 189, 248, 0.4)';
      taskCard.style.transform = 'scale(1.02)';
      setTimeout(() => {
        taskCard.style.boxShadow = '';
        taskCard.style.transform = '';
      }, 2000);
    }
  }

  function renderSummary() {
    if (!summaryGrid) return;
    const total = state.metrics.total;
    const active = state.metrics.upcoming;
    const overdue = state.metrics.overdue;
    const completed = state.metrics.completed;
    const sharedTasks = state.metrics.sharedTasks;
    const collaboratorCount = state.metrics.collaboratorCount;

    summaryGrid.innerHTML = `
      <div class="summary-row">
        <div>Total tasks<br><small>Across all statuses</small></div>
        <strong>${total}</strong>
      </div>
      <div class="summary-row">
        <div>Active tasks<br><small>${overdue > 0 ? `${overdue} overdue` : 'Upcoming & in progress'}</small></div>
        <strong>${active}</strong>
      </div>
      <div class="summary-row">
        <div>Completed<br><small>Finished items</small></div>
        <strong>${completed}</strong>
      </div>
      <div class="summary-row">
        <div>Shared tasks<br><small>${collaboratorCount ? pluralize(collaboratorCount, 'teammate') : 'Invite teammates to help'}</small></div>
        <strong>${sharedTasks}</strong>
      </div>
    `;
  }

  function getTaskMarkup(task) {
    const dueInput = formatDateInput(task.dueAt);
    const isOwner = state.user && state.user.id === task.owner.id;
    const noteCount = (task.notes || []).length;
    const collabCount = (task.collaborators || []).length;
    
    return `
      <article class="panel task-widget" data-task="${task.id}" data-animate>
        <div class="task-widget-header">
          <div class="task-widget-main">
            <h3 class="task-widget-title">${escapeHtml(task.title)}</h3>
            <div class="task-widget-meta">
              <span class="${badgeClass(task.computedStatus)}">${task.computedStatus}</span>
              ${task.dueAt ? `<span class="task-due-date">${formatTimeDistance(task.dueAt)}</span>` : ''}
            </div>
          </div>
          <div class="dropdown task-menu" data-auto-bind>
            <button type="button" class="task-menu-btn" aria-label="Task options">⋯</button>
            <div class="dropdown-menu">
              <button type="button" data-action="view-details" data-task="${task.id}">
                📋 View Details
              </button>
              <button type="button" data-action="view-notes" data-task="${task.id}">
                📝 Notes ${noteCount > 0 ? `(${noteCount})` : ''}
              </button>
              ${isOwner ? `<button type="button" data-action="manage-collabs" data-task="${task.id}">
                👥 Collaborators ${collabCount > 0 ? `(${collabCount})` : ''}
              </button>` : ''}
              <button type="button" data-action="edit-task" data-task="${task.id}">
                ✏️ Edit Task
              </button>
              ${isOwner ? `<button type="button" data-action="delete" data-task="${task.id}" style="color: var(--danger);">
                🗑️ Delete
              </button>` : ''}
            </div>
          </div>
        </div>

        <!-- Details Modal Content (Hidden) -->
        <div class="task-details-panel hidden" data-panel="details-${task.id}">
          <div class="task-details-content">
            <div class="detail-row">
              <span class="detail-label">Owner</span>
              <span class="detail-value">${escapeHtml(task.owner.username)}</span>
            </div>
            ${task.description ? `<div class="detail-row">
              <span class="detail-label">Description</span>
              <span class="detail-value">${escapeHtml(task.description)}</span>
            </div>` : ''}
            ${task.dueAt ? `<div class="detail-row">
              <span class="detail-label">Due Date</span>
              <span class="detail-value">${formatHumanDate(task.dueAt)}</span>
            </div>` : ''}
            ${collabCount > 0 ? `<div class="detail-row">
              <span class="detail-label">Collaborators</span>
              <span class="detail-value">${collabCount} ${collabCount === 1 ? 'person' : 'people'}</span>
            </div>` : ''}
          </div>
          <button type="button" class="ghost" data-action="close-panel" data-task="${task.id}">Close</button>
        </div>

        <!-- Notes Panel (Hidden) -->
        <div class="task-notes-panel hidden" data-panel="notes-${task.id}">
          <div class="notes-list-compact">
            ${(task.notes || []).map((note) => `
              <div class="note-compact">
                <div class="note-text">${escapeHtml(note.body)}</div>
                <div class="note-meta">${escapeHtml(note.author.username)} · ${note.createdAt ? new Date(note.createdAt).toLocaleString('en-GB', { timeZone: 'Europe/Bucharest', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}</div>
              </div>
            `).join('') || '<p style="color:var(--text-muted);font-size:13px;">No notes yet</p>'}
          </div>
          <form class="note-form-compact" data-action="note" data-task="${task.id}">
            <textarea name="body" placeholder="Add a note..." required></textarea>
            <div style="display:flex;gap:8px;margin-top:8px;">
              <button type="submit" class="secondary">Add Note</button>
              <button type="button" class="ghost" data-action="close-panel" data-task="${task.id}">Close</button>
            </div>
          </form>
        </div>

        <!-- Collaborators Panel (Hidden) -->
        ${isOwner ? `<div class="task-collabs-panel hidden" data-panel="collabs-${task.id}">
          <div class="collabs-list-compact">
            ${(task.collaborators || []).map((col) => `
              <div class="collab-item">
                <span>${escapeHtml(col.username)}</span>
                <button type="button" data-action="remove-collab" data-user="${col.id}" data-task="${task.id}" class="collab-remove">✕</button>
              </div>
            `).join('') || '<p style="color:var(--text-muted);font-size:13px;">No collaborators yet</p>'}
          </div>
          <form class="inline-form" data-action="invite" data-task="${task.id}">
            <input type="text" name="username" placeholder="Username" required>
            <button type="submit" class="secondary">Invite</button>
          </form>
          <button type="button" class="ghost" data-action="close-panel" data-task="${task.id}" style="margin-top:8px;">Close</button>
        </div>` : ''}

        <!-- Edit Panel (Hidden) -->
        <form class="task-edit-panel hidden" data-panel="edit-${task.id}" data-action="update" data-task="${task.id}">
          <div class="edit-grid">
            <label>
              <span>Title</span>
              <input name="title" value="${escapeHtml(task.title)}" required>
            </label>
            <label>
              <span>Status</span>
              <select name="status">
                <option value="UPCOMING" ${task.status === 'UPCOMING' ? 'selected' : ''}>Upcoming</option>
                <option value="COMPLETED" ${task.status === 'COMPLETED' ? 'selected' : ''}>Completed</option>
                <option value="CANCELED" ${task.status === 'CANCELED' ? 'selected' : ''}>Canceled</option>
              </select>
            </label>
            <label>
              <span>Due Date</span>
              <input type="date" name="dueAt" value="${dueInput}">
            </label>
          </div>
          <label>
            <span>Description</span>
            <textarea name="description" rows="3">${task.description ? escapeHtml(task.description) : ''}</textarea>
          </label>
          <div class="message" data-role="update-message"></div>
          <div style="display:flex;gap:8px;margin-top:12px;">
            <button type="submit" class="secondary">Save Changes</button>
            <button type="button" class="ghost" data-action="close-panel" data-task="${task.id}">Cancel</button>
          </div>
        </form>
      </article>
    `;

  }

  function renderTasks() {
    if (pendingTaskRenderId) {
      cancelAnimationFrame(pendingTaskRenderId);
      pendingTaskRenderId = null;
    }

    const tasks = getFilteredTasks();
    const emptyMessage = tasks.length === 0
      ? (state.filter !== 'ALL'
        ? 'No tasks match this view yet — try another filter or create a new one.'
        : 'No tasks yet — add your first plan above.')
      : '';
    
    if (emptyMessage) {
      taskList.innerHTML = `<div class="empty-state">${emptyMessage}</div>`;
      return;
    }

    taskList.innerHTML = '';
    let index = 0;
    const total = tasks.length;
    let batchCount = 0;

    const appendBatch = () => {
      const startTime = getNow();
      let count = 0;
      let markup = '';

      while (index < total && count < TASK_RENDER_BATCH_SIZE) {
        markup += getTaskMarkup(tasks[index]);
        index += 1;
        count += 1;
        if (getNow() - startTime > 12) {
          break;
        }
      }

      if (markup) {
        taskList.insertAdjacentHTML('beforeend', markup);
        
        // Refresh animations only on final batch
        batchCount++;
      }

      if (index < total) {
        pendingTaskRenderId = requestAnimationFrame(appendBatch);
      } else {
        pendingTaskRenderId = null;
        // Bind dropdowns and refresh animations after render is complete
        // Use requestIdleCallback for non-critical work
        if (typeof requestIdleCallback === 'function') {
          requestIdleCallback(() => {
            window.PlutoMotion?.bindDropdowns?.();
            window.PlutoMotion?.refresh?.(taskList);
          }, { timeout: 1000 });
        } else {
          setTimeout(() => {
            window.PlutoMotion?.bindDropdowns?.();
            window.PlutoMotion?.refresh?.(taskList);
          }, 0);
        }
      }
    };

    appendBatch();
  }

  async function loadTasks() {
    try {
      const data = await requestJSON('/api/tasks');
      state.tasks = data.tasks || [];
      updateMetrics();
      renderSummary();
      renderFilter();
      renderTasks();
      renderFocus();
      generateCalendar(); // Regenerate calendar to show task highlights
    } catch (err) {
      if (err.status === 401) {
        dashboard.classList.add('hidden');
        authShell.classList.remove('hidden');
        userChip.classList.add('hidden');
        logButton?.classList.add('hidden');
        return;
      }
      console.error(err);
    }
  }

  // Track which panels are currently open to restore state after reload
  function captureOpenPanels() {
    const openPanels = [];
    document.querySelectorAll('.task-widget [data-panel]:not(.hidden)').forEach(panel => {
      const taskCard = panel.closest('[data-task]');
      if (taskCard) {
        const taskId = taskCard.getAttribute('data-task');
        const panelAttr = panel.getAttribute('data-panel');
        openPanels.push({ taskId, panel: panelAttr });
      }
    });
    return openPanels;
  }

  function restoreOpenPanels(openPanels) {
    if (!openPanels || openPanels.length === 0) return;
    setTimeout(() => {
      openPanels.forEach(({ taskId, panel }) => {
        const taskCard = document.querySelector(`[data-task="${taskId}"]`);
        if (taskCard) {
          const panelEl = taskCard.querySelector(`[data-panel="${panel}"]`);
          if (panelEl) {
            panelEl.classList.remove('hidden');
          }
        }
      });
    }, 100);
  }

  function closeAllTaskPanels() {
    document.querySelectorAll('.task-widget [data-panel]:not(.hidden)').forEach((panel) => {
      panel.classList.add('hidden');
    });
  }

  function connectEvents() {
    if (state.eventsConnected) return;
    state.eventsConnected = true;
    try {
      const source = new EventSource('/api/events');
      state.eventSource = source;
      source.onmessage = () => {
        // Capture which panels are open before reload
        const openPanels = captureOpenPanels();
        loadTasks().then(() => {
          // Restore open panels after reload
          restoreOpenPanels(openPanels);
        });
      };
      source.onerror = () => {
        source.close();
        state.eventsConnected = false;
        state.eventSource = null;
        setTimeout(connectEvents, 4000);
      };
    } catch (err) {
      console.error('Event stream unavailable', err);
    }
  }

  taskList.addEventListener('submit', async (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    const taskId = form.dataset.task;
    if (!taskId) return;
    event.preventDefault();
    const action = form.dataset.action;
    const messageEl = form.querySelector('[data-role="update-message"]');
    if (messageEl) messageEl.textContent = '';

    if (action === 'update') {
      const formData = new FormData(form);
      const payload = Object.fromEntries(formData.entries());
      
      // Show loading state
      const submitBtn = form.querySelector('button[type="submit"]');
      const originalText = submitBtn ? submitBtn.textContent : '';
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Saving...';
      }
      
      try {
        const data = await requestJSON(`/api/tasks/${taskId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        state.tasks = data.tasks;
        
        // Re-enable button
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = originalText;
        }
        
        // Update only the specific task in the DOM without re-rendering everything
        const taskCard = form.closest('[data-task]');
        if (taskCard) {
          // Remove any existing success toasts
          const existingToast = form.querySelector('.success-toast');
          if (existingToast) existingToast.remove();
          
          // Create and show success toast at the top of the form
          const successMsg = document.createElement('div');
          successMsg.className = 'success-toast';
          successMsg.innerHTML = '<strong>✓</strong> Changes saved successfully!';
          form.insertBefore(successMsg, form.firstChild);
          
          // Fade out and remove after 3 seconds
          setTimeout(() => {
            if (successMsg) {
              successMsg.style.opacity = '0';
              successMsg.style.transform = 'translateY(-10px)';
              setTimeout(() => successMsg.remove(), 300);
            }
          }, 3000);
          
          const updatedTask = data.tasks.find(t => String(t.id) === String(taskId));
          if (updatedTask) {
            // Update the title
            const titleEl = taskCard.querySelector('.task-widget-title');
            if (titleEl) titleEl.textContent = updatedTask.title;
            
            // Update the status badge
            const badgeEl = taskCard.querySelector('.status-badge');
            if (badgeEl) {
              badgeEl.className = badgeClass(updatedTask.computedStatus);
              badgeEl.textContent = updatedTask.computedStatus;
            }
            
            // Update the due date
            const dueDateEl = taskCard.querySelector('.task-due-date');
            if (dueDateEl && updatedTask.dueAt) {
              dueDateEl.textContent = formatTimeDistance(updatedTask.dueAt);
            } else if (dueDateEl && !updatedTask.dueAt) {
              dueDateEl.remove();
            } else if (!dueDateEl && updatedTask.dueAt) {
              // Add due date if it didn't exist before
              const metaEl = taskCard.querySelector('.task-widget-meta');
              if (metaEl) {
                const dateSpan = document.createElement('span');
                dateSpan.className = 'task-due-date';
                dateSpan.textContent = formatTimeDistance(updatedTask.dueAt);
                metaEl.appendChild(dateSpan);
              }
            }
          }
        }
        
        // Update metrics and other displays in background (non-blocking)
        updateMetrics();
        renderSummary();
        renderFilter();
        renderFocus();
        generateCalendar();
      } catch (err) {
        // Re-enable button on error
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = originalText;
        }
        
        // Show error message
        if (messageEl) {
          messageEl.textContent = err.message;
          messageEl.style.color = 'var(--danger)';
          messageEl.style.background = 'rgba(248, 113, 113, 0.15)';
          messageEl.style.borderColor = 'rgba(248, 113, 113, 0.3)';
          messageEl.style.display = 'block';
        } else {
          // If no message element, create error toast
          const taskCard = form.closest('[data-task]');
          if (taskCard) {
            const errorMsg = document.createElement('div');
            errorMsg.className = 'error-toast';
            errorMsg.innerHTML = `<strong>✕</strong> ${err.message}`;
            form.insertBefore(errorMsg, form.firstChild);
            setTimeout(() => errorMsg.remove(), 4000);
          }
        }
      }
      return;
    }

    if (action === 'invite') {
      const formData = new FormData(form);
      const payload = Object.fromEntries(formData.entries());
      
      // Show loading state
      const submitBtn = form.querySelector('button[type="submit"]');
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Inviting...';
      }
      
      try {
        const data = await requestJSON(`/api/tasks/${taskId}/collaborators`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        state.tasks = data.tasks || state.tasks;
        form.reset();
        
        // Re-enable button
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Invite';
        }
        
        // Update metrics in background
        updateMetrics();
        renderSummary();
        renderFilter();
        
        // Show success and update panel content
        const taskCard = form.closest('[data-task]');
        if (taskCard) {
          const panel = taskCard.querySelector('.task-collabs-panel');
          if (panel) {
            // Remove existing toasts
            const existingToast = panel.querySelector('.success-toast');
            if (existingToast) existingToast.remove();
            
            // Create temporary success message
            const successMsg = document.createElement('div');
            successMsg.className = 'success-toast';
            successMsg.innerHTML = '<strong>✓</strong> Collaborator invited successfully!';
            panel.insertBefore(successMsg, panel.firstChild);
            
            setTimeout(() => {
              if (successMsg) {
                successMsg.style.opacity = '0';
                successMsg.style.transform = 'translateY(-10px)';
                setTimeout(() => successMsg.remove(), 300);
              }
            }, 2500);
            
            // Update collaborator list and count immediately
            const updatedTask = state.tasks.find(t => String(t.id) === String(taskId));
            if (updatedTask) {
              const collabCount = (updatedTask.collaborators || []).length;
              const menuButton = taskCard.querySelector('[data-action="manage-collabs"]');
              if (menuButton) {
                menuButton.innerHTML = `👥 Collaborators ${collabCount > 0 ? `(${collabCount})` : ''}`;
              }
              
              // Update collaborators list display
              const collabsList = panel.querySelector('.collabs-list-compact');
              if (collabsList) {
                const collabsHTML = (updatedTask.collaborators || []).map((col) => `
                  <div class="collab-item">
                    <span>${escapeHtml(col.username)}</span>
                    <button type="button" data-action="remove-collab" data-user="${col.id}" data-task="${taskId}" class="collab-remove">✕</button>
                  </div>
                `).join('') || '<p style="color:var(--text-muted);font-size:13px;">No collaborators yet</p>';
                collabsList.innerHTML = collabsHTML;
              }
            }
          }
        }
      } catch (err) {
        // Re-enable button on error
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Invite';
        }
        
        if (messageEl) {
          messageEl.textContent = err.message;
        } else {
          const taskCard = form.closest('[data-task]');
          if (taskCard) {
            const panel = taskCard.querySelector('.task-collabs-panel');
            if (panel) {
              const errorMsg = document.createElement('div');
              errorMsg.className = 'error-toast';
              errorMsg.innerHTML = `<strong>✕</strong> ${err.message}`;
              panel.insertBefore(errorMsg, panel.firstChild);
              setTimeout(() => errorMsg.remove(), 4000);
            }
          }
        }
      }
      return;
    }

    if (action === 'note') {
      const formData = new FormData(form);
      const payload = Object.fromEntries(formData.entries());
      
      // Show loading state
      const submitBtn = form.querySelector('button[type="submit"]');
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Adding...';
      }
      
      try {
        const data = await requestJSON(`/api/tasks/${taskId}/notes`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        state.tasks = data.tasks || state.tasks;
        form.reset();
        
        // Re-enable button
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Add Note';
        }
        
        // Update metrics in background
        updateMetrics();
        renderSummary();
        
        // Show success and update panel content
        const taskCard = form.closest('[data-task]');
        if (taskCard) {
          const panel = taskCard.querySelector('.task-notes-panel');
          if (panel) {
            // Remove existing toasts
            const existingToast = panel.querySelector('.success-toast');
            if (existingToast) existingToast.remove();
            
            // Create temporary success message
            const successMsg = document.createElement('div');
            successMsg.className = 'success-toast';
            successMsg.innerHTML = '<strong>✓</strong> Note added successfully!';
            panel.insertBefore(successMsg, panel.firstChild);
            
            setTimeout(() => {
              if (successMsg) {
                successMsg.style.opacity = '0';
                successMsg.style.transform = 'translateY(-10px)';
                setTimeout(() => successMsg.remove(), 300);
              }
            }, 2500);
            
            // Update note count and list immediately
            const updatedTask = state.tasks.find(t => String(t.id) === String(taskId));
            if (updatedTask) {
              const noteCount = (updatedTask.notes || []).length;
              const menuButton = taskCard.querySelector('[data-action="view-notes"]');
              if (menuButton) {
                menuButton.innerHTML = `📝 Notes ${noteCount > 0 ? `(${noteCount})` : ''}`;
              }
              
              // Update notes list display
              const notesList = panel.querySelector('.notes-list-compact');
              if (notesList && updatedTask.notes) {
                const notesHTML = updatedTask.notes.map((note) => `
                  <div class="note-compact">
                    <div class="note-text">${escapeHtml(note.body)}</div>
                    <div class="note-meta">${escapeHtml(note.author.username)} · ${note.createdAt ? new Date(note.createdAt).toLocaleString('en-GB', { timeZone: 'Europe/Bucharest', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}</div>
                  </div>
                `).join('');
                notesList.innerHTML = notesHTML || '<p style="color:var(--text-muted);font-size:13px;">No notes yet</p>';
              }
            }
          }
        }
      } catch (err) {
        // Re-enable button on error
        if (submitBtn) {
          submitBtn.disabled = false;
          submitBtn.textContent = 'Add Note';
        }
        
        if (messageEl) {
          messageEl.textContent = err.message;
        } else {
          const taskCard = form.closest('[data-task]');
          if (taskCard) {
            const errorMsg = document.createElement('div');
            errorMsg.className = 'error-toast';
            errorMsg.innerHTML = `<strong>✕</strong> ${err.message}`;
            form.insertBefore(errorMsg, form.firstChild);
            setTimeout(() => errorMsg.remove(), 4000);
          }
        }
      }
    }
  });

  // Use event delegation for all button clicks in task list
  if (taskList) {
    taskList.addEventListener('click', async (event) => {
      const cardClick = event.target.closest('.task-widget');
      const clickedButton = event.target.closest('button[data-action]');

      if (cardClick && !clickedButton && !event.target.closest('.dropdown') && !event.target.closest('[data-panel]')) {
        const notesPanel = cardClick.querySelector('.task-notes-panel');
        if (notesPanel) {
          const isHidden = notesPanel.classList.contains('hidden');
          closeAllTaskPanels();
          if (isHidden) {
            notesPanel.classList.remove('hidden');
          } else {
            notesPanel.classList.add('hidden');
          }
        }
        return;
      }

      // Find the button that was clicked
      let target = event.target;
      
      // If clicked element is not a button, find the closest button
      if (target.tagName !== 'BUTTON') {
        target = target.closest('button');
      }
      
      // If still no button found, try finding by data-action attribute
      if (!target || !target.hasAttribute('data-action')) {
        target = event.target.closest('button[data-action]');
      }
      
      if (!target || !target.hasAttribute('data-action')) return;
      
      const taskId = target.getAttribute('data-task');
      const action = target.getAttribute('data-action');
      
      // Only handle buttons with actions and task IDs
      if (!action || !taskId) return;
      
      // Prevent any default behavior for action buttons
      event.preventDefault();
      event.stopPropagation();
      
      // Panel toggle handlers
      if (action === 'view-details' || action === 'view-notes' || action === 'manage-collabs' || action === 'edit-task') {
        const taskCard = target.closest('article[data-task]');
        if (!taskCard) return;
        
        // Close the dropdown menu
        const dropdown = taskCard.querySelector('.dropdown');
        if (dropdown) {
          dropdown.classList.remove('open');
          taskCard.classList.remove('menu-open');
          taskCard.style.zIndex = '';
        }
        
        // Hide all panels first
        taskCard.querySelectorAll('[data-panel]').forEach(p => p.classList.add('hidden'));
        
        // Show the requested panel
        let panelName = '';
        if (action === 'view-details') panelName = `details-${taskId}`;
        else if (action === 'view-notes') panelName = `notes-${taskId}`;
        else if (action === 'manage-collabs') panelName = `collabs-${taskId}`;
        else if (action === 'edit-task') panelName = `edit-${taskId}`;
        
        const panel = taskCard.querySelector(`[data-panel="${panelName}"]`);
        if (panel) {
          panel.classList.remove('hidden');
        }
        
        return;
      }

      if (action === 'close-panel') {
        const taskCard = target.closest('article[data-task]');
        if (!taskCard) return;
        taskCard.querySelectorAll('[data-panel]').forEach(p => p.classList.add('hidden'));
        return;
      }

      if (action === 'delete') {
        if (!confirm('Remove this task?')) return;
        try {
          await requestJSON(`/api/tasks/${taskId}`, { method: 'DELETE' });
          state.tasks = state.tasks.filter((task) => String(task.id) !== String(taskId));
          updateMetrics();
          renderSummary();
          renderFilter();
          renderTasks();
          renderFocus();
          generateCalendar(); // Regenerate calendar to show task highlights
        } catch (err) {
          alert(err.message);
        }
        return;
      }

      if (action === 'remove-collab') {
        const userId = target.getAttribute('data-user');
        if (!userId) return;
        if (!confirm('Remove this collaborator?')) return;
        try {
          const data = await requestJSON(`/api/tasks/${taskId}/collaborators/${userId}`, { method: 'DELETE' });
          state.tasks = data.tasks || state.tasks;
          
          // Update metrics
          updateMetrics();
          renderSummary();
          renderFilter();
          
          // Show success message and update the panel
          const taskCard = target.closest('[data-task]');
          if (taskCard) {
            const panel = taskCard.querySelector('.task-collabs-panel');
            if (panel) {
              const successMsg = document.createElement('div');
              successMsg.className = 'success-toast';
              successMsg.textContent = '✓ Collaborator removed!';
              panel.insertBefore(successMsg, panel.firstChild);
              
              setTimeout(() => successMsg.remove(), 2500);
              
              // Update the collaborators list
              setTimeout(() => {
                const updatedTask = state.tasks.find(t => String(t.id) === String(taskId));
                if (updatedTask) {
                  const collabsList = panel.querySelector('.collabs-list-compact');
                  if (collabsList) {
                    const collabsHTML = (updatedTask.collaborators || []).map((col) => `
                      <div class="collab-item">
                        <span>${escapeHtml(col.username)}</span>
                        <button type="button" data-action="remove-collab" data-user="${col.id}" data-task="${taskId}" class="collab-remove">✕</button>
                      </div>
                    `).join('') || '<p style="color:var(--text-muted);font-size:13px;">No collaborators yet</p>';
                    collabsList.innerHTML = collabsHTML;
                  }
                  
                  // Update menu button count
                  const collabCount = (updatedTask.collaborators || []).length;
                  const menuButton = taskCard.querySelector('[data-action="manage-collabs"]');
                  if (menuButton) {
                    menuButton.innerHTML = `👥 Collaborators ${collabCount > 0 ? `(${collabCount})` : ''}`;
                  }
                }
              }, 100);
            }
          }
        } catch (err) {
          alert(err.message);
        }
      }
    });
  }

  filterBar.addEventListener('click', (event) => {
    const button = event.target.closest('.filter-chip');
    if (!button) return;
    const filter = button.dataset.filter;
    if (!filter || state.filter === filter) return;
    state.filter = filter;
    state.dateFilter = null; // Clear date filter when using status filters
    renderFilter();
    renderTasks();
    // No need to call PlutoMotion.refresh - renderTasks handles it
  });

  if (viewMenu) {
    viewMenu.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-filter]');
      if (!button) return;
      const filter = button.dataset.filter;
      if (!filter) return;
      state.filter = filter;
      state.dateFilter = null; // Clear date filter when using status filters
      renderFilter();
      renderTasks();
      // No need to call PlutoMotion.refresh - renderTasks handles it
    });
  }
  
  
  /* ---------------- Weather stack ---------------- */
/* ---------------- Weather stack ---------------- */
function getPosition() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve({ lat: 44.4268, lon: 26.1025 });
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
      ()    => resolve({ lat: 44.4268, lon: 26.1025 }),
      { enableHighAccuracy: false, maximumAge: 10 * 60 * 1000, timeout: 6000 }
    );
  });
}
function weatherLabel(code) {
  const map = {
    0:'Clear sky',1:'Mostly clear',2:'Partly cloudy',3:'Overcast',
    45:'Fog',48:'Rime fog',
    51:'Light drizzle',53:'Drizzle',55:'Heavy drizzle',
    56:'Freezing drizzle',57:'Freezing drizzle',
    61:'Light rain',63:'Rain',65:'Heavy rain',
    66:'Freezing rain',67:'Freezing rain',
    71:'Light snow',73:'Snow',75:'Heavy snow',77:'Snow grains',
    80:'Rain showers',81:'Rain showers',82:'Violent rain',
    85:'Snow showers',86:'Snow showers',
    95:'Thunderstorm',96:'Thunder w/ hail',97:'Thunder w/ hail',
    98:'Thunder w/ hail',99:'Thunder w/ hail',
  };
  return map[code] || 'Weather';
}
function effectForCode(code, isDay) {
  if ([95,96,97,98,99].includes(code)) return 'thunder';
  if ([61,63,65,80,81,82,51,53,55,56,57,66,67].includes(code)) return 'rain';
  if ([71,73,75,77,85,86].includes(code)) return 'snow';
  if ([45,48].includes(code)) return 'fog';
  if (code === 0 && isDay) return 'sunny';
  if (!isDay && [0,1,2,3].includes(code)) return 'stars';
  return 'clouds';
}
async function initWeather() {
  if (!weatherPanel) return;                    // if panel not in DOM, skip
  const animLayer = weatherPanel.querySelector('.weather-anim');
  const card = weatherPanel.querySelector('.weather-card');

  try {
    const { lat, lon } = await getPosition();

    // Use your server proxy (you already confirmed this returns JSON)
    const data = await requestJSON(`/api/weather?lat=${lat}&lon=${lon}`);
    const cw = data?.current_weather;
    if (!cw) throw new Error('No current weather');

    // humidity at current hour
  let humidity = null;
  if (data?.hourly?.time && data?.hourly?.relativehumidity_2m) {
  // match by hour only (YYYY-MM-DDTHH) since current_weather is at :15
  const hourKey = cw.time.slice(0, 13);
  const idx = data.hourly.time.findIndex(t => t.slice(0, 13) === hourKey);
  if (idx !== -1) humidity = data.hourly.relativehumidity_2m[idx];
  }


    // best-effort reverse geocode (optional)
    let label = `Lat ${lat.toFixed(2)}, Lon ${lon.toFixed(2)}`;
    try {
      const rev = await requestJSON(`/api/geocode/reverse?lat=${lat}&lon=${lon}`);
      const place = rev?.results?.[0];
      if (place) label = `${place.name}${place.admin1 ? ', ' + place.admin1 : ''}`;
    } catch {}

    // Update UI (these consts must NOT be null)
    weatherLocation.textContent = label;
    weatherTemp.textContent = `${Math.round(cw.temperature)}\u00B0C`;
    weatherDesc.textContent = weatherLabel(cw.weathercode);
    weatherWind.textContent = `${Math.round(cw.windspeed)} km/h`;
    weatherHum.textContent = humidity != null ? `${humidity}%` : '—';
    try {
      weatherTime.textContent = new Date(cw.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    } catch { weatherTime.textContent = '—'; }

    const effect = effectForCode(cw.weathercode, cw.is_day === 1);
    if (animLayer) animLayer.className = `weather-anim ${effect}`;
    if (card) card.classList.toggle('night', cw.is_day === 0);
  } catch (err) {
    console.warn('Weather unavailable', err);
    weatherLocation && (weatherLocation.textContent = 'Weather unavailable');
    weatherDesc && (weatherDesc.textContent = '—');
    const layer = weatherPanel.querySelector('.weather-anim');
    if (layer) layer.className = 'weather-anim clouds';
  }
}
/* ---------------- end weather ---------------- */

/* ---------------- end weather ---------------- */

  async function bootstrap() {
    try {
      const data = await requestJSON('/api/auth/me');
      if (data.user) {
        state.user = data.user;
        authShell.classList.add('hidden');
        dashboard.classList.remove('hidden');
        userName.textContent = state.user.username;
        userChip.classList.remove('hidden');
        logButton?.classList.remove('hidden');
        await loadTasks();
        connectEvents();
      }
    } catch (err) {
      if (err.status && err.status !== 401) {
        console.error('Unable to verify session', err);
      }
    } finally {
      window.PlutoMotion?.refresh(document.body);
    }
  }

  generateCalendar();
  updateClock();
  
  // Optimize clock updates - pause when tab is hidden
  let clockInterval = setInterval(updateClock, 1000);
  
  // Page Visibility API - pause expensive operations when tab is hidden
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      // Tab is hidden - pause clock updates
      if (clockInterval) {
        clearInterval(clockInterval);
        clockInterval = null;
      }
      // Pause CSS animations
      document.body.classList.add('tab-hidden');
    } else {
      // Tab is visible again - resume clock
      if (!clockInterval) {
        updateClock(); // Immediate update
        clockInterval = setInterval(updateClock, 1000);
      }
      // Resume CSS animations
      document.body.classList.remove('tab-hidden');
    }
  });
  
  setAuthMode('login');
  window.PlutoMotion?.bindDropdowns?.();
  bootstrap().finally(() => { initWeather(); });
})();