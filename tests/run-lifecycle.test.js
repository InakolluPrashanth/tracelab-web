const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const runStart = html.indexOf('async function runProgram(');
const runEnd = html.indexOf('\nfunction mismatch', runStart);
assert.notEqual(runStart, -1, 'the page must define runProgram');
assert.notEqual(runEnd, -1, 'runProgram must end before mismatch detection');
const runSource = html.slice(runStart, runEnd);
const changedStart = html.indexOf('function invalidateCurrentRun(){');
const changedEnd = html.indexOf('\nfunction stop()', changedStart);
assert.notEqual(changedStart, -1, 'the page must define sourceChanged');
assert.notEqual(changedEnd, -1, 'sourceChanged must end before stop');
const changedSource = html.slice(changedStart, changedEnd);

function makeHarness(remote) {
  const classList = { add() {}, remove() {}, toggle() {} };
  const elements = {
    '#run': { disabled: false },
    '#stopRun': { hidden: true },
    '#sendInput': {}, '#runRaw': {}, '#rawInput': {}, '#rawMode': {},
    '#language': { value: 'c' },
    '#code': { value: 'int main(){ return 0; }' },
    '#output': { textContent: 'older result' },
    '#inputPanel': { classList },
    '#status': { textContent: '', classList },
    '#play': { textContent: '', classList }
  };
  const context = {
    $, elements, currentKind: 'generic', LABELS: { c: 'C' },
    clearTimeout, setTimeout: () => 0, traceRefresh: null, dryViewer:{busy(){},reset(){},pause(){}}, AbortController, stdinStored: false, inputCollectionActive: false, inputPromptSteps: [],
    WANDBOX_RUNTIMES: { c: 'C' },
    showSidePanel() {}, stop() {}, buildTrace: () => [], setFlow() {}, render() {},
    explainLogic() {}, mismatch: () => null,
    prepareProgramInput: () => ({ ok: true, values: [] }),
    remote, hidePreview() {}, cleanOutput: output => output,
    status: (text, isError = false) => {
      elements['#status'].textContent = text;
      elements['#status'].isError = isError;
    }
  };
  function $(selector) { return elements[selector]; }
  vm.createContext(context);
  vm.runInContext('var sourceRevision=0,activeRunId=0,activeRunController=null,step=0,steps=[];' + changedSource + '\n' + runSource, context);
  return { context, elements };
}

test('clears the old result as soon as the source is edited', () => {
  const harness = makeHarness(async () => ({ ok: true, output: 'unused' }));
  harness.context.sourceChanged();
  assert.equal(harness.context.sourceRevision, 1);
  assert.match(harness.elements['#output'].textContent, /code changed/i);
  assert.match(harness.elements['#status'].textContent, /ready to run/i);
});

test('discards an in-flight compiler result if the editor changes', async () => {
  let finishRemote;
  let runSignal;
  const harness = makeHarness((_lang, _code, _label, _inputs, signal) => {
    runSignal = signal;
    return new Promise(resolve => { finishRemote = resolve; });
  });
  const run = harness.context.runProgram();
  assert.equal(harness.elements['#run'].disabled, true);

  harness.elements['#code'].value = 'int main(){ return 7; }';
  harness.context.sourceChanged();
  assert.equal(runSignal.aborted, true, 'the stale browser request should be cancelled');
  assert.equal(harness.elements['#run'].disabled, false, 'the new code can run immediately');
  finishRemote({ ok: true, output: 'result from the older source' });
  await run;

  assert.match(harness.elements['#output'].textContent, /source changed while this run was in progress/i);
  assert.doesNotMatch(harness.elements['#output'].textContent, /older source/);
  assert.equal(harness.elements['#run'].disabled, false);
});

test('allows the edited source to compile and show output on the next run', async () => {
  const harness = makeHarness(async (_lang, code) => ({
    ok: true,
    output: code.includes('return 7') ? 'The value is 7' : 'The value is 0'
  }));
  harness.elements['#code'].value = 'int main(){ return 7; }';
  harness.context.sourceChanged();
  await harness.context.runProgram();

  assert.equal(harness.elements['#output'].textContent, 'The value is 7');
  assert.match(harness.elements['#status'].textContent, /executed with Wandbox/i);
  assert.equal(harness.elements['#run'].disabled, false);
});

test('ignores keyboard-triggered run attempts while a compile is active', async () => {
  let calls = 0;
  const harness = makeHarness(async () => { calls++; return { ok: true, output: 'done' }; });
  harness.elements['#run'].disabled = true;
  await harness.context.runProgram();
  assert.equal(calls, 0);
});

test('stopping a slow run allows an immediate retry and blocks stale output', async () => {
  let finish;
  const h=makeHarness(()=>new Promise(resolve=>{finish=resolve;}));
  const slow=h.context.runProgram();
  assert.equal(h.elements['#stopRun'].hidden,false);
  h.context.cancelRun();
  assert.equal(h.elements['#run'].disabled,false);
  assert.equal(h.elements['#stopRun'].hidden,true);
  h.context.remote=async()=>({ok:true,output:'fresh'});
  await h.context.runProgram();
  finish({ok:true,output:'late'});
  await slow;
  assert.equal(h.elements['#output'].textContent,'fresh');
});

test('both deployments serve the same working scripts', () => {
  const renderHtml=fs.readFileSync(path.join(__dirname,'..','public','index.html'),'utf8');
  assert.equal(html===renderHtml,true);
  const scripts=[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length);
  for (const [,source] of scripts) new vm.Script(source);
});

test('linear search keeps the user’s order and long lists skip quadratic tracing', () => {
  const context = {LABELS:{c:'C'},$:()=>({value:'c'})};
  vm.runInNewContext(html.slice(html.indexOf('function makeStep('),html.indexOf('function simpleAssignment(')),context);
  const steps=context.dsaTrace('int a[]={9,3,7}; int target=9;', 'linear');
  assert.match(steps.at(-1).note,/index 0/);
  assert.equal(context.dsaTrace('a=[' + Array(120).fill('4').join(',') + ']', 'bubble'),null);
});

test('guided input waits for all answers, records once and clears the replay on edit', async () => {
  let runs = 0;
  const {context, elements} = makeHarness(async () => {
    runs++;
    return {ok: true, output: 'ordinary run'};
  });
  const viewer = context.dryViewer;
  viewer.reset = () => { viewer.requested = false; viewer.result = null; };
  viewer.message = text => { viewer.hint = text; };
  const answers = ['5', '4'];
  let calls = 0;
  context.recordDryRun = async (lang, source, label, inputs, signal, current) => {
    assert.equal(current(), true);
    assert.equal(signal.aborted, false);
    assert.equal(source, elements['#code'].value);
    assert.equal(lang, 'c');
    assert.deepEqual(inputs, answers);
    calls++;
    viewer.result = 'recorded';
  };
  context.prepareProgramInput = () => ({ok: false});
  await context.runProgram(false, true);
  assert.equal(viewer.requested, true);
  assert.match(viewer.hint, /inputs/);
  assert.equal(calls, 0);
  assert.equal(elements['#run'].disabled, false);
  context.prepareProgramInput = () => ({ok: true, values: answers});
  await context.runProgram(true, viewer.requested);
  assert.equal(viewer.result, 'recorded');
  assert.equal(viewer.requested, false);
  assert.equal(runs, 0);
  elements['#code'].value = 'int main(){int n=7;return 0;}';
  context.sourceChanged();
  assert.equal(viewer.result, null);
  await context.runProgram();
  assert.equal(calls, 1);
  assert.equal(runs, 1);
  assert.equal(elements['#output'].textContent, 'ordinary run');
});
