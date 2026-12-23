'use strict';

const api = window.petAPI;
const $ = id => document.getElementById(id);
let settings = {}, config = {}, state = null, application = null, model = null, modelKey = '', loadGeneration = 0;
let lastSpeech = 0, lastInteraction = Date.now(), chatterTimer, clickTimer, pointer = null;
let baseWidth = 1, baseHeight = 1;
let modelExtras = { eyeIds: [], head: [], face: [], reactions: {} }, expressionTimer = null, lastVisual = { action: '', at: 0 };
let companionFullscreen = false, speechHovered = false;
let layout = { width: 360, height: 500, canvasWidth: 360, canvasHeight: 390, modelBoxWidth: 315, modelBoxHeight: 367, footY: 384, effectiveScale: 1 };
const speechQueue = new PetSpeech.SpeechQueue({ onChange: ({ current, pending, paused }) => {
  $('speech').hidden = !current || companionFullscreen;
  if (current) {
    if ($('speech-text').textContent !== current.text) $('speech-text').textContent = current.text;
    $('speech-count').textContent = pending ? `还有 ${pending} 条` : paused ? '阅读中 · 移开鼠标后继续' : '移入气泡可暂停消失';
    $('next-speech').hidden = pending === 0;
  }
} });
setInterval(() => speechQueue.tick(), 250);

function speak(text, duration, source = 'notice', request_id, silent = false) {
  if (speechQueue.push({ text, duration, source, request_id, silent })) lastSpeech = Date.now();
}

function pauseSpeech() { speechQueue.setPaused(companionFullscreen || speechHovered || document.hidden); }

function applyCompanionMode(mode) {
  companionFullscreen = mode?.fullscreen === true;
  pauseSpeech();
  $('speech').hidden = companionFullscreen || !speechQueue.current;
  if (!companionFullscreen) lastInteraction = Date.now();
}

function applyLayout(next) {
  if (!next || !Number.isFinite(next.width) || !Number.isFinite(next.canvasHeight)) return;
  layout = next;
  const style = document.documentElement.style;
  style.setProperty('--pet-width', `${layout.width}px`);
  style.setProperty('--pet-height', `${layout.height}px`);
  style.setProperty('--canvas-height', `${layout.canvasHeight}px`);
  style.setProperty('--fallback-width', `${284 * layout.effectiveScale}px`);
  style.setProperty('--fallback-height', `${318 * layout.effectiveScale}px`);
  if (application) application.renderer.resize(layout.canvasWidth, layout.canvasHeight);
  fitModel();
}

function fitModel() {
  if (!model) return;
  const scale = Math.min(layout.modelBoxWidth / baseWidth, layout.modelBoxHeight / baseHeight);
  model.scale.set(scale); model.anchor.set(0.5, 1); model.position.set(layout.width / 2, layout.footY);
}

async function loadModel() {
  const url = settings.model?.url || '';
  const key = `${url}|${settings.model?.path || ''}`;
  if (modelKey === key) { fitModel(); return; }
  modelKey = key; const generation = ++loadGeneration;
  if (model) { resetExpression(); application.stage.removeChild(model); model.destroy(); model = null; }
  modelExtras = { eyeIds: [], head: [], face: [], reactions: {} };
  $('fallback').hidden = false; $('live2d').hidden = true;
  if (!url) { if (settings.model?.error) speak(`先用小猫陪你。\n${settings.model.error}`, 20000); return; }
  try {
    if (!window.PIXI?.live2d?.Live2DModel || !window.Live2DCubismCore) throw new Error('缺少 Live2D 运行组件');
    if (!application) application = new PIXI.Application({ view: $('live2d'), width: layout.canvasWidth, height: layout.canvasHeight, resolution: Math.min(window.devicePixelRatio || 1, 2), autoDensity: true, backgroundAlpha: 0, antialias: true });
    const nextModel = await PIXI.live2d.Live2DModel.from(url, { autoInteract: false });
    const extras = await prepareModelExtras(nextModel, url);
    if (generation !== loadGeneration) { nextModel.destroy(); return; }
    model = nextModel; modelExtras = extras; settleAfterMotions(nextModel);
    // Runs after blinking/motions and before the frame is drawn, so closed eyes win.
    nextModel.internalModel?.on?.('beforeModelUpdate', () => {
      if (state?.is_sleeping !== true || model !== nextModel) return;
      const core = nextModel.internalModel.coreModel;
      for (const id of modelExtras.eyeIds) { try { core.setParameterValueById(id, 0); } catch {} }
    });
    baseWidth = model.internalModel?.width || model.width || 1;
    baseHeight = model.internalModel?.height || model.height || 1;
    application.stage.addChild(model); fitModel();
    $('live2d').hidden = false; $('fallback').hidden = true;
    application.ticker.maxFPS = 30;
    if (!application.renderer.listeners('postrender').includes(sampleHitPixel)) application.renderer.on('postrender', sampleHitPixel);
    applySleepState();
  } catch (error) {
    if (generation !== loadGeneration) return;
    $('fallback').hidden = false; $('live2d').hidden = true;
    speak(`模型加载失败，先用小猫陪你。\n${error.message}`, 20000);
    console.error('Live2D model loading failed:', error);
  }
}

// VTube Studio style models have readable names instead of standard parameters,
// motion groups and hit areas. Names decide first, from best to acceptable match.
const HAPPY = /(^|[^a-z])(happy|smil|joy|laugh|exc[ie]t)|开心|開心|高兴|笑/;
const EXPRESSION_NAMES = {
  feed: [/(^|[^a-z])(eat|food|rice|meal|snack)|吃|食|饭|飯/, /(^|[^a-z])(hungry|yum)|饿|餓/, HAPPY],
  clean: [/(^|[^a-z])(bath|clean|wash|bubble)|洗|泡/, /(^|[^a-z])(flower|sparkl|shin)|花|闪|閃/, HAPPY],
  play: [/(^|[^a-z])(shy|blush|tere)|害羞|脸红|臉紅|照れ/, /(^|[^a-z])(love|heart|kiss)|爱|愛|喜欢/, HAPPY],
  poke: [/(^|[^a-z])(shock|surpris|bang(?!s)|sweat|exclam)|惊|驚|汗/],
  wake: [HAPPY]
};
const MOTION_NAMES = {
  feed: /(^|[^a-z])(eat|feed|food)|吃|食/, clean: /(^|[^a-z])(clean|bath|wash)|洗/,
  play: /(^|[^a-z])(pat(?![a-z])|touch|nade)|摸|撫/, poke: /(^|[^a-z])(poke|tap|flick|surpris|shock)|戳|惊/,
  sleep: /(^|[^a-z])(sleep|doze)|睡|眠/, wake: /(^|[^a-z])(wake|awake|hello|greet|celebrat)|起床|醒/
};
// Never used as a reaction: angry or crying faces, and toggles that undress the model.
const UNWANTED = /(^|[^a-z])(angry|anger|rage|mad|sad|cry|tear|hurt|dead|cloth|(un)?dress|strip|naked|nude)|怒|生气|生氣|哭|泪|淚|难过|難過|伤心|傷心|脱|脫|衣/;
const HEAD_AREA = /head|face|頭|头|脸/i;
const words = name => String(name || '').replace(/([a-z\d])([A-Z])/g, '$1 $2').toLowerCase();
const pick = list => list[Math.floor(Math.random() * list.length)];

function playMotion(action) {
  if (!model) return false;
  const definitions = model.internalModel?.motionManager?.definitions || {}, groups = Object.keys(definitions);
  const patterns = {
    sleep: /sleep|rest|寝|眠/i, wake: /wake|awake|起床/i,
    walk: /walk|move|run|歩/i, idle: /^idle$|stand|待機/i,
    feed: /eat|feed|食/i, clean: /clean|bath|wash|洗/i,
    play: /tap.?body|touch|pat|摸/i, poke: /tap|touch|flick|戳/i
  };
  const group = groups.find(name => patterns[action]?.test(name));
  if (group) { Promise.resolve(model.motion(group)).catch(() => {}); return true; }
  // Such models often keep every motion in one unnamed group: go by file name.
  const wanted = MOTION_NAMES[action], choices = [];
  if (wanted) for (const name of groups) (Array.isArray(definitions[name]) ? definitions[name] : []).forEach((item, index) => {
    const file = words(String(item?.File || '').split('/').pop());
    if (wanted.test(file) && !UNWANTED.test(file)) choices.push([name, index]);
  });
  if (!choices.length) return false;
  Promise.resolve(model.motion(...pick(choices))).catch(() => {});
  return true;
}

// Without an idle motion nothing overwrites the last frame of a finished motion,
// so its props and effects would stay on screen. Ease them back to the defaults.
function settleAfterMotions(target) {
  const internal = target.internalModel, manager = internal?.motionManager, parameters = internal?.coreModel?.getModel?.()?.parameters;
  if (!parameters || manager?.definitions?.[manager.groups?.idle ?? 'Idle']?.length) return;
  let until = 0;
  manager.on('motionStart', () => { until = 0; });
  manager.on('motionFinish', () => { until = performance.now() + 500; });
  // Runs before the library saves the pose, so the change lasts beyond this frame.
  internal.on('afterMotionUpdate', () => {
    if (!until) return;
    const done = performance.now() >= until, { values, defaultValues } = parameters;
    for (let i = 0; i < values.length; i++) values[i] += (defaultValues[i] - values[i]) * (done ? 1 : 0.25);
    if (done) until = 0;
  });
}

// Classifies expressions without a telling name by their parameters: smiling
// mouth / smiling eyes / blush count as happy, a strongly downturned mouth
// (angry, crying, sulking) is never used for play. NaN means the expression
// moves no part of the face, e.g. an outfit or prop toggle, and is not used.
function expressionScore(parameters) {
  let score = 0, face = false;
  for (const parameter of Array.isArray(parameters) ? parameters : []) {
    const id = String(parameter?.Id || ''), value = Number(parameter?.Value) || 0;
    if (/Eye|Brow|Mouth|Smile|Tere|Blush|Cheek/i.test(id)) face = true;
    if (/MouthForm/i.test(id)) score += value;
    else if (/Smile|Tere|Blush|Cheek/i.test(id)) score += value * 0.5;
  }
  return face ? score : NaN;
}

// Models without a head hit area: the visible parts that swing along when the
// head tilts are the head. Long hair swings too, so the parts that open and
// close the eyes and mouth are kept as well: overHead() ends the head at the
// chin below them. Measured once, before the model is first drawn.
function findHeadParts(target, eyeIds) {
  const internal = target.internalModel, core = internal?.coreModel, raw = core?.getModel?.();
  if (!raw?.parameters || Object.keys(internal.hitAreas || {}).some(name => HEAD_AREA.test(name))) return { head: [], face: [] };
  const { ids, values, minimumValues, maximumValues } = raw.parameters, count = raw.drawables.count;
  const movedBy = test => {
    const used = Array.from(ids).flatMap((id, i) => test(id) ? [i] : []);
    const pose = source => { used.forEach((i, k) => { values[i] = source[k]; }); core.update(); return Array.from({ length: count }, (_, i) => core.getDrawableVertices(i).slice()); };
    const rest = used.map(i => values[i]), low = pose(used.map(i => minimumValues[i])), high = pose(used.map(i => maximumValues[i]));
    pose(rest);
    const shift = low.map((points, i) => core.getDrawableOpacity(i) > 0 && core.getDrawableDynamicFlagIsVisible(i)
      ? points.reduce((sum, value, k) => sum + Math.abs(value - high[i][k]), 0) / points.length : 0);
    const most = Math.max(...shift);
    return most > 0 ? shift.flatMap((value, i) => value >= most * 0.3 ? [i] : []) : [];
  };
  const eyes = movedBy(id => eyeIds.includes(id)), mouth = movedBy(id => /^param_?mouth_?open_?y$/i.test(id));
  return { head: movedBy(id => /^param_?angle_?z$/i.test(id)), face: eyes.length && mouth.length ? [...eyes, ...mouth] : [] };
}

async function prepareModelExtras(target, url) {
  const json = target.internalModel?.settings?.json || {};
  const blink = (Array.isArray(json.Groups) ? json.Groups : []).find(group => group?.Name === 'EyeBlink');
  const eyeIds = Array.isArray(blink?.Ids) && blink.Ids.length ? blink.Ids.filter(id => typeof id === 'string') : ['ParamEyeLOpen', 'ParamEyeROpen'];
  const expressions = Array.isArray(json.FileReferences?.Expressions) ? json.FileReferences.Expressions : [];
  const names = expressions.map(item => words(item?.Name || item?.File)), happy = [], mild = [], reactions = {};
  await Promise.all(expressions.map(async (item, index) => {
    if (UNWANTED.test(names[index])) return;
    try {
      const data = await (await fetch(new URL(item.File, url))).json();
      const score = expressionScore(data?.Parameters);
      if (score > 0.2) happy.push(index);
      if (score >= -0.5) mild.push(index);
    } catch { /* An unreadable expression is simply not used. */ }
  }));
  happy.sort((a, b) => a - b); mild.sort((a, b) => a - b);
  for (const [action, patterns] of Object.entries(EXPRESSION_NAMES)) {
    const named = patterns.map(pattern => names.flatMap((name, index) => pattern.test(name) && !UNWANTED.test(name) ? [index] : []));
    reactions[action] = named.find(pool => pool.length) || (action === 'poke' ? mild : happy);
  }
  return { eyeIds, ...findHeadParts(target, eyeIds), reactions };
}

function resetExpression() {
  clearTimeout(expressionTimer);
  try { model?.internalModel?.motionManager?.expressionManager?.resetExpression?.(); } catch {}
}

// Shows a reaction for a few seconds, then returns to the neutral face.
function showExpression(pool = []) {
  if (!model || !pool.length) return false;
  clearTimeout(expressionTimer);
  const target = model;
  Promise.resolve(target.expression(pick(pool))).catch(() => {});
  expressionTimer = setTimeout(() => { if (model === target) resetExpression(); }, 4000);
  return true;
}

function applySleepState(previousSleeping) {
  const sleeping = state?.is_sleeping === true;
  $('sleep-badge').hidden = !sleeping;
  $('fallback').classList.toggle('sleeping', sleeping);
  if (sleeping !== (previousSleeping === true)) playMotion(sleeping ? 'sleep' : 'wake');
  if (sleeping) {
    speechQueue.clearPassive(); resetExpression();
    // Head drops slightly while dozing; the eyes are closed in beforeModelUpdate.
    try { model?.internalModel?.focusController?.focus(0, -0.6); } catch {}
  } else if (previousSleeping === true) showExpression(modelExtras.reactions.wake);
}

function interactVisual(action = 'poke') {
  // A click shows the reaction at once; the server's echo of the same action must not replay it.
  const now = Date.now();
  if (lastVisual.action === action && now - lastVisual.at < 1500) return;
  lastVisual = { action, at: now };
  if (model) {
    playMotion(action);
    if (!state?.is_sleeping) showExpression(modelExtras.reactions[action]);
  } else {
    $('fallback').classList.remove('happy'); void $('fallback').offsetWidth; $('fallback').classList.add('happy');
  }
}

// Whether a point on the canvas is over the head found by findHeadParts().
function overHead(x, y) {
  const { head, face } = modelExtras;
  if (!head.length) return false;
  const around = parts => {
    const boxes = parts.map(index => model.internalModel.getDrawableBounds(index));
    return { left: Math.min(...boxes.map(box => box.x)), right: Math.max(...boxes.map(box => box.x + box.width)),
      top: Math.min(...boxes.map(box => box.y)), bottom: Math.max(...boxes.map(box => box.y + box.height)) };
  };
  const point = model.toModelPosition(new PIXI.Point(x, y)), area = around(head);
  if (face.length) { const features = around(face); area.bottom = Math.min(area.bottom, features.bottom + (features.bottom - features.top) / 2); }
  return point.x >= area.left && point.x <= area.right && point.y >= area.top && point.y <= area.bottom;
}

// Clicking the head pets (摸摸); anywhere else pokes. Live2D models report their
// own hit areas; the built-in cat's head is the upper part of the drawing.
function tapAction(event) {
  if (model && !$('live2d').hidden) {
    const rect = $('live2d').getBoundingClientRect(), x = event.clientX - rect.left, y = event.clientY - rect.top;
    try {
      const areas = model.hitTest(x, y) || [];
      if (areas.some(name => HEAD_AREA.test(String(name))) || overHead(x, y)) return 'play';
    } catch {}
    return 'poke';
  }
  const rect = $('fallback').querySelector('svg')?.getBoundingClientRect();
  return rect?.height && (event.clientY - rect.top) / rect.height < 0.64 ? 'play' : 'poke';
}

function scheduleChatter() {
  clearTimeout(chatterTimer);
  const seconds = Math.max(5, Math.min(86400, Number(config.chatter_interval_sec) || 90));
  chatterTimer = setTimeout(() => {
    const elapsed = Date.now() - Math.max(lastSpeech, lastInteraction);
    if (!companionFullscreen && !document.hidden && config.enable_chatter && !state?.is_sleeping && PetSpeech.speechAllowed(settings, 'chatter') && elapsed >= seconds * 1000 && !pointer) {
      const sleepy = state && state.energy < Number(config.sleepy_threshold ?? 20);
      const candidates = sleepy ? config.sleepy_lines : config.chatter_lines;
      const lines = Array.isArray(candidates) ? candidates.filter(line => typeof line === 'string' && line.trim()) : [];
      if (lines.length) speak(lines[Math.floor(Math.random() * lines.length)], undefined, sleepy ? 'sleepy' : 'chatter');
    }
    scheduleChatter();
  }, seconds * 1000);
}

// --- Click-through for transparent areas -----------------------------------
// The window is a rectangle, but only the painted model, the cat fallback, the
// bubble and the toolbar should take the mouse. Elsewhere clicks go to the
// desktop. While ignored, Electron still forwards mousemove so we can re-enable.
const HIT_RADIUS = 2, HIT_ALPHA = 12;
const hitPixels = new Uint8Array((HIT_RADIUS * 2 + 1) ** 2 * 4);
let hover = null, hitSample = null, passThroughSent = null;

function setPassThrough(ignore) {
  if (passThroughSent === ignore) return;
  passThroughSent = ignore;
  api.setMouseThrough(ignore).catch(() => { passThroughSent = null; });
}

function domHit(x, y) {
  const element = document.elementFromPoint(x, y);
  if (!element) return 'none';
  if (element.closest('#speech, .pet-toolbar')) return 'ui';
  // SVG shapes are hit only where painted; the <svg> box itself is transparent.
  if (element.closest('#fallback') && !$('fallback').hidden && element.closest('svg') && element.tagName.toLowerCase() !== 'svg') return 'ui';
  if (element === $('live2d') && model && !$('live2d').hidden) return 'canvas';
  return 'none';
}

function evaluateHover() {
  if (!hover || pointer) return;
  const hit = domHit(hover.x, hover.y);
  if (hit === 'canvas') { hitSample = { ...hover }; return; } // resolved after the next frame renders
  setPassThrough(hit === 'none');
}

// Runs right after PIXI draws a frame, while the drawing buffer is still valid.
function sampleHitPixel() {
  if (!hitSample || !application) return;
  const sample = hitSample; hitSample = null;
  const canvas = $('live2d'), rect = canvas.getBoundingClientRect(), gl = application.renderer.gl;
  const resolution = application.renderer.resolution;
  const px = Math.floor((sample.x - rect.left) * resolution) - HIT_RADIUS;
  const py = canvas.height - Math.floor((sample.y - rect.top) * resolution) - 1 - HIT_RADIUS;
  let painted = false;
  try {
    gl.readPixels(px, py, HIT_RADIUS * 2 + 1, HIT_RADIUS * 2 + 1, gl.RGBA, gl.UNSIGNED_BYTE, hitPixels);
    for (let index = 3; index < hitPixels.length; index += 4) if (hitPixels[index] > HIT_ALPHA) { painted = true; break; }
  } catch { painted = true; }
  if (!pointer) setPassThrough(!painted);
}

document.addEventListener('mousemove', event => { hover = { x: event.clientX, y: event.clientY }; evaluateHover(); });

// Gaze follows the cursor across the whole screen (positions come from main).
function lookAt(x, y) {
  if (!model || state?.is_sleeping) return;
  const rect = $('live2d').getBoundingClientRect();
  model.focus(x - rect.left, y - rect.top);
}

$('dismiss-speech').addEventListener('click', () => speechQueue.dismiss());
$('next-speech').addEventListener('click', () => speechQueue.dismiss());
$('speech').addEventListener('mouseenter', () => { speechHovered = true; pauseSpeech(); });
$('speech').addEventListener('mouseleave', () => { speechHovered = false; pauseSpeech(); });
$('open-control').addEventListener('click', () => api.openControl().catch(error => speak(error.message)));
$('pet-stage').addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  pointer = { x: event.screenX, y: event.screenY, moved: false, action: tapAction(event) };
  event.currentTarget.setPointerCapture(event.pointerId);
  lastInteraction = Date.now();
  api.dragStart().catch(error => speak(error.message));
});
$('pet-stage').addEventListener('pointermove', event => {
  if (pointer && Math.hypot(event.screenX - pointer.x, event.screenY - pointer.y) > 4) pointer.moved = true;
  if (!pointer) lookAt(event.clientX, event.clientY);
});
function stopPointer(event) {
  if (!pointer) return;
  const clicked = !pointer.moved && event.type === 'pointerup', action = pointer.action || 'poke'; pointer = null;
  api.dragStop().catch(() => {}); api.petActive().catch(() => {});
  if (clicked) {
    if (clickTimer) { clearTimeout(clickTimer); clickTimer = null; api.openQuickChat().catch(error => speak(error.message)); }
    else clickTimer = setTimeout(() => {
      clickTimer = null; interactVisual(action);
      api.action(action).catch(error => speak(error.message));
    }, 270);
  }
}
$('pet-stage').addEventListener('pointerup', stopPointer);
$('pet-stage').addEventListener('pointercancel', stopPointer);
$('pet-stage').addEventListener('lostpointercapture', stopPointer);
$('pet-stage').addEventListener('contextmenu', event => { event.preventDefault(); api.openControl().catch(error => speak(error.message)); });
window.addEventListener('blur', () => { if (pointer) { pointer = null; api.dragStop().catch(() => {}); } });
document.addEventListener('visibilitychange', () => { pauseSpeech(); if (application) document.hidden ? application.stop() : application.start(); });

api.onUpdate(message => {
  if (message.type === 'speak') { speak(message.text, undefined, message.source, message.request_id, message.silent); if (['feed', 'play', 'poke', 'clean'].includes(message.source)) interactVisual(message.source); }
  else if (message.type === 'state') { const sleeping = state?.is_sleeping; state = message.data; applySleepState(sleeping); }
  else if (message.type === 'config') { config = message.data; scheduleChatter(); }
  else if (message.type === 'settings') { settings = message.data; speechQueue.setPolicy(settings); applyLayout(settings.layout); loadModel(); }
  else if (message.type === 'layout') applyLayout(message.data);
  else if (message.type === 'gaze') { if (!pointer && Number.isFinite(message.x) && Number.isFinite(message.y)) lookAt(message.x, message.y); }
  else if (message.type === 'motion') playMotion(message.state);
  else if (message.type === 'companion_mode') applyCompanionMode(message.data);
  else if (message.type === 'notice') speak(message.text);
  else if (message.type === 'status') { $('pet-status').className = message.data.phase; $('pet-status').title = message.data.message; }
});
api.snapshot().then(data => {
  settings = data.settings; config = data.config; state = data.state;
  if (data.companionMode) applyCompanionMode(data.companionMode);
  speechQueue.setPolicy(settings); applyLayout(settings.layout); applySleepState();
  $('pet-status').className = data.status.phase; $('pet-status').title = data.status.message;
  loadModel(); scheduleChatter();
}).catch(error => speak(error.message));
