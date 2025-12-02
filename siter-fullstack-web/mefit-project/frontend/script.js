/* ==========================
   SIMPLE SPA STATE + STORAGE
   ========================== */
const $ = sel => document.querySelector(sel);
const $$ = sel => Array.from(document.querySelectorAll(sel));
const Storage = {
  get(key, def){ try { return JSON.parse(localStorage.getItem(key)) ?? def; } catch { return def; } },
  set(key, val){ localStorage.setItem(key, JSON.stringify(val)); }
};

// ====== API CLIENT (Resilient API base with fallback) ======
const LOCAL_API = 'http://localhost:5000/api';
const REMOTE_API = 'https://mefit-backend-1.onrender.com/api';
// Determine preferred order: on localhost try local then remote; otherwise remote then local
const PREFERRED_BASES = (typeof location !== 'undefined' && location.origin.includes('localhost'))
  ? [LOCAL_API, REMOTE_API]
  : [REMOTE_API, LOCAL_API];
// Optional manual override via localStorage (read dynamically)
function getOverrideBase(){ return Storage.get('apiBase', null); }
function getToken(){ return Storage.get('jwt', null); }
function setToken(t){ Storage.set('jwt', t); }
async function apiFetch(path, options = {}){
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  // If the path is protected and no token, abort early to avoid 401 spam
  const method = (options.method || 'GET').toUpperCase();
  const isPublic =
    (path === '/user' && method === 'POST') ||
    (path === '/user/login' && method === 'POST') ||
    (path === '/user/2fa/verify-login' && method === 'POST');
  const needsAuth =
    !isPublic && (
      /^\/(goal|program|workout|exercise)\b/.test(path) ||
      (path === '/user' ? method !== 'POST' : path.startsWith('/user'))
    );
  if (needsAuth && !token) {
    throw new Error('Not authenticated');
  }

  // Try override first but still fallback to preferred order if it fails
  const override = getOverrideBase();
  const basesOrdered = override ? [override, ...PREFERRED_BASES] : [...PREFERRED_BASES];
  // Deduplicate while preserving order
  const bases = Array.from(new Set(basesOrdered));
  let lastErr;
  for (const baseRaw of bases){
    const base = baseRaw.endsWith('/') ? baseRaw.slice(0, -1) : baseRaw;
    const url = path.startsWith('http') ? path : `${base}${path}`;
    try {
      const res = await fetch(url, { ...options, headers });
      const text = await res.text();
      if (!res.ok) {
        const err = new Error(text || res.statusText);
        err.status = res.status;
        // Special handling for Unauthorized: clear token and surface, and do not try other bases
        if (res.status === 401) {
          setToken(null); setUser(null);
          try { $('#auth').classList.remove('hidden'); $('#app').classList.add('hidden'); } catch {}
        }
        throw err;
      }
      // Persist the working base to avoid future retries
      Storage.set('apiBase', base);
      return text ? JSON.parse(text) : null;
    } catch (e){
      lastErr = e;
      // If override is failing, drop it so next calls don't stick to it
      if (override && baseRaw === override) { Storage.set('apiBase', null); }
      // Do not retry other bases for client errors (4xx)
      if (e && typeof e.status === 'number' && e.status >= 400 && e.status < 500) {
        throw e;
      }
      // otherwise, try next base (e.g., network error)
    }
  }
  throw lastErr || new Error('API request failed');
}

let state = {
  user: Storage.get('currentUser', null), // stores full user object
  panel: 'dashboard'
};

function getUser(){
  return state.user;
}
function setUser(u){
  state.user = u;
  Storage.set('currentUser', u);
}

/* ========= AUTH ========= */
const auth = {
  showLogin(){ $('#login-pane').classList.remove('hidden'); $('#register-pane').classList.add('hidden');
               $('#tab-login').classList.remove('ghost'); $('#tab-register').classList.add('ghost'); },
  showRegister(){ $('#register-pane').classList.remove('hidden'); $('#login-pane').classList.add('hidden');
                  $('#tab-register').classList.remove('ghost'); $('#tab-login').classList.add('ghost'); },
  mount(){
    $('#tab-login').onclick = ()=>auth.showLogin();
    $('#tab-register').onclick = ()=>auth.showRegister();

    $('#demo-user').onclick = ()=>{
      $('#login-email').value='user@mefit.app';
      $('#login-pass').value='user';
      $('#do-login').click();
    };
    $('#do-login').onclick = async () => {
      const email = $('#login-email').value.trim().toLowerCase();
      const pass = $('#login-pass').value;
      try {
        let data = await apiFetch('/user/login', {
          method: 'POST',
          body: JSON.stringify({ email, password: pass }),
        });
        if (data.message === 'TOTP required') {
          const code = prompt('Enter your TOTP code:');
          if (!code) throw new Error('TOTP code required');
          data = await apiFetch('/user/2fa/verify-login', {
            method: 'POST',
            body: JSON.stringify({ userId: data.userId, token: code }),
          });
        }
        setToken(data.token);
        let userObj = data.user;
        if (!userObj) {
          const userData = await apiFetch('/user/me');
          userObj = userData.user;
        }
        const user = {
          id: userObj._id || userObj.id,
          name: userObj.name,
          email: userObj.email,
          role: (Array.isArray(userObj.roles) ? (userObj.roles.includes('Admin') ? 'admin' : (userObj.roles.includes('Contributor') ? 'contributor' : 'user')) : (userObj.role || 'user')).toLowerCase(),
          picture: userObj.picture || '',
          twoFA: userObj.twoFactorEnabled ? 'on' : 'off',
          height: userObj.height || 170,
          weight: userObj.weight || 70,
          level: userObj.level || 'Beginner',
          requests: []
        };
        setUser(user);
        boot();
      } catch (e) {
        alert('Login failed: ' + e.message);
      }
    };
    $('#prefill-register').onclick = ()=>{
      $('#reg-name').value='Taylor Lift';
      $('#reg-email').value='taylor@mefit.app';
      $('#reg-pass').value='taylor';
      $('#reg-role').value='user';
    };
    $('#do-register').onclick = async () => {
      const name=$('#reg-name').value.trim();
      const email=$('#reg-email').value.trim().toLowerCase();
      const pass=$('#reg-pass').value;
      const role=$('#reg-role').value;
      if(!name || !email || !pass) return alert('Fill all fields');
      try {
        await apiFetch('/user', {
          method: 'POST',
          body: JSON.stringify({ name, email, password: pass, role })
        });
        alert('Account created. Please log in.');
        auth.showLogin();
        $('#login-email').value=email; $('#login-pass').value=pass;
      } catch (e) {
        alert('Registration failed: ' + e.message);
      }
    };
  }
};

/* ======= APP FRAME / NAV ======= */
function boot(){
  // guard
  const user=getUser();
  if(!user){ $('#auth').classList.remove('hidden'); $('#app').classList.add('hidden'); return; }
  $('#auth').classList.add('hidden'); $('#app').classList.remove('hidden');

  // user chip
  $('#current-name').textContent=user.name;
  $('#current-role').textContent= user.role==='admin' ? 'Administrator' : user.role==='contributor' ? 'Contributor' : 'Regular User';
  $('#avatar-img').src = user.picture || 'https://api.dicebear.com/9.x/thumbs/svg?seed=' + encodeURIComponent(user.name);
  $('#logout').onclick = ()=>{ setUser(null); setToken(null); location.reload(); };

  // role explain
  $('#role-explain').innerHTML = `
    <div class="row" style="flex-wrap:nowrap">
      <span class="tag">User</span>
      <span class="tag">Contributor</span>
      <span class="tag">Admin</span>
    </div>
    <p class="fine" style="margin-top:8px">
      Regular users manage weekly goals. Contributors add/edit exercises, workouts, and programs.
      Admins can do everything contributors can, and grant contributor status.
    </p>`;

  // show/hide contributor nav
  const isContrib = (user.role==='contributor' || user.role==='admin');
  $('#nav-contrib').classList.toggle('hidden', !isContrib);

  // nav events
  $$('#nav button').forEach(b=>{
    b.onclick = ()=>{
      $$('#nav button').forEach(x=>x.classList.remove('active'));
      b.classList.add('active');
      showPanel(b.dataset.panel);
    }
  });

  // side quick actions go to panel
  $$('.side [data-panel]').forEach(b=> b.onclick = ()=> {
    $(`#nav [data-panel="${b.dataset.panel}"]`).click();
  });

  hydrateLeft();
  renderProgramsFilters().then(renderPrograms);
  renderWorkoutsFilters().then(renderWorkouts);
  renderExercisesFilters().then(renderExercises);
  renderGoalUI(); // Fetches its own data
  renderDashboard(); // Fetches its own data
  renderContribSelectors(); // Fetches its own data
  renderProfile(); // Uses existing user object

  // quick-log bridging to goals
  $('#quick-log').onclick = ()=>{ showPanel('goals'); $('#log-workout').focus(); };
}

function hydrateLeft(){
  const now = new Date();
  $('#today').textContent = now.toLocaleDateString(undefined, { weekday:'long', month:'short', day:'numeric' });
  const daysLeft = 7 - ((now.getDay()+6)%7+1); // days left in ISO week
  $('#week-left').textContent = `${daysLeft} day${daysLeft!==1?'s':''} left • Week`;

  getCurrentGoal().then(({ goal }) => {
    const target = Number(goal?.target ?? goal?.targetWorkoutsPerWeek ?? 0);
    const completed = Number(goal?.completed ?? 0);
    $('#goal-state').textContent = goal && target > 0 ? `Goal: ${completed}/${target} done` : 'No goal set';
  });
}

function showPanel(key){
  state.panel = key;
  $$('.panel').forEach(p=>p.classList.remove('active'));
  $(`#panel-${key}`).classList.add('active');
  if(key==='programs') renderPrograms();
  if(key==='workouts') renderWorkouts();
  if(key==='exercises') renderExercises();
  if(key==='goals') renderGoalUI();
  if(key==='dashboard') renderDashboard();
  if(key==='contributors') renderMine();
  if(key==='profile') renderProfile();
}

async function getCurrentGoal(){
  const user=getUser(); if(!user) return { goal: null, all: [] };
  // In a real app, you'd fetch the current week's goal
  // For now, we fetch all and find the current one.
  const response = await apiFetch('/goal').catch(() => ({ goals: [] }));
  const all = response.goals || [];
  const now = new Date();
  const year = now.getUTCFullYear();
  const week = getISOWeek(now);
  let g = all.find(x=>x.year===year && x.week===week) || null;
  return { goal: g, all };
}

function getISOWeek(d){
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(date.getUTCFullYear(),0,4));
  const diff = date - firstThursday;
  return 1 + Math.round(diff / (7 * 24 * 3600 * 1000));
}

/* ======= DASHBOARD (FE-03) ======= */
async function renderDashboard(){
  const {goal} = await getCurrentGoal();
  const target = Number(goal?.target ?? goal?.targetWorkoutsPerWeek ?? 0);
  const completed = Number(goal?.completed ?? 0);
  const pct = target>0 ? Math.min(100, Math.round((completed/target)*100)) : 0;
  const ring = $('#progress-ring');
  ring.style.setProperty('--p', pct);
  ring.querySelector('span').textContent = pct + '%';
  $('#progress-blurb').textContent = target > 0 ? `${completed} of ${target} workouts done.` : 'No goal set for this week.';

  // calendar today marker
  const today = new Date().toLocaleDateString(undefined, { weekday:'long', month:'long', day:'numeric', year:'numeric' });
  $('#calendar').textContent = today;

  // suggestions (simple based on fitness level)
  const user=getUser();
  if (!user) { return; }
  const level = ((user && user.level) || 'Beginner').toLowerCase();
  const suggestions=$('#suggestions');
  const tip = level==='beginner'
    ? 'Start with 3 × 40-minute sessions. Try “4-Week Strength Base”.'
    : level==='intermediate'
    ? 'Aim for 4–5 sessions. Mix Strength + HIIT.'
    : 'Dial in volume and recovery. Consider periodization.';
  suggestions.innerHTML = `
    <div class="tag">Level: ${(user && user.level) || 'Beginner'}</div>
    <p style="margin-top:8px">${tip}</p>
  `;

  hydrateLeft();
}

/* ======= GOALS (FE-04) ======= */
async function renderGoalUI(){
  const [pResp, wResp, { goal, all }] = await Promise.all([
    apiFetch('/program').catch(() => ({ programs: [] })),
    apiFetch('/workout').catch(() => ({ workouts: [] })),
    getCurrentGoal()
  ]);
  const programs = Array.isArray(pResp) ? pResp : (pResp?.programs || []);
  const workouts = Array.isArray(wResp) ? wResp : (wResp?.workouts || []);

  // populate selects
  const progSel = $('#goal-program'); progSel.innerHTML='';
  programs.forEach(p=> {
    const o=document.createElement('option'); o.value=p._id; o.textContent=p.name; progSel.appendChild(o);
  });
  const wSel = $('#goal-workouts'); wSel.innerHTML='';
  workouts.forEach(w=> { const o=document.createElement('option'); o.value=w._id; o.textContent=w.name; wSel.appendChild(o); });

  // current/past
  const curr = $('#current-goal');
  if(goal){
    const t = Number(goal?.target ?? goal?.targetWorkoutsPerWeek ?? 0);
    const c = Number(goal?.completed ?? 0);
    const dateFor = goal?.start ? new Date(goal.start) : (goal?.createdAt ? new Date(goal.createdAt) : null);
    const y = goal?.year ?? (dateFor ? dateFor.getUTCFullYear() : '—');
    const w = goal?.week ?? (dateFor ? getISOWeek(dateFor) : '—');
    curr.innerHTML = `
      <div class="row">
        <span class="tag">Status: ${c}/${t || '—'}</span>
        <span class="tag">Period: ISO Week ${w}, ${y}</span>
      </div>
      <div style="margin-top:8px">
        <strong>Program:</strong> ${goal.program?.name ?? '—'}<br/>
        <strong>Workouts:</strong> ${goal.workouts?.map(w=>w.name).join(', ') || '—'}
      </div>`;
  } else {
    curr.innerHTML = `<p class="fine">No goal set for this week.</p>`;
  }

  // past goals for this user
  const mine = all.sort((a,b)=> (b.year||0) - (a.year||0) || (b.week||0) - (a.week||0));
  $('#past-goals').innerHTML = mine.length
    ? `<table><thead><tr><th>Year</th><th>Week</th><th>Target</th><th>Done</th></tr></thead><tbody>` +
      mine.map(g=>{
        const t = Number(g?.target ?? g?.targetWorkoutsPerWeek ?? 0);
        const c = Number(g?.completed ?? 0);
        const dateFor = g?.start ? new Date(g.start) : (g?.createdAt ? new Date(g.createdAt) : null);
        const y = g?.year ?? (dateFor ? dateFor.getUTCFullYear() : '—');
        const w = g?.week ?? (dateFor ? getISOWeek(dateFor) : '—');
        return `<tr><td>${y}</td><td>${w}</td><td>${t || '—'}</td><td>${c}</td></tr>`
      }).join('') +
      `</tbody></table>` : 'No history yet.';

  // start date default = today
  const today = new Date().toISOString().slice(0,10);
  $('#goal-start').value = today;

  // handlers
  $('#set-goal').onclick = async ()=>{
    const start = $('#goal-start').value ? new Date($('#goal-start').value) : new Date();
    const year = start.getUTCFullYear();
    const week = getISOWeek(start);
    const target = Math.max(1, parseInt($('#goal-target').value||'0',10));
    const programId = $('#goal-program').value || null;
    const workouts = Array.from($('#goal-workouts').selectedOptions).map(o=>o.value);

    // simple realism check vs profile
    const user=getUser();
    const level=user.level||'Beginner';
    const maxByLevel = level==='Beginner'?5 : level==='Intermediate'?7 : 10;
    const warn = target > maxByLevel;
    $('#goal-warning').style.display = warn ? 'inline-flex' : 'none';

    const newGoal = { year, week, target, completed:0, start: start.toISOString(), program: programId, workouts };
    try {
      await apiFetch('/goal', { method: 'POST', body: JSON.stringify(newGoal) });
      alert('Weekly goal set!');
      renderDashboard(); renderGoalUI(); hydrateLeft();
    } catch (e) {
      alert('Failed to set goal: ' + e.message);
    }
  };

  $('#log-workout').onclick = async ()=>{
    const { goal } = await getCurrentGoal();
    if(!goal) return alert('No current goal set.');
    const completed = Math.min(goal.target, goal.completed + 1);
    try {
      await apiFetch(`/goal/${goal._id}`, { method: 'PATCH', body: JSON.stringify({ completed }) });
      addActivity('Logged a workout');
      renderDashboard(); renderGoalUI(); hydrateLeft();
    } catch (e) {
      alert('Failed to log workout: ' + e.message);
    }
  };

  $('#reset-goal').onclick = async ()=>{
    const { goal } = await getCurrentGoal(); if(!goal) return;
    if(confirm('Reset progress for this week?')) {
      try {
        await apiFetch(`/goal/${goal._id}`, { method: 'PATCH', body: JSON.stringify({ completed: 0 }) });
        renderDashboard(); renderGoalUI(); hydrateLeft();
      } catch (e) {
        alert('Failed to reset goal: ' + e.message);
      }
    }
  };
}

function idName(type,id){
  const list = Storage.get(type,[]);
  return list.find(x=>x.id===id)?.name;
}
function addActivity(msg){
  const key = 'activity:'+state.user;
  const arr = Storage.get(key,[]);
  arr.unshift({ t: Date.now(), msg });
  Storage.set(key, arr.slice(0,20));
  $('#recent-activity').innerHTML = arr.map(a=> `<div>• ${a.msg} <span class="fine" style="opacity:.7">(${new Date(a.t).toLocaleTimeString()})</span></div>`).join('');
}

/* ======= PROGRAMS (FE-05) ======= */
async function renderProgramsFilters(){
  const resp = await apiFetch('/program').catch(() => ({ programs: [] }));
  const programs = Array.isArray(resp) ? resp : (resp?.programs || []);
  // Normalize to FE shape
  const norm = programs.map(p => ({
    _id: p._id || p.id,
    name: p.name,
    cat: p.category || p.cat,
    desc: p.description || p.desc,
    workouts: p.workouts || []
  }));
  Storage.set('programs', norm); // Cache for other functions
  const cats = [...new Set(norm.map(p=>p.cat).filter(Boolean))];
  const sel = $('#filter-program-cat');
  sel.innerHTML = '<option value="">All</option>'; // Reset
  cats.forEach(c=> { const o=document.createElement('option'); o.textContent=c; o.value=c; sel.appendChild(o); });
}
async function renderPrograms(){
  const cat = $('#filter-program-cat').value;
  let list = Storage.get('programs', []);
  if(cat) list = list.filter(p=>p.cat===cat);
  const el = $('#programs-list');
  el.innerHTML = Array.isArray(list) ? list.map(p=> `
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <h3 style="margin:0">${p.name}</h3>
        <span class="tag">${p.cat || 'General'}</span>
      </div>
      <p class="fine" style="margin:6px 0 10px">${p.desc || ''}</p>
      <div class="fine"><strong>Workouts:</strong> ${Array.isArray(p.workouts) ? p.workouts.map(w=>w.name || '').join(', ') : 'None'}</div>
      <div class="row" style="margin-top:10px">
        <button class="btn" onclick="useProgram('${p._id}')">Use this program</button>
      </div>
    </div>
  `).join('') : '';
  $('#refresh-programs').onclick = ()=>renderProgramsFilters().then(renderPrograms);
}
function useProgram(pid){
  const program = Storage.get('programs', []).find(p => p._id === pid);
  if (!program) return;
  showPanel('goals');
  $('#goal-program').value = pid;
  const workoutIds = program.workouts.map(w => w._id || w);
  [...$('#goal-workouts').options].forEach(o=>o.selected = workoutIds.includes(o.value));
}

/* ======= WORKOUTS (FE-06) ======= */
async function renderWorkoutsFilters(){
  const resp = await apiFetch('/workout').catch(() => ({ workouts: [] }));
  const workouts = Array.isArray(resp) ? resp : (resp?.workouts || []);
  const norm = workouts.map(w => ({
    _id: w._id || w.id,
    name: w.name,
    type: w.type,
    exercises: Array.isArray(w.exercises) ? w.exercises.map(e => (typeof e === 'string' ? { _id: e, name: '' } : e)) : []
  }));
  Storage.set('workouts', norm); // Cache for other functions
  const types = [...new Set(norm.map(w=>w.type).filter(Boolean))];
  const sel = $('#filter-workout-type');
  sel.innerHTML = '<option value="">All</option>'; // Reset
  types.forEach(t=> { const o=document.createElement('option'); o.textContent=t; o.value=t; sel.appendChild(o); });
}
async function renderWorkouts(){
  const type = $('#filter-workout-type').value;
  let list = Storage.get('workouts', []);
  if(type) list = list.filter(w=>w.type===type);
  const el = $('#workouts-list');
  el.innerHTML = Array.isArray(list) ? list.map(w=> `
    <div class="card">
      <div class="row" style="justify-content:space-between"><h3 style="margin:0">${w.name}</h3><span class="tag">${w.type || ''}</span></div>
      <div class="fine" style="margin-top:6px"><strong>Exercises:</strong> ${Array.isArray(w.exercises) ? w.exercises.map(e=>e.name || '').join(', ') : 'None'}</div>
      <div class="row" style="margin-top:10px">
        <button class="btn ghost" onclick="addWorkoutToGoal('${w._id}')">Add to goal</button>
      </div>
    </div>
  `).join('') : '';
  $('#refresh-workouts').onclick = ()=>renderWorkoutsFilters().then(renderWorkouts);
}

/* ======= EXERCISES (FE-07) ======= */
async function renderExercisesFilters(){
  const resp = await apiFetch('/exercise').catch(() => ({ exercises: [] }));
  const exercises = Array.isArray(resp) ? resp : (resp?.exercises || []);
  const norm = exercises.map(e => ({
    _id: e._id || e.id,
    name: e.name,
    muscle: e.targetMuscleGroup || e.muscle,
    eq: e.equipment || e.eq,
    notes: e.description || e.notes
  }));
  Storage.set('exercises', norm); // Cache for other functions
  const muscles = [...new Set(norm.map(e=>e.muscle).filter(Boolean))];
  const sel = $('#filter-ex-muscle');
  sel.innerHTML = '<option value="">All</option>'; // Reset
  muscles.forEach(m=> { const o=document.createElement('option'); o.textContent=m; o.value=m; sel.appendChild(o); });
}
async function renderExercises(){
  const muscle = $('#filter-ex-muscle').value;
  let list = Storage.get('exercises', []);
  if(muscle) list = list.filter(e=>e.muscle===muscle);
  const el = $('#exercises-list');
  el.innerHTML = Array.isArray(list) ? list.map(e=> `
    <div class="card">
      <div class="row" style="justify-content:space-between"><h3 style="margin:0">${e.name}</h3><span class="tag">${e.muscle || ''}</span></div>
      <div class="fine" style="margin-top:6px"><strong>Equipment:</strong> ${e.eq || '—'}</div>
      <div class="fine"><strong>Notes:</strong> ${e.notes || '—'}</div>
    </div>
  `).join('') : '';
  $('#refresh-exercises').onclick = ()=>renderExercisesFilters().then(renderExercises);
}

/* ======= GOAL helpers ======= */
async function addWorkoutToGoal(wid){
  const { goal } = await getCurrentGoal();
  if(!goal) { alert('Set a weekly goal first.'); showPanel('goals'); return; }
  const workoutIds = goal.workouts.map(w => w._id || w);
  if(!workoutIds.includes(wid)) workoutIds.push(wid);
  try {
    await apiFetch(`/goal/${goal._id}`, { method: 'PATCH', body: JSON.stringify({ workouts: workoutIds }) });
    const workoutName = Storage.get('workouts', []).find(w => w._id === wid)?.name || 'a workout';
    addActivity(`Added workout "${workoutName}" to goal`);
    renderGoalUI();
  } catch (e) {
    alert('Failed to add workout to goal: ' + e.message);
  }
}

/* ======= CONTRIBUTORS (FE-08/09/10) ======= */
async function renderContribSelectors(){
  // Early auth/role guard to avoid DOM work and API calls when not allowed
  const user = getUser();
  if (!user) { return; }
  const isContrib = user.role === 'admin' || user.role === 'contributor';
  if (!isContrib) {
    const panel = $('#panel-contributors');
    if (panel) {
      panel.innerHTML = `<div class="card"><h3>Contributors Area</h3><p class="fine">You need contributor access. Go to Profile and request it.</p></div>`;
    }
    return;
  }

  // Fetch data needed for selects; if it fails (e.g., 401), bail gracefully
  let wResp, eResp;
  try {
    [wResp, eResp] = await Promise.all([
      apiFetch('/workout').catch(() => ({ workouts: [] })),
      apiFetch('/exercise').catch(() => ({ exercises: [] }))
    ]);
  } catch (e) {
    console.warn('Failed to fetch contributor data:', e);
    return;
  }
  const workouts = Array.isArray(wResp) ? wResp : (wResp?.workouts || []);
  const exercises = Array.isArray(eResp) ? eResp : (eResp?.exercises || []);

  // DOM node guards to prevent null access when template changes/mount timing
  const wSel = $('#prog-workouts');
  const exSel = $('#wo-exs');
  if (!wSel || !exSel) { console.warn('Contributor selectors not found in DOM'); return; }

  // Populate selects
  wSel.innerHTML = '';
  workouts.forEach(w=>{ const o=document.createElement('option'); o.value=(w._id||w.id); o.textContent=w.name; wSel.appendChild(o); });

  exSel.innerHTML = '';
  exercises.forEach(e=>{ const o=document.createElement('option'); o.value=(e._id||e.id); o.textContent=`${e.name} — ${(e.targetMuscleGroup||e.muscle)||''}`; exSel.appendChild(o); });

  // Actions
  $('#add-program').onclick = async ()=>{
    const name=$('#prog-name').value.trim();
    const cat=$('#prog-cat').value.trim();
    const desc=$('#prog-desc').value.trim();
    const workouts = Array.from($('#prog-workouts').selectedOptions).map(o=>o.value);
    if(!name || !cat) return alert('Name and category are required.');
    try {
      await apiFetch('/program', { method: 'POST', body: JSON.stringify({ name, category: cat, description: desc, workouts }) });
      addActivity(`Contributed program "${name}"`);
      $('#prog-name').value=''; $('#prog-cat').value=''; $('#prog-desc').value='';
      renderProgramsFilters().then(renderPrograms);
      renderContribSelectors();
      renderMine();
    } catch (e) {
      alert('Failed to add program: ' + e.message);
    }
  };

  $('#add-workout').onclick = async ()=>{
    const name=$('#wo-name').value.trim();
    const type=$('#wo-type').value;
    const exercises=Array.from($('#wo-exs').selectedOptions).map(o=>o.value);
    if(!name || !type || exercises.length===0) return alert('Fill name, type and at least one exercise.');
    try {
      await apiFetch('/workout', { method: 'POST', body: JSON.stringify({ name, type, exercises }) });
      addActivity(`Contributed workout "${name}"`);
      $('#wo-name').value='';
      renderContribSelectors(); renderWorkouts(); renderMine();
    } catch (e) {
      alert('Failed to add workout: ' + e.message);
    }
  };

  $('#add-exercise').onclick = async ()=>{
    const name=$('#ex-name').value.trim();
    const muscle=$('#ex-muscle').value;
    const eq=$('#ex-eq').value.trim();
    const notes=$('#ex-notes').value.trim();
    if(!name) return alert('Exercise name required.');
    try {
      await apiFetch('/exercise', { method: 'POST', body: JSON.stringify({ name, targetMuscleGroup: muscle, equipment: eq, description: notes }) });
      addActivity(`Contributed exercise "${name}"`);
      $('#ex-name').value=''; $('#ex-eq').value=''; $('#ex-notes').value='';
      renderExercises(); renderContribSelectors(); renderMine();
    } catch (e) {
      alert('Failed to add exercise: ' + e.message);
    }
  };
}

async function renderMine(){
  // Note: Backend doesn't have /mine endpoints, so we'll just show message for now
  // In a real app, the backend would have endpoints to get user-specific contributions
  $('#mine-programs').innerHTML = 'Feature not implemented yet';
  $('#mine-workouts').innerHTML = 'Feature not implemented yet';
  $('#mine-exercises').innerHTML = 'Feature not implemented yet';
}

/* ======= PROFILE (FE-11) ======= */
function renderProfile(){
  const u=getUser();
  $('#prof-name').value = u.name||'';
  $('#prof-email').value = u.email||'';
  $('#prof-height').value = u.height||'';
  $('#prof-weight').value = u.weight||'';
  $('#prof-level').value = u.level||'Beginner';
  $('#prof-2fa').value = u.twoFA||'off';
  $('#prof-avatar').src = u.picture || 'https://api.dicebear.com/9.x/thumbs/svg?seed=' + encodeURIComponent(u.name);

  $('#prof-avatar-file').onchange = async (ev)=>{
    const file = ev.target.files[0]; if(!file) return;
    const data = await fileToDataURL(file);
    const user = getUser(); user.picture = data; setUser(user); renderProfile(); hydrateLeft();
    // Note: This only saves the picture locally. A real implementation would upload it.
  };

  $('#save-profile').onclick = async ()=>{
    const user = getUser();
    const pass = $('#prof-pass').value;
    const payload = {
      name: $('#prof-name').value.trim(),
      email: $('#prof-email').value.trim().toLowerCase(),
      twoFactorEnabled: $('#prof-2fa').value === 'on',
      height: parseFloat($('#prof-height').value) || user.height,
      weight: parseFloat($('#prof-weight').value) || user.weight,
      level: $('#prof-level').value,
    };
    if(pass) payload.password = pass;
    try {
      const updatedUser = await apiFetch('/user/self', { method: 'PUT', body: JSON.stringify(payload) });
      setUser({ ...user, ...updatedUser }); // Merge with existing state
      addActivity('Updated profile'); alert('Profile saved.'); renderDashboard(); hydrateLeft();
    } catch (e) { alert('Failed to save profile: ' + e.message); }
  };

  $('#req-contrib').onclick = ()=>{
    const user = getUser();
    user.requests = user.requests || [];
    user.requests.push({ t: Date.now(), kind: 'contributor' });
    upsertUser(user);
    $('#access-log').innerHTML = `Contributor request submitted at ${new Date().toLocaleString()}. Waiting for admin.`;
    addActivity('Requested contributor status');
    alert('Request submitted. An admin can approve it.');
  };

  // If current user is admin, show pending requests
  const me = getUser();
  if(me.role === 'admin'){
    const users = []; // TODO: Fetch users with requests from an admin endpoint
    const pending = users.filter(u=> (u.requests||[]).length);
    $('#access-log').innerHTML = pending.length ? pending.map(u=>`
      <div class="row" style="justify-content:space-between">
        <div>${u.name} — requested contributor</div>
        <div class="row">
          <button class="btn good" onclick="approveContrib('${u.id}')">Approve</button>
          <button class="btn bad" onclick="rejectContrib('${u.id}')">Reject</button>
        </div>
      </div>
    `).join('') : 'No requests.';
  }
}

function approveContrib(uid){
  // TODO: API call to approve contributor
  // await apiFetch(`/admin/users/${uid}/approve`, { method: 'POST' });
  alert('Approved contributor request.');
  renderProfile();
}
function rejectContrib(uid){
  // TODO: API call to reject contributor
  // await apiFetch(`/admin/users/${uid}/reject`, { method: 'POST' });
  alert('Rejected contributor request.');
  renderProfile();
}

/* ======= UTILS ======= */
function fileToDataURL(file){
  return new Promise(res=>{
    const r=new FileReader(); r.onload=()=>res(r.result); r.readAsDataURL(file);
  });
}

/* ======= INIT ======= */ 
auth.mount();
(async function init(){
  const token = getToken();
  const u = getUser();
  if (u && token) {
    try {
      // Validate token once to prevent multiple 401s
      await apiFetch('/user/me');
      boot();
    } catch (e) {
      setUser(null); setToken(null);
      try { $('#app').classList.add('hidden'); } catch {}
      try { $('#auth').classList.remove('hidden'); } catch {}
    }
  } else {
    setUser(null); setToken(null);
    try { $('#app').classList.add('hidden'); } catch {}
    try { $('#auth').classList.remove('hidden'); } catch {}
  }
})();
