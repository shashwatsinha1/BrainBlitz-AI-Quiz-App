/* ─── QuizForge — Frontend Logic ─────────────────────────────────── */

// ── State ──────────────────────────────────────────────────────────
let questions    = [];
let currentQ     = 0;
let score        = 0;
let answered     = false;
let timerSecs    = 30;
let timerHandle  = null;
let streak       = 0;
let bestStreak   = 0;
let questionTimes = [];
let qStartTime   = 0;
let currentTopic = '';
let currentDiff  = 'medium';
let playerName   = '';

// pill state
const pillState = { 'q-count-group': '10', 'diff-group': 'medium', 'timer-group': '30' };

// leaderboard stored in Firebase, with localStorage fallback while Firebase is being configured
function getLocalLeaderboard() {
  try { return JSON.parse(localStorage.getItem('qf_leaderboard') || '[]'); }
  catch { return []; }
}
function saveLocalLeaderboard(lb) {
  localStorage.setItem('qf_leaderboard', JSON.stringify(lb));
}

async function getLeaderboard(tab = 'all', limit = 10) {
  try {
    const res = await fetch(`/api/leaderboard?tab=${encodeURIComponent(tab)}&limit=${limit}`);
    if (!res.ok) throw new Error('Firebase leaderboard unavailable');
    return await res.json();
  } catch {
    let entries = getLocalLeaderboard();

    if (tab === 'today') {
      const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
      entries = entries.filter(e => e.ts >= midnight.getTime());
    }

    entries.sort((a, b) => b.score - a.score);
    return { entries: entries.slice(0, limit), total: getLocalLeaderboard().length };
  }
}

// ── Init ───────────────────────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
  renderLeaderboard('all');
  updateTotalQuizzes();
});

// ── Scroll helpers ─────────────────────────────────────────────────
function scrollToSetup() {
  document.getElementById('setup-section').scrollIntoView({ behavior: 'smooth' });
}

// ── Pill selector ──────────────────────────────────────────────────
function selectPill(groupId, btn, val) {
  document.querySelectorAll(`#${groupId} .pill`).forEach(p => p.classList.remove('active'));
  btn.classList.add('active');
  pillState[groupId] = val;
}

// ── Topic chips ────────────────────────────────────────────────────
function setTopic(topic) {
  document.getElementById('topic-input').value = topic;
}

// ── Generate Quiz ──────────────────────────────────────────────────
async function generateQuiz() {
  const topic = document.getElementById('topic-input').value.trim();
  const errEl = document.getElementById('setup-error');

  if (!topic) {
    errEl.textContent = 'Please enter a topic first.';
    errEl.style.display = 'block';
    return;
  }
  errEl.style.display = 'none';

  const count      = parseInt(pillState['q-count-group']) || 10;
  const difficulty = pillState['diff-group'] || 'medium';
  timerSecs        = parseInt(pillState['timer-group']) || 0;
  playerName       = document.getElementById('player-name').value.trim() || 'Anonymous Champion';
  currentTopic     = topic;
  currentDiff      = difficulty;

  showLoading(true);

  try {
    const res = await fetch('/api/generate-quiz', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ topic, count, difficulty })
    });

    const data = await res.json();

    if (!res.ok) throw new Error(data.message || 'Server error');
    if (!data.questions?.length) throw new Error('No questions returned.');

    questions    = data.questions;
    currentQ     = 0;
    score        = 0;
    streak       = 0;
    bestStreak   = 0;
    questionTimes = [];
    answered     = false;

    showLoading(false);
    openQuiz();

  } catch (err) {
    showLoading(false);
    errEl.textContent = '⚠️ ' + err.message;
    errEl.style.display = 'block';
  }
}

// ── Loading overlay ────────────────────────────────────────────────
const loadingMessages = [
  'Generating your questions…',
  'Fact-checking every option…',
  'Adding clever distractors…',
  'Almost ready — polishing questions…'
];
let loadingMsgIdx = 0;
let loadingMsgHandle = null;

function showLoading(show) {
  const overlay = document.getElementById('loading-overlay');
  overlay.style.display = show ? 'flex' : 'none';

  if (show) {
    loadingMsgIdx = 0;
    document.getElementById('loading-sub').textContent = loadingMessages[0];
    loadingMsgHandle = setInterval(() => {
      loadingMsgIdx = (loadingMsgIdx + 1) % loadingMessages.length;
      document.getElementById('loading-sub').textContent = loadingMessages[loadingMsgIdx];
    }, 2200);
  } else {
    clearInterval(loadingMsgHandle);
  }
}

// ── Open Quiz Modal ────────────────────────────────────────────────
function openQuiz() {
  document.getElementById('quiz-overlay').style.display = 'flex';
  document.getElementById('quiz-topic-badge').textContent = currentTopic;
  document.getElementById('quiz-diff-badge').textContent =
    currentDiff.charAt(0).toUpperCase() + currentDiff.slice(1);

  renderQuestion();
}

// ── Render Question ────────────────────────────────────────────────
function renderQuestion() {
  const q   = questions[currentQ];
  answered  = false;

  // Header progress
  document.getElementById('q-current').textContent = currentQ + 1;
  document.getElementById('q-total').textContent   = questions.length;
  document.getElementById('progress-fill').style.width =
    ((currentQ / questions.length) * 100) + '%';
  document.getElementById('live-score').textContent = score;
  document.getElementById('score-mini').textContent = score;

  // Question text
  document.getElementById('q-number').textContent = `Question ${currentQ + 1}`;
  document.getElementById('q-text').textContent   = q.q;

  // Options
  const grid = document.getElementById('options-grid');
  grid.innerHTML = '';
  const letters = ['A', 'B', 'C', 'D'];
  q.options.forEach((opt, i) => {
    const btn = document.createElement('button');
    btn.className = 'option-btn';
    btn.innerHTML = `<span class="option-letter">${letters[i]}</span><span>${opt}</span>`;
    btn.onclick = () => selectAnswer(i, btn, q.answer, q.explanation);
    grid.appendChild(btn);
  });

  // Explanation hidden
  document.getElementById('explanation-panel').style.display = 'none';
  document.getElementById('next-btn').style.display = 'none';

  // Timer
  if (timerSecs > 0) {
    startTimer();
  } else {
    document.getElementById('quiz-timer-wrap').style.display = 'none';
  }

  qStartTime = Date.now();
}

// ── Answer Selection ───────────────────────────────────────────────
function selectAnswer(idx, btn, correctIdx, explanation) {
  if (answered) return;
  answered = true;
  stopTimer();

  const elapsed = Math.round((Date.now() - qStartTime) / 1000);
  questionTimes.push(elapsed);

  const allBtns = document.querySelectorAll('.option-btn');
  allBtns.forEach(b => b.disabled = true);

  if (idx === correctIdx) {
    btn.classList.add('correct');
    score += 10;
    streak++;
    bestStreak = Math.max(bestStreak, streak);
  } else {
    btn.classList.add('wrong');
    allBtns[correctIdx].classList.add('reveal');
    streak = 0;
  }

  document.getElementById('live-score').textContent = score;
  document.getElementById('score-mini').textContent = score;

  if (explanation) {
    document.getElementById('explanation-text').textContent = explanation;
    document.getElementById('explanation-panel').style.display = 'flex';
  }

  document.getElementById('next-btn').style.display = 'flex';
}

// ── Timer ──────────────────────────────────────────────────────────
function startTimer() {
  let remaining = timerSecs;
  const wrap    = document.getElementById('quiz-timer-wrap');
  const numEl   = document.getElementById('timer-num');
  const ringEl  = document.getElementById('timer-ring-fill');
  const circum  = 2 * Math.PI * 18; // r=18

  wrap.style.display = 'flex';
  numEl.textContent  = remaining;
  ringEl.style.strokeDasharray  = circum;
  ringEl.style.strokeDashoffset = 0;

  timerHandle = setInterval(() => {
    remaining--;
    numEl.textContent = remaining;
    ringEl.style.strokeDashoffset = circum * (1 - remaining / timerSecs);

    if (remaining <= 0) {
      stopTimer();
      timeOut();
    }
  }, 1000);
}

function stopTimer() {
  clearInterval(timerHandle);
  timerHandle = null;
}

function timeOut() {
  if (answered) return;
  answered = true;

  const q       = questions[currentQ];
  const allBtns = document.querySelectorAll('.option-btn');
  allBtns.forEach(b => b.disabled = true);
  allBtns[q.answer].classList.add('reveal');
  streak = 0;
  questionTimes.push(timerSecs);

  if (q.explanation) {
    document.getElementById('explanation-text').textContent = '⏰ Time\'s up! ' + q.explanation;
    document.getElementById('explanation-panel').style.display = 'flex';
  }
  document.getElementById('next-btn').style.display = 'flex';
}

// ── Next Question ──────────────────────────────────────────────────
function nextQuestion() {
  currentQ++;
  if (currentQ >= questions.length) {
    finishQuiz();
  } else {
    renderQuestion();
  }
}

// ── Quit ───────────────────────────────────────────────────────────
function confirmQuit() {
  if (confirm('Quit this quiz? Your progress will be lost.')) {
    stopTimer();
    document.getElementById('quiz-overlay').style.display = 'none';
    questions = [];
  }
}

// ── Finish Quiz ────────────────────────────────────────────────────
async function finishQuiz() {
  stopTimer();
  document.getElementById('quiz-overlay').style.display = 'none';

  const total   = questions.length;
  const correct = Math.round(score / 10);
  const wrong   = total - correct;
  const pct     = Math.round((correct / total) * 100);
  const avgTime = questionTimes.length
    ? Math.round(questionTimes.reduce((a, b) => a + b, 0) / questionTimes.length)
    : 0;

  // Emoji + title
  let emoji = '😬', title = 'Keep Practicing!', sub = `You got ${correct}/${total} right.`;
  if (pct >= 90) { emoji = '🏆'; title = 'Outstanding!'; sub = 'Near-perfect score!'; }
  else if (pct >= 70) { emoji = '🎉'; title = 'Great Job!'; sub = 'You really know your stuff.'; }
  else if (pct >= 50) { emoji = '👍'; title = 'Not Bad!'; sub = 'A bit more practice and you\'ll ace it.'; }

  document.getElementById('results-emoji').textContent    = emoji;
  document.getElementById('results-title').textContent    = title;
  document.getElementById('results-subtitle').textContent = sub;
  document.getElementById('score-pct').textContent        = pct + '%';
  document.getElementById('rstat-correct').textContent    = correct;
  document.getElementById('rstat-wrong').textContent      = wrong;
  document.getElementById('rstat-streak').textContent     = bestStreak;
  document.getElementById('rstat-time').textContent       = avgTime + 's';

  // Animate score ring
  const circum = 2 * Math.PI * 50; // r=50
  const fill   = document.getElementById('score-ring-fill');
  fill.style.strokeDasharray  = circum;
  fill.style.strokeDashoffset = circum;
  setTimeout(() => {
    fill.style.strokeDashoffset = circum * (1 - pct / 100);
  }, 200);

  // Question review
  buildReview();

  // Show results
  document.getElementById('results-overlay').style.display = 'flex';

  // Save to leaderboard
  await saveScore({ name: playerName, score, total, pct, topic: currentTopic, diff: currentDiff });
  await renderLeaderboard(document.querySelector('.lb-tab.active')?.dataset?.tab || 'all');
  updateTotalQuizzes();
}

// ── Review ─────────────────────────────────────────────────────────
function buildReview() {
  const list = document.getElementById('review-list');
  list.innerHTML = '';

  questions.forEach((q, i) => {
    const userPicked = getUserAnswer(i); // we stored these? Not directly — reconstruct from DOM not possible post-close.
    // We'll just show correct answers since we didn't store user picks in state array
    const item = document.createElement('div');
    item.className = 'review-item';
    item.innerHTML = `
      <div class="review-dot dot-correct">✓</div>
      <div>
        <div class="review-q">${q.q}</div>
        <div class="review-ans"><span class="right-answer">✓ ${q.options[q.answer]}</span></div>
      </div>`;
    list.appendChild(item);
  });
}

// Store user answers during quiz for proper review
const userAnswers = [];

function getUserAnswer(idx) { return userAnswers[idx] ?? null; }

// Patch selectAnswer to also store user answer
const _origSelect = selectAnswer;
// Re-declare to track user answers
function selectAnswer(idx, btn, correctIdx, explanation) {
  userAnswers[currentQ] = idx;
  if (answered) return;
  answered = true;
  stopTimer();

  const elapsed = Math.round((Date.now() - qStartTime) / 1000);
  questionTimes.push(elapsed);

  const allBtns = document.querySelectorAll('.option-btn');
  allBtns.forEach(b => b.disabled = true);

  if (idx === correctIdx) {
    btn.classList.add('correct');
    score += 10;
    streak++;
    bestStreak = Math.max(bestStreak, streak);
  } else {
    btn.classList.add('wrong');
    allBtns[correctIdx].classList.add('reveal');
    streak = 0;
  }

  document.getElementById('live-score').textContent = score;
  document.getElementById('score-mini').textContent = score;

  if (explanation) {
    document.getElementById('explanation-text').textContent = explanation;
    document.getElementById('explanation-panel').style.display = 'flex';
  }

  document.getElementById('next-btn').style.display = 'flex';
}

// Rebuild review with user answers
function buildReview() {
  const list = document.getElementById('review-list');
  list.innerHTML = '';

  questions.forEach((q, i) => {
    const picked  = userAnswers[i] ?? -1;
    const correct = picked === q.answer;
    const item    = document.createElement('div');
    item.className = 'review-item';

    let ansHtml = `<span class="right-answer">✓ ${q.options[q.answer]}</span>`;
    if (!correct && picked >= 0) {
      ansHtml = `<span class="wrong-answer">✗ ${q.options[picked]}</span> ${ansHtml}`;
    }

    item.innerHTML = `
      <div class="review-dot ${correct ? 'dot-correct' : 'dot-wrong'}">${correct ? '✓' : '✗'}</div>
      <div>
        <div class="review-q">${q.q}</div>
        <div class="review-ans">${ansHtml}</div>
      </div>`;
    list.appendChild(item);
  });
}

// ── New / Retry ────────────────────────────────────────────────────
function newQuiz() {
  userAnswers.length = 0;
  document.getElementById('results-overlay').style.display = 'none';
  scrollToSetup();
}

function retryQuiz() {
  userAnswers.length = 0;
  document.getElementById('results-overlay').style.display = 'none';
  document.getElementById('topic-input').value = currentTopic;
  generateQuiz();
}

// ── Leaderboard ────────────────────────────────────────────────────
async function saveScore(entry) {
  try {
    const res = await fetch('/api/leaderboard', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(entry)
    });
    if (res.ok) return;
  } catch {}

  const lb = getLocalLeaderboard();
  lb.push({ ...entry, ts: Date.now() });
  lb.sort((a, b) => b.score - a.score);
  saveLocalLeaderboard(lb.slice(0, 100));
}

function switchLbTab(tab, btn) {
  document.querySelectorAll('.lb-tab').forEach(t => t.classList.remove('active'));
  btn.classList.add('active');
  btn.dataset.tab = tab;
  renderLeaderboard(tab);
}

async function renderLeaderboard(tab) {
  const list = document.getElementById('leaderboard-list');
  const { entries } = await getLeaderboard(tab, 10);

  if (!entries.length) {
    list.innerHTML = '<div class="lb-empty">No scores yet — be the first!</div>';
    return;
  }

  const rankClasses = ['gold', 'silver', 'bronze'];
  list.innerHTML = entries.map((e, i) => `
    <div class="lb-entry">
      <div class="lb-rank ${rankClasses[i] || ''}">${i + 1}</div>
      <div>
        <div class="lb-name">${escHtml(e.name)}</div>
        <div class="lb-topic">${escHtml(e.topic)}</div>
      </div>
      <div style="margin-left:auto;display:flex;align-items:center;gap:8px">
        <span class="lb-diff-tag">${e.diff}</span>
        <span class="lb-score-badge">${e.score} pts</span>
      </div>
    </div>`).join('');
}

function updateTotalQuizzes() {
  getLeaderboard('all', 1).then(({ total }) => {
    document.getElementById('total-quizzes').textContent = total || '—';
  });
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
