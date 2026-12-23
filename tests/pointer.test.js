'use strict';

// Click-through on transparent pixels and screen-wide gaze in the pet window.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const tick = () => new Promise(resolve => setImmediate(resolve));
const source = file => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');

// Haru-like expressions: smiling mouth, angry/crying, smiling eyes, sulking.
const EXPRESSIONS = {
  'exp/F01.exp3.json': [{ Id: 'ParamMouthForm', Value: 0.27 }],
  'exp/F03.exp3.json': [{ Id: 'ParamMouthForm', Value: -2 }, { Id: 'ParamMouthOpenY', Value: 1 }],
  'exp/F05.exp3.json': [{ Id: 'ParamEyeLOpen', Value: 0, Blend: 'Multiply' }, { Id: 'ParamEyeLSmile', Value: 1 }, { Id: 'ParamEyeRSmile', Value: 1 }],
  'exp/F06.exp3.json': [{ Id: 'ParamEyeLOpen', Value: 2, Blend: 'Multiply' }, { Id: 'ParamMouthForm', Value: -0.4 }]
};

const TAP_MOTIONS = { Idle: [{}], TapBody: [{}] };
const named = (...names) => Object.fromEntries(names.map((name, i) => [`${name}.exp3.json`, [{ Id: `ParamExpression${i}`, Value: 1 }]]));

// Five parts: the head (0) swings with the head angle, the body (1) barely moves,
// a hidden part (2) swings the most and must be ignored; the eyes (3) and the
// mouth (4) open and close.
function fakeCore() {
  const parameters = { ids: ['ParamAngleX', 'ParamAngleZ', 'ParamProp', 'EyeL', 'ParamMouthOpenY'], values: [0, 0, 0, 1, 0], defaultValues: [0, 0, 0, 1, 0], minimumValues: [-30, -30, 0, 0, 0], maximumValues: [30, 30, 1, 1, 1] };
  const follows = [[1, 1], [1, 0.1], [1, 5], [3, 1], [4, 1]];
  return { parameters, update() {}, getModel: () => ({ parameters, drawables: { count: follows.length } }),
    getDrawableVertices: i => [parameters.values[follows[i][0]] * follows[i][1], 0], getDrawableOpacity: i => i === 2 ? 0 : 1, getDrawableDynamicFlagIsVisible: () => true };
}

async function petPage(t, { live2d = false, alpha = 0, hitAreas = [], files = EXPRESSIONS, definitions = TAP_MOTIONS, core = {}, modelError } = {}) {
  const listeners = [], through = [], focus = [], actions = [], expressions = [], params = [], motions = [], looks = [];
  let resets = 0;
  const dom = new JSDOM(source('pet.html'), { url: 'https://pet.local/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  t.after(() => w.close());
  w.setInterval = () => 0;
  const renderer = {
    handlers: {}, resolution: 1, alpha,
    on(name, fn) { (this.handlers[name] ||= []).push(fn); },
    listeners(name) { return this.handlers[name] || []; },
    resize() {},
    gl: { RGBA: 1, UNSIGNED_BYTE: 2, readPixels(x, y, width, height, format, type, pixels) { for (let i = 3; i < pixels.length; i += 4) pixels[i] = renderer.alpha; } }
  };
  let model = null;
  if (live2d) {
    const vector = { set() {} }, handlers = {};
    const json = { Groups: [{ Name: 'EyeBlink', Ids: ['EyeL', 'EyeR'] }], FileReferences: { Expressions: Object.keys(files).map(File => ({ File })) } };
    const motionHandlers = {};
    model = { internalModel: { width: 300, height: 400, settings: { json },
      motionManager: { definitions, groups: { idle: 'Idle' }, on: (name, fn) => { motionHandlers[name] = fn; }, emit: name => motionHandlers[name]?.(), expressionManager: { resetExpression: () => { resets++; } } },
      getDrawableBounds: i => [{ x: 50, y: 20, width: 100, height: 100 }, { x: 60, y: 120, width: 80, height: 180 }, null, { x: 70, y: 60, width: 60, height: 15 }, { x: 90, y: 90, width: 20, height: 10 }][i],
      focusController: { focus: (x, y) => looks.push([x, y]) },
      coreModel: { ...core, setParameterValueById: (id, value) => params.push([id, value]) },
      on: (name, fn) => { (handlers[name] ||= []).push(fn); }, emit: name => (handlers[name] || []).forEach(fn => fn()) },
      scale: vector, anchor: vector, position: vector, hitTest: () => hitAreas,
      destroy() {}, focus: (x, y) => focus.push([x, y]), toModelPosition: point => point, motion: async (group, index) => { motions.push(index === undefined ? group : `${group}#${index}`); }, expression: async index => { expressions.push(index); } };
    w.fetch = async url => ({ json: async () => ({ Parameters: files[decodeURIComponent(String(url).replace('petmodel://local/', ''))] }) });
    w.PIXI = { Point: class { constructor(x, y) { this.x = x; this.y = y; } }, Application: class { constructor() { this.stage = { addChild() {}, removeChild() {} }; this.renderer = renderer; this.ticker = {}; } stop() {} start() {} },
      live2d: { Live2DModel: { from: async () => model } } };
    w.Live2DCubismCore = {};
  }
  w.petAPI = {
    onUpdate: fn => listeners.push(fn),
    snapshot: async () => ({ settings: { model: live2d ? { url: 'petmodel://local/a.model3.json', path: 'a' } : { url: '', error: modelError } }, status: { phase: 'online' }, state: { is_sleeping: false }, config: {} }),
    setMouseThrough: async ignore => { through.push(ignore); return ignore; },
    openControl: async () => {}, openQuickChat: async () => {}, dragStart: async () => {}, dragStop: async () => {}, petActive: async () => {}, action: async action => { actions.push(action); }
  };
  w.eval(source('speech_queue.js'));
  w.eval(source('pet.js'));
  for (let i = 0; i < 5; i++) await tick();
  const byId = id => w.document.getElementById(id);
  let under = null;
  w.document.elementFromPoint = () => under;
  return {
    w, byId, through, focus, renderer, actions, expressions, params, motions, looks, model, resets: () => resets,
    emit: message => listeners.forEach(fn => fn(message)),
    async click(target = byId('pet-stage'), x = 100, y = 100) {
      target.setPointerCapture = () => {};
      target.dispatchEvent(new w.PointerEvent('pointerdown', { button: 0, clientX: x, clientY: y, screenX: x, screenY: y, bubbles: true }));
      target.dispatchEvent(new w.PointerEvent('pointerup', { button: 0, clientX: x, clientY: y, screenX: x, screenY: y, bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 320));
    },
    hover(element, x = 100, y = 200) { under = element; w.document.dispatchEvent(new w.MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true })); },
    render() { renderer.listeners('postrender').forEach(fn => fn()); }
  };
}

test('fallback cat takes the mouse only on painted shapes and reports changes once', async t => {
  const page = await petPage(t);
  const svg = page.byId('fallback').querySelector('svg'), shape = svg.querySelector('ellipse');
  page.hover(shape); assert.deepEqual(page.through, [false]);
  page.hover(svg); assert.deepEqual(page.through, [false, true]);
  page.hover(page.byId('pet-stage')); assert.deepEqual(page.through, [false, true], 'unchanged decisions are not resent');
  page.hover(page.byId('open-control')); assert.deepEqual(page.through, [false, true, false]);
});

test('speech bubble stays interactive while transparent window areas pass through', async t => {
  const page = await petPage(t);
  page.hover(null); assert.deepEqual(page.through, [true]);
  page.hover(page.byId('speech-text')); assert.deepEqual(page.through, [true, false]);
});

test('Live2D hit testing waits for the rendered frame and follows pixel alpha', async t => {
  const page = await petPage(t, { live2d: true, alpha: 0 });
  const canvas = page.byId('live2d');
  assert.equal(canvas.hidden, false);
  assert.equal(page.renderer.listeners('postrender').length, 1);
  page.hover(canvas); assert.deepEqual(page.through, [], 'canvas decisions wait for a rendered frame');
  page.render(); assert.deepEqual(page.through, [true]);
  page.renderer.alpha = 255;
  page.hover(canvas); page.render(); assert.deepEqual(page.through, [true, false]);
  page.render(); assert.deepEqual(page.through, [true, false], 'no sample is read without a new hover');
});

test('dragging never turns on click-through mid-gesture', async t => {
  const page = await petPage(t, { live2d: true, alpha: 255 });
  const stage = page.byId('pet-stage');
  stage.setPointerCapture = () => {};
  stage.dispatchEvent(new page.w.PointerEvent('pointerdown', { button: 0, screenX: 5, screenY: 5, bubbles: true }));
  page.renderer.alpha = 0;
  page.hover(null); page.render();
  assert.deepEqual(page.through, []);
});

test('screen-wide gaze focuses the model relative to the canvas and rests while asleep', async t => {
  const page = await petPage(t, { live2d: true });
  page.emit({ type: 'gaze', x: -300, y: 40 });
  assert.deepEqual(page.focus, [[-300, 40]]);
  page.emit({ type: 'state', data: { is_sleeping: true } });
  page.emit({ type: 'gaze', x: 10, y: 10 });
  page.emit({ type: 'gaze', x: 'bad', y: 10 });
  assert.deepEqual(page.focus, [[-300, 40]]);
});

test('expressions are classified from their parameters: play is happy, poke is never angry', async t => {
  const page = await petPage(t, { live2d: true });
  // Index order: F01 smile (0), F03 angry (1), F05 smiling eyes (2), F06 surprised (3).
  for (let i = 0; i < 20; i++) { page.emit({ type: 'speak', text: '好', source: i % 2 ? 'feed' : 'clean' }); page.w.Date.now = (() => { const now = Date.now() + (i + 1) * 2000; return () => now; })(); }
  assert.ok(page.expressions.length > 0);
  assert.ok(page.expressions.every(index => [0, 2].includes(index)), `happy reactions only: ${page.expressions}`);
  page.expressions.length = 0;
  for (let i = 0; i < 20; i++) { page.emit({ type: 'speak', text: '呀', source: 'poke' }); page.w.Date.now = (() => { const now = Date.now() + (i + 50) * 2000; return () => now; })(); }
  assert.ok(page.expressions.every(index => index !== 1), 'the angry/crying face is never used for a poke');
  assert.ok(page.motions.includes('TapBody'), 'models with a tap motion still play it');
});

test('a reaction from a click is not replayed by the server echo of the same action', async t => {
  const page = await petPage(t, { live2d: true, hitAreas: ['Body'] });
  await page.click();
  assert.deepEqual(page.actions, ['poke']);
  assert.equal(page.expressions.length, 1);
  page.emit({ type: 'speak', text: '呀！', source: 'poke', request_id: 'r1' });
  assert.equal(page.expressions.length, 1);
});

test('clicking a Live2D head pets and clicking the body pokes', async t => {
  const head = await petPage(t, { live2d: true, hitAreas: ['Head'] });
  await head.click(); assert.deepEqual(head.actions, ['play']);
  const body = await petPage(t, { live2d: true, hitAreas: [] });
  await body.click(); assert.deepEqual(body.actions, ['poke']);
});

test('clicking the built-in cat head pets and its body pokes', async t => {
  const page = await petPage(t);
  const svg = page.byId('fallback').querySelector('svg');
  svg.getBoundingClientRect = () => ({ left: 0, top: 100, width: 284, height: 318 });
  await page.click(page.byId('pet-stage'), 140, 150); assert.deepEqual(page.actions, ['play']);
  await page.click(page.byId('pet-stage'), 140, 390); assert.deepEqual(page.actions, ['play', 'poke']);
});

test('sleeping closes the eyes every frame, drops the head and wakes with a smile', async t => {
  const page = await petPage(t, { live2d: true });
  page.model.internalModel.emit('beforeModelUpdate');
  assert.deepEqual(page.params, [], 'awake eyes are left to blinking');
  const resets = page.resets();
  page.emit({ type: 'state', data: { is_sleeping: true } });
  assert.ok(page.resets() > resets, 'any reaction face is cleared when falling asleep');
  assert.deepEqual(page.looks.at(-1), [0, -0.6]);
  page.model.internalModel.emit('beforeModelUpdate');
  assert.deepEqual(page.params, [['EyeL', 0], ['EyeR', 0]]);
  page.emit({ type: 'speak', text: '好吃', source: 'feed' });
  assert.equal(page.expressions.length, 0, 'no reaction faces while asleep');
  page.emit({ type: 'state', data: { is_sleeping: false } });
  assert.ok([0, 2].includes(page.expressions.at(-1)), 'waking up shows a happy face');
  page.params.length = 0; page.model.internalModel.emit('beforeModelUpdate');
  assert.deepEqual(page.params, []);
});

// Replays one action many times, far enough apart not to count as an echo.
function react(page, action, times = 30) {
  page.expressions.length = 0; page.motions.length = 0;
  for (let i = 0; i < times; i++) {
    const now = page.w.Date.now() + 2000; page.w.Date.now = () => now;
    page.emit({ type: 'speak', text: '好', source: action });
  }
  return [...new Set(page.expressions)].sort((a, b) => a - b);
}

test('models with readable expression names react by name, never angry, crying or undressed', async t => {
  const files = named('cloth off', 'emote-angry', 'emote-shy', 'emote-shy2', 'face-sad', 'face-shock', 'hand-rice', 'mark-flower', 'mark-sweat', 'mark-music', 'bangs', 'undress smile');
  const page = await petPage(t, { live2d: true, files, definitions: { '': [{ File: 'motion-weapon.motion3.json' }] } });
  assert.deepEqual(react(page, 'play'), [2, 3], 'petting is shy');
  assert.deepEqual(react(page, 'poke'), [5, 8], 'poking is startled');
  assert.deepEqual(react(page, 'feed'), [6]);
  assert.deepEqual(react(page, 'clean'), [7]);
  assert.deepEqual(page.motions, [], 'an unrelated motion is not used');
  const chinese = await petPage(t, { live2d: true, files: named('生气', '吃饭', '害羞', '脱衣服', '惊讶') });
  assert.deepEqual([react(chinese, 'feed'), react(chinese, 'play'), react(chinese, 'poke')], [[1], [2], [4]]);
});

test('expressions that match no name and move no part of the face are left alone', async t => {
  const page = await petPage(t, { live2d: true, files: named('glasses', 'jacket') });
  for (const action of ['feed', 'clean', 'play', 'poke']) assert.deepEqual(react(page, action), []);
});

test('motions in an unnamed group are chosen by file name, and waking needs a real nap first', async t => {
  const definitions = { '': [{ File: 'm/motion-weapon.motion3.json' }, { File: 'm/motion-celebrate.motion3.json' }, { File: 'm/wake cloth off.motion3.json' }] };
  const page = await petPage(t, { live2d: true, definitions });
  page.emit({ type: 'state', data: { mood: 80 } });
  assert.deepEqual(page.motions, [], 'nothing plays on load or without a sleep state');
  page.emit({ type: 'state', data: { is_sleeping: true } });
  page.emit({ type: 'state', data: { is_sleeping: false } });
  assert.deepEqual(page.motions, ['#1']);
});

test('without head hit areas the parts that follow the head angle count as the head', async t => {
  const core = fakeCore(), page = await petPage(t, { live2d: true, core });
  assert.deepEqual(core.parameters.values, [0, 0, 0, 1, 0], 'measuring leaves the pose untouched');
  await page.click(page.byId('pet-stage'), 100, 60); assert.deepEqual(page.actions, ['play']);
  await page.click(page.byId('pet-stage'), 100, 200); assert.deepEqual(page.actions, ['play', 'poke']);
  await page.click(page.byId('pet-stage'), 20, 60); assert.deepEqual(page.actions, ['play', 'poke', 'poke']);
});

test('long hair that swings along ends the head at the chin', async t => {
  const longHair = async core => {
    const page = await petPage(t, { live2d: true, core }), { internalModel } = page.model, bounds = internalModel.getDrawableBounds;
    internalModel.getDrawableBounds = i => i ? bounds(i) : { x: 50, y: 20, width: 100, height: 300 };
    return page;
  };
  const page = await longHair(fakeCore());
  await page.click(page.byId('pet-stage'), 100, 115); assert.deepEqual(page.actions, ['play']);
  await page.click(page.byId('pet-stage'), 100, 200); assert.deepEqual(page.actions, ['play', 'poke']);
  const core = fakeCore(); core.parameters.ids[4] = 'ParamOther';
  const faceless = await longHair(core);
  await faceless.click(faceless.byId('pet-stage'), 100, 200); assert.deepEqual(faceless.actions, ['play'], 'without a known face the chin is not guessed');
});

test('props of a finished motion fade out when the model has no idle motion', async t => {
  const core = fakeCore(), page = await petPage(t, { live2d: true, core, definitions: { '': [{ File: 'party.motion3.json' }] } });
  let clock = 1000; Object.defineProperty(page.w.performance, 'now', { configurable: true, value: () => clock });
  const { internalModel } = page.model, frame = () => internalModel.emit('afterMotionUpdate');
  core.parameters.values[2] = 1; frame();
  assert.equal(core.parameters.values[2], 1, 'a running motion is not disturbed');
  internalModel.motionManager.emit('motionFinish'); frame();
  assert.ok(core.parameters.values[2] > 0 && core.parameters.values[2] < 1, 'fades instead of jumping');
  clock += 600; frame(); assert.equal(core.parameters.values[2], 0);
  core.parameters.values[2] = 1; frame();
  assert.equal(core.parameters.values[2], 1, 'later poses are left alone');
});

test('a missing model file is explained instead of silently showing the cat', async t => {
  const page = await petPage(t, { modelError: '模型无法载入：找不到这个模型文件，请重新选择。' });
  assert.match(page.byId('speech-text').textContent, /小猫[^]*找不到这个模型文件/);
});
