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
  assert.equal(dry.supported('javascript'),false);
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
  assert.ok(prepare('html','<h1>ok</h1>').error);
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
