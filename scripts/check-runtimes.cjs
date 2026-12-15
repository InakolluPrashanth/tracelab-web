// Optional integration check. Sends only these built-in examples to TraceLab.
const endpoint = process.argv[2] || 'http://127.0.0.1:10000';
const runs = {
  c:'#include <stdio.h>\nint main(void){int a[3];for(int i=0;i<3;++i)scanf("%d",&a[i]);printf("%d\\n",a[0]+a[1]+a[2]);return 0;}',
  cpp:'#include <iostream>\nint main(){int x,y,z;std::cin>>x>>y>>z;std::cout<<x+y+z;}',
  java:'import java.util.*;\npublic class Core {public static void main(String[] args){Scanner s=new Scanner(System.in);int sum=0; for(int i=0;i<3;i++)sum+=s.nextInt(); System.out.printf("%d%n",sum);}}',
  typescript:'declare function require(name: string): any;\nconst values: number[] = require("fs").readFileSync(0,"utf8").trim().split(/\\s+/).map(Number);console.log(values.reduce((a,b)=>a+b,0));',
  go:'package main\nimport "fmt"\nfunc main(){var a,b,c int; fmt.Scan(&a,&b,&c);fmt.Println(a+b+c)}',
  swift:'var sum = 0\nfor _ in 0..<3 { sum += Int(readLine()!)! }\nprint(sum)',
  ruby:'puts 3.times.map { gets.to_i }.sum',
  php:'<?php $sum=0;for($i=0;$i<3;$i++) $sum+=(int)fgets(STDIN);echo $sum;',
  perl:'my $sum=0; while (<STDIN>){$sum+=$_;}print "$sum\\n";',
  bash:'read a\nread b\nread c\necho $((a+b+c))',
  sql:'SELECT 5+4+3;'
};
async function main(){
  for(const [language,code] of Object.entries(runs)){
    if(process.argv.length>3&&!process.argv.slice(3).includes(language))continue;
    const stdin=language==='sql'?'':'5\n4\n3\n';
    const t=Date.now();
    const res=await fetch(endpoint+'/api/execute',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({language,code,stdin}),signal:AbortSignal.timeout(65000)});
    const body=await res.json();
    const pass=body.ok&&String(body.stdout??body.output).trim()==='12';
    console.log(language,res.status,pass?'PASS':'FAIL',Date.now()-t+'ms',JSON.stringify(body.output||body.error).slice(0,300));
    if(!pass)process.exitCode=1;
    if(res.status===429)break;
    await new Promise(r=>setTimeout(r,1300));
  }
}
main().catch(e=>{console.error(e.message,e.cause?.code);process.exitCode=1;});
