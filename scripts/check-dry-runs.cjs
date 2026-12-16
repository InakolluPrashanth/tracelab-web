// Optional live checks, using only the built-in programs and these input cases.
const fs=require('node:fs'), vm=require('node:vm'), path=require('node:path');
const dry=require('../public/dry-run.js');
const html=fs.readFileSync(path.join(__dirname,'..','public','index.html'),'utf8').replace(/\r/g,'');
function embedded(start,end,name){
  const i=html.indexOf(start);
  return vm.runInNewContext(html.slice(i,html.indexOf(end,i))+';\n'+name);
}
const mask=embedded('function stripCodeStringsAndComments','function inputReads','stripCodeStringsAndComments');
const examples=embedded('const codes=',';\nconst LANGUAGE_CATALOG','codes');
const example=lang=>examples[lang][1].join('\n');
const inputs={
  typescript:'declare function require(name: string): any;\nconst a: number[] = require("fs").readFileSync(0,"utf8").trim().split(/\\s+/).map(Number);\nlet total = 0;\nfor(const x of a){total += x;}\nconsole.log(total);',
  go:'package main\nimport "fmt"\nfunc main(){var a,b,c int;fmt.Scan(&a,&b,&c); total := a+b+c;fmt.Println(total)}',
  swift:'var total = 0\nfor _ in 0..<3 { total += Int(readLine()!)! }\nprint(total)',
  ruby:'total = 0\n3.times do\n  total += gets.to_i\nend\nputs total',
  php:'<?php $total=0;for($i=0;$i<3;$i++){ $total+=(int)fgets(STDIN); }echo $total;',
  perl:'my $total=0;while (<STDIN>){$total+=$_;}print "$total\\n";',
  bash:'read a\nread b\nread c\ntotal=$((a+b+c))\necho "$total"',
  c:'#include <stdio.h>\nint main(void){int a[3];int total=0;for(int i=0;i<3;++i){scanf("%d",&a[i]);total+=a[i];}printf("%d\\n",total);return 0;}',
  cpp:'#include <iostream>\nint main(){int a,b,c;std::cin>>a>>b>>c;int total=a+b+c;std::cout<<total;}',
  java:'import java.util.*;\npublic class Core {public static void main(String[] args){Scanner s=new Scanner(System.in);int total=0;for(int i=0;i<3;i++)total+=s.nextInt();System.out.println(total);}}',
  sql:'SELECT 5 UNION ALL SELECT 4 UNION ALL SELECT 3;'
};
const hosted=Object.keys(inputs);
async function main(){
  const [endpoint,kind,...only]=process.argv.slice(2);
  const input=kind==='input';
  for(const language of only.length?only:hosted){
    if(!hosted.includes(language))throw Error('Unknown hosted language');
    const code=input?inputs[language]:example(language);
    const plan=dry.prepare(language,code,mask);
    if(!endpoint||endpoint==='offline'){console.log(language,plan.error||plan.code);continue;}
    if(plan.error||plan.sourceOnly)throw Error(language+' did not prepare a recording');
    const stdin=input&&language!=='sql'?'5\n4\n3\n':'';
    const start=Date.now();
    try{
      const r=await fetch(endpoint+'/api/execute',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({language,code:plan.code,stdin}),signal:AbortSignal.timeout(85000)});
      const body=await r.json();
      if(r.status===429)throw Error('TraceLab rate limit. Retry later.');
      const data=language==='sql'?dry.sqlRows(code,body.stdout,mask):dry.decode(plan,body.stderr);
      const expected=input?(language==='sql'?'5\n4\n3':'12'):'22';
      const actual=String(body.stdout||'').trim().replace(/\r/g,'');
      const final=data.frames.at(-1)?.values;
      const pass=body.ok&&actual===expected&&(language==='sql'?
        data.frames.map(f=>f.values.Result).join('\n')===expected:
        (final?.total??final?.$total)===expected&&(input||data.frames.length>=7)&&!data.stderr?.trim());
      console.log(language,pass?'PASS':'FAIL',r.status,Date.now()-start+'ms',data.frames.length,'steps',actual.slice(0,60),JSON.stringify(final)?.slice(0,180));
      if(!pass){console.log((body.error||body.output||data.stderr||'').slice(0,380));process.exitCode=1;}
    }catch(e){
      console.error(language,e.message,e.cause?.code||'');process.exitCode=1;
      if(e.message.includes('rate limit')||e.cause?.code==='ENOTFOUND')break;
    }
    await new Promise(resolve=>setTimeout(resolve,1800));
  }
}
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={example,inputs,mask,hosted,examples};
