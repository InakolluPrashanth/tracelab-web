const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const dry = require('../public/dry-run.js');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const html = read('public/index.html');
const mask = vm.runInNewContext(html.slice(html.indexOf('function stripCodeStringsAndComments'), html.indexOf('function inputReads')) + ';stripCodeStringsAndComments');
const prepare = (lang, source) => dry.prepare(lang,source,mask);
const line = (plan,site,index,value) => plan.marker + site + ':' + index + ':' + value + '\n';

test('both deployment directories have the same recorder and the editor loads it', () => {
  assert.equal(read('dry-run.js')===read('public/dry-run.js'),true);
  assert.match(html, /<script src="\.\/dry-run\.js\?v=\d+"><\/script>/);
  assert.equal(dry.supported('javascript'),true);
  assert.equal(dry.supported('python'),true);
});

test('records a swap with a grouped declaration and preserves unrelated stderr', () => {
  const plan=prepare('c','int main(){\n int a=5,b=4;\n int temp=a;\n a=b;\n b=temp;\n}');
  assert.deepEqual(plan.sites.map(s=>s.line),[2,2,3,4,5]);
  const stderr='warning\n'+['5','4','5','4','5'].map((v,i)=>line(plan,i,-1,v)).join('')+'done\n';
  const result=dry.decode(plan,stderr);
  assert.equal(result.stderr,'warning\ndone\n');
  assert.deepEqual(result.frames.map(f=>f.values),[
    {a:'5',b:'4'},{a:'5',b:'4',temp:'5'},{a:'4',b:'4',temp:'5'},{a:'4',b:'5',temp:'5'}
  ]);
  assert.equal(dry.explain(result.frames[2],result.frames[1].values,dry.changes(result.frames[1].values,result.frames[2].values)),'Copy b (4) into a in place of 5.');
});

test('never reads uninitialized array storage and guards failed input', () => {
  const plan=prepare('c','int main(){int a[3];for(int i=0;i<3;i++)scanf("%d",&a[i]);}');
  assert.match(plan.code,/if\(\(scanf\("%d",&a\[i\]\)\)==1\)/);
  assert.doesNotMatch(plan.code,/sizeof\(a\)/);
  const data=dry.decode(plan,line(plan,0,-1,0)+line(plan,1,0,9)+line(plan,0,-1,1)+line(plan,1,1,-4));
  assert.deepEqual(data.frames[1].values.a,['9',null,null]);
  assert.deepEqual(data.frames[3].values.a,['9','-4',null]);
  assert.deepEqual(dry.changes(data.frames[2].values,data.frames[3].values),[{name:'a',index:1,old:null,value:'-4'}]);
});

test('array subscripts with increments run once and simple offsets are recorded', () => {
  const plan=prepare('c','int main(){int a[4]={0};int i=0;a[i++]=7;a[i+1]=4;}');
  assert.equal(plan.code.match(/i\+\+/g).length,1);
  assert.match(plan.code,/a\[i-1\]/);
  assert.equal(plan.sites.at(-1).name,'a');
  assert.equal(plan.sites.at(-1).code,'a[i+1]=4;');
  const tricky=prepare('c','int main(){int a[3]={0}; a[lookup()]=1;}');
  assert.equal(tricky.code.match(/lookup\(\)/g).length,1);
  assert.equal(tricky.skipped,true);
});

test('preserves branches and ignores instrumentation-like comments and strings', () => {
  const plan=prepare('cpp','int main(){/* int b=1; */ int x=0; if(x) x=2; else x=3; std::cout << "x=5;";}');
  assert.equal(plan.sites.length,3);
  assert.match(plan.code,/if\(x\) \{x=2;.*\} else \{x=3;/);
  assert.doesNotMatch(plan.code,/TL\w+.*\(b\)/);
});

test('Java enhanced for and C++ range loops track their item and sum', () => {
  for(const [lang,code] of [
    ['java','class Main {public static void main(String[] args) throws Exception {int[] a={1,2};int sum=0;for(int item:a)sum+=item;}}'],
    ['cpp','int main(){int a[]={1,2};int sum=0;for(int item:a)sum+=item;}']
  ]) {
    const plan=prepare(lang,code);
    assert.deepEqual(plan.sites.slice(-2).map(s=>s.name),['item','sum']);
    assert.match(plan.code,/for\(int item:a\)\{/);
    assert.equal(plan.sites.at(-2).loop,true);
  }
});

test('limits recording without cutting the program output', () => {
  const plan=prepare('c','int main(){int n=0;n++;}');
  const result=dry.decode(plan,Array.from({length:410},(_,i)=>line(plan,1,-1,i)).join('')+'done');
  assert.equal(result.frames.length,200);
  assert.equal(result.limited,true);
  assert.equal(result.stderr,'done');
  assert.equal(result.frames.at(-1).values.n,'199');
});

test('Python decodes line numbers and locals separately from program output', () => {
  const source='x=int(input("value"))\ny=x+4';
  const result=dry.pythonResult(source,JSON.stringify([[[1,'<module>',{x:'5'}],[2,'<module>',{x:'5',y:'9'}]],[false,false,false]]));
  const [a,b]=result.frames;
  assert.equal(b.code,'y=x+4');
  assert.equal(dry.explain(b,a.values,dry.changes(a.values,b.values)),'5 + 4 = 9. Store 9 in y.');
  assert.match(prepare('python',source).code,/sys\.settrace\(old\)/);
});

test('an explanation uses arithmetic only if the observed result agrees', () => {
  const before={a:['5','7'],i:'1',sum:'4'};
  const frame={code:'sum += a[i];',values:{...before,sum:'11'}};
  assert.equal(dry.explain(frame,before,dry.changes(before,frame.values)),'4 + 7 = 11. Store 11 in sum.');
  frame.values.sum='91';
  assert.doesNotMatch(dry.explain(frame,before,dry.changes(before,frame.values)),/4 \+ 7/);
});

test('unsupported and incomplete sources give guidance instead of invented values', () => {
  assert.match(prepare('c','int main(){printf("hello");}').error,/No supported/);
  assert.match(prepare('java','class X {}').error,/main function/);
  assert.match(prepare('cpp','int main(){ int x = 1;').error,/Close/);
  assert.ok(prepare('c',' '.repeat(18001)).error);
  assert.ok(prepare('unsupported','sample').error);
});

test('a read or swap that changes its own index never re-reads an ambiguous element', () => {
  for(const [lang,statement] of [
    ['c','scanf("%d%d",&i,&a[i]);'],
    ['cpp','std::cin >> i >> a[i];'],
    ['cpp','std::swap(i,a[i]);']
  ]) {
    const plan=prepare(lang,'int main(){int a[3];int i=0;'+statement+'}');
    assert.equal(plan.skipped,true);
    assert.deepEqual(plan.sites.map(s=>s.name),['i','i']);
    assert.equal(plan.code.split('a[i]').length,2);
  }
  const stable=prepare('c','int main(){int a[3];int i=0;int b;scanf("%d%d",&b,&a[i]);}');
  assert.deepEqual(stable.sites.map(s=>s.name),['i','b','a']);
});

const {example,examples,inputs,hosted}=require('../scripts/check-dry-runs.cjs');

test('each of the 16 editor samples has the right kind of dry run', () => {
  assert.equal(Object.keys(examples).length,16);
  for(const lang of Object.keys(examples)){
    const source=example(lang);
    assert.equal(dry.supported(lang),true,lang);
    const plan=prepare(lang,source);
    assert.equal(plan.error,undefined,lang);
    if(['html','css','kotlin'].includes(lang)){
      assert.equal(plan.mode,'source');
      const data=dry.sourceSteps(lang,source,mask);
      assert.ok(data.frames.length>=2,lang);
      assert.ok(data.frames.every(f=>f.note&&f.scope==='source'&&f.line>0));
    }else if(lang==='sql'){
      assert.equal(plan.mode,'rows');
      assert.equal(plan.code,source);
    }else if(lang!=='python'){
      assert.ok(plan.sites?.length>=3,lang);
      assert.ok(plan.sites.some(s=>s.loop),lang);
      assert.ok(plan.sites.some(s=>s.name.replace(/^\$/,'')==='total'),lang);
    }
  }
});

test('all hosted input cases produce a plan without changing stdin expressions', () => {
  for(const lang of hosted){
    const source=inputs[lang], plan=prepare(lang,source);
    assert.equal(plan.error,undefined,lang);
    assert.ok(!plan.sourceOnly,lang);
    if(lang!=='sql')assert.ok(plan.sites?.some(s=>/^\$?total$/.test(s.name)),lang);
    const reads=/scanf|cin>>|\.nextInt|readLine|fgets|fmt\.Scan|\.gets|<STDIN>|readFileSync/g;
    assert.deepEqual(plan.code.match(reads),source.match(reads),lang);
  }
});

async function runJs(source,values=[]){
  const plan=prepare('javascript',source);
  const runner=vm.runInNewContext('('+html.slice(html.indexOf('async function executeLocal('),html.indexOf('function startSandbox('))+')',{self:{},console:{}});
  const result=await new Promise(resolve=>runner({lang:'javascript',code:plan.code,values,record:plan.token},resolve));
  assert.equal(result.ok,true,result.output);
  return {output:result.output,...dry.decode(plan,result.recording)};
}

test('browser JavaScript records actual loop values without polluting output',async()=>{
  const result=await runJs(example('javascript'));
  assert.equal(result.output,'22\n');
  assert.equal(result.frames.length,12);
  assert.equal(result.frames.at(-1).values.total,'22');
  assert.deepEqual(result.frames.at(-1).values.numbers,['5','3','8','4','2']);
  assert.equal(result.stderr,'');
});

test('JavaScript preserves side effects and simultaneous swap assignments',async()=>{
  const result=await runJs('let a=5,b=4;[a,b]=[b,a];let v=[0,0];let i=0;v[i++]=a;console.log(a,b,i,v[0]);');
  assert.equal(result.output,'4 5 1 4\n');
  assert.deepEqual(result.frames[1].values,{a:'4',b:'5'});
  assert.deepEqual(result.frames.at(-1).values.v,['4','0']);
  assert.equal(result.frames.at(-1).values.i,'1');
});

test('SQL shows real output lines and distinguishes successful empty results',()=>{
  const src='-- SELECT ignored\nSELECT 1 UNION ALL SELECT 2;';
  const rows=dry.sqlRows(src,'1\n2\n',mask);
  assert.deepEqual(rows.frames.map(f=>f.values.Result),['1','2']);
  assert.equal(dry.sqlRows('CREATE TABLE a(i);','',mask).frames[0].values.Result,'No output');
});

test('HTML and CSS replay ignores comments and avoids executing page code',()=>{
  const a=dry.sourceSteps('html','<!-- <input> -->\n<h1>Hello</h1>',mask);
  assert.deepEqual(a.frames.map(f=>f.values.Element),['<h1>']);
  assert.equal(a.frames[0].line,2);
  const b=dry.sourceSteps('css','/* body {} */\n.title { color: red; }',mask);
  assert.equal(b.frames[0].values.Selector,'.title');
  assert.equal(b.frames[0].line,2);
});

test('invalid or unavailable script probes never leak tagged records into console output',()=>{
  const plan=prepare('ruby','a = 1\nputs a');
  const data=dry.decode(plan,'warning\n'+line(plan,0,-3,'[1,2]')+'done\n');
  assert.deepEqual(data.frames[0].values.a,['1','2']);
  assert.equal(data.stderr,'warning\ndone\n');
  assert.equal(prepare('ruby','puts "hello"').sourceOnly,true);
});

test('TypeScript probes preserve typed arithmetic after stripping types', {skip:!require('node:module').stripTypeScriptTypes},()=>{
  const plan=prepare('typescript',example('typescript'));
  const probe=require('node:module').stripTypeScriptTypes(plan.code);
  let stderr='',output='';
  vm.runInNewContext(probe,{console:{error:s=>{stderr+=s+'\n';},log:s=>{output+=s;}}});
  const data=dry.decode(plan,stderr);
  assert.equal(output,'22');
  assert.equal(data.frames.length,12);
  assert.equal(data.frames.at(-1).values.total,'22');
});

test('each playback foreground remains legible against its background',()=>{
  const luminance=hex=>hex.slice(1).match(/../g).map(part=>parseInt(part,16)/255)
    .map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4)
    .reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0);
  for(const [ink,bg] of [['#eff3ff','#0f172a'],['#72f0c5','#233f64'],['#b0bdd6','#162239'],['#101831','#accaff']]){
    assert.ok(html.includes(ink)&&html.includes(bg));
    const pair=[luminance(ink),luminance(bg)].sort((a,b)=>a-b);
    assert.ok((pair[1]+.05)/(pair[0]+.05)>=4.5);
  }
});

test('provider outages show source steps without claiming a successful recording',async()=>{
  const output={textContent:''};
  let shown, statusText;
  const context={
    window:{TraceLabDryRun:dry},stripCodeStringsAndComments:mask,
    dryViewer:{message(){},show(data){shown=data;}},
    $:()=>output,hidePreview(){},status(t){statusText=t;},
    remote:async()=>({ok:false,unavailable:true})
  };
  vm.runInNewContext(html.slice(html.indexOf('async function recordDryRun('),html.indexOf('async function runProgram(')),context);
  await context.recordDryRun('swift',example('swift'),'Swift',[],null,()=>true);
  assert.equal(shown.mode,'source');
  assert.equal(shown.unavailable,true);
  assert.ok(shown.frames.every(f=>f.scope==='source'));
  assert.match(statusText,/compiler unavailable/i);
  assert.match(output.textContent,/No runtime values/);
});

test('Bash records the entire literal and indexed reads, without probing temporary assignments',()=>{
  const plan=prepare('bash','numbers=(5 3 8 4 2)\nread -r numbers[i]\nnumbers+=(6 7)\nother=42 echo hello');
  assert.deepEqual(plan.sites.map(s=>s.name),['numbers','numbers','numbers']);
  assert.equal(plan.code.split(' -6 "${numbers[@]:0:32}"').length,4);
  const data=dry.decode(plan,line(plan,0,-6,'5\t3\t8\t4\t2\t')+line(plan,1,-6,'5\t-2\t8\t4\t2\t'));
  assert.deepEqual(data.frames[0].values.numbers,['5','3','8','4','2']);
  assert.deepEqual(data.frames[1].values.numbers,['5','-2','8','4','2']);
});

test('JavaScript records an indexed swap before the next array operation',async()=>{
  const program='const a=[9,2,5];\n[a[0],a[1]]=[a[1],a[0]];\na.reverse();\nconsole.log(a.join(" "));';
  const r=await runJs(program);
  assert.equal(r.output,'5 9 2\n');
  assert.deepEqual(r.frames.map(f=>f.values.a),[['9','2','5'],['2','9','5'],['5','9','2']]);
  const typed=prepare('typescript',program.replace('const a=', 'const a: number[]='));
  assert.deepEqual(typed.sites.map(s=>s.name),['a','a','a']);
  const two=await runJs('let a=[1], b=[2];let i=0;[a[i],b[i]]=[b[i],a[i]];console.log(a[0],b[0]);');
  assert.deepEqual(two.frames.at(-1).values,{a:['2'],b:['1'],i:'0'});
});
