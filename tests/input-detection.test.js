const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const helperStart = html.indexOf('function stripCodeStringsAndComments');
const helperEnd = html.indexOf('function renderInputPromptGuidance', helperStart);
assert.notEqual(helperStart, -1, 'input detector should exist in the page');
assert.notEqual(helperEnd, -1, 'input detector helpers should have a stable boundary');

const context = {};
const promptCode = html.slice(html.indexOf('function extractPromptTexts'), html.indexOf('function cleanOutput'));
vm.runInNewContext(promptCode,context);
vm.runInNewContext(`${html.slice(helperStart, helperEnd)}
globalThis.detectInputCount=inputCount;
globalThis.detectEstimatedInputCount=estimatedInputCount;
globalThis.detectArrayInputPrompts=buildInputPromptSteps;
globalThis.formatCollectedInputValues=formatCollectedInputValues;
globalThis.detectArrayInputValueKind=arrayInputValueKind;
globalThis.validateInteractiveAnswer=validateInteractiveAnswer;
globalThis.detectTransientCompilerError=isTransientCompilerError;`, context);

const outputStart = html.indexOf('function cleanOutput');
const outputEnd = html.indexOf('function runJS', outputStart);
assert.notEqual(outputStart, -1, 'compiler output formatter should exist');
assert.notEqual(outputEnd, -1, 'compiler output formatter should have a stable boundary');
const outputContext = { extractPromptTexts: () => ['Enter 5 integers:'] };
vm.runInNewContext(`${html.slice(outputStart, outputEnd)}\nglobalThis.cleanCompilerOutput=cleanOutput;`, outputContext);

const mismatchStart = html.indexOf('function mismatch(');
const mismatchEnd = html.indexOf('function detectLanguage()', mismatchStart);
assert.notEqual(mismatchStart, -1, 'language mismatch detector should exist');
assert.notEqual(mismatchEnd, -1, 'language mismatch detector should have a stable boundary');
const mismatchContext = { stripCodeStringsAndComments: context.stripCodeStringsAndComments, LABELS: { c: 'C', javascript: 'JavaScript', typescript: 'TypeScript' } };
vm.runInNewContext(`${html.slice(mismatchStart, mismatchEnd)}\nglobalThis.detectLanguageMismatch=mismatch;`, mismatchContext);

test('accepts JavaScript-compatible code when TypeScript is selected', () => {
  assert.equal(mismatchContext.detectLanguageMismatch('typescript', 'console.log("TS_PASS");'), null);
  assert.equal(mismatchContext.detectLanguageMismatch('typescript', 'const message = "TS_PASS"; console.log(message);'), null);
  assert.equal(mismatchContext.detectLanguageMismatch('typescript', 'const message: string = "TS_PASS"; console.log(message);'), null);
  assert.equal(mismatchContext.detectLanguageMismatch('typescript', '#include <stdio.h>\\nint main(void) { return 0; }'), 'C');
});

test('detects stdin patterns for every language with interactive input', () => {
  const examples = {
    python: 'name = input("Name: ")',
    javascript: 'const name = prompt("Name:");',
    typescript: 'const data = fs.readFileSync(0, "utf8");',
    c: 'scanf("%d", &number);',
    cpp: 'std::cin >> number;',
    java: 'int number = scanner.nextInt();',
    go: 'fmt.Scan(&number)',
    kotlin: 'val name = readln()',
    swift: 'let name = readLine()',
    ruby: 'name = gets',
    php: '$name = trim(fgets(STDIN));',
    perl: 'my $name = <STDIN>;',
    bash: 'read name'
  };
  for (const [language, code] of Object.entries(examples)) {
    assert.equal(context.detectInputCount(language, code), 1, `${language} input should be detected`);
  }
  assert.equal(context.detectInputCount('sql', 'SELECT 5 + 4;'), 0, 'SQL values belong in the query');
  assert.equal(context.detectInputCount('html', '<input value="prompt()">'), 0, 'HTML preview does not collect stdin');
  assert.equal(context.detectInputCount('css', '.prompt { color: red; }'), 0, 'CSS preview does not collect stdin');
});

test('ignores input-looking text in strings and comments', () => {
  const examples = [
    ['javascript', 'console.log("prompt() readline()"); // question("name")'],
    ['typescript', "const note = `process.stdin.on('data')`; /* question('name') */"],
    ['cpp', 'std::cout << "cin >> value"; // getline(cin, value)'],
    ['python', `example = """input('name')"""\n# input("ignored")`],
    ['java', 'System.out.println("scanner.nextLine()"); /* scanner.nextInt() */'],
    ['go', 'fmt.Println("fmt.Scan(&value)") // scanner.Scan()'],
    ['php', 'echo "fgets(STDIN)"; // readline()\n# file_get_contents("php://stdin")'],
    ['bash', 'echo "read value" # read ignored'],
    ['sql', "SELECT 'readline()'; -- input is not interactive stdin"]
  ];
  for (const [language, code] of examples) {
    assert.equal(context.detectInputCount(language, code), 0, `${language} comments and literals are not input calls`);
  }
});

test('does not ask twice for Java nextInt followed by the newline cleanup call', () => {
  const code = [
    'int choice = scanner.nextInt();',
    'scanner.nextLine();',
    'String value = scanner.nextLine();'
  ].join('\n');
  assert.equal(context.detectEstimatedInputCount('java', code), 2);
});

test('recognizes common stdin APIs that are not input() or prompt()', () => {
  assert.equal(context.detectInputCount('python', 'sys.stdin.readline()'), 1);
  assert.equal(context.detectInputCount('python', 'sys.stdin.buffer.readline()'), 1);
  assert.equal(context.detectInputCount('javascript', 'process.stdin.on("data", handler)'), 1);
  assert.equal(context.detectInputCount('javascript', 'process.stdin.on("data", handleData); process.stdin.on("end", finish);'), 1);
  assert.equal(context.detectInputCount('javascript', 'process.stdin.on("end", finish);'), 0);
  assert.equal(context.detectInputCount('javascript', 'rl.question("Name: ", answer => {})'), 1);
  assert.equal(context.detectInputCount('typescript', 'process.stdin.on("data", handler)'), 1);
  assert.equal(context.detectInputCount('typescript', 'process.stdin.on("data", handleData); process.stdin.on("end", finish);'), 1);
  assert.equal(context.detectInputCount('typescript', 'process.stdin.on("end", finish);'), 0);
  assert.equal(context.detectInputCount('cpp', 'std::cin.get()'), 1);
  assert.equal(context.detectInputCount('java', 'System.in.read()'), 1);
  assert.equal(context.detectInputCount('kotlin', 'readlnOrNull()'), 1);
  assert.equal(context.detectInputCount('go', 'reader.ReadString(\'\n\')'), 1);
  assert.equal(context.detectInputCount('go', 'reader.ReadBytes(\'\n\')'), 1);
  assert.equal(context.detectInputCount('php', 'fscanf(STDIN, "%d", $number);'), 1);
  assert.equal(context.detectInputCount('php', 'file_get_contents("php://stdin")'), 1);
  assert.equal(context.detectInputCount('perl', 'my $line = readline STDIN;'), 1);
});

test('prompts one indexed array element at a time for all supported input-loop syntaxes', () => {
  const examples = {
    python: 'n = int(input())\narr = []\nfor i in range(n):\n    arr.append(int(input()))',
    javascript: 'const n = Number(prompt()); const arr = []; for (let i = 0; i < n; i++) { arr[i] = Number(prompt()); }',
    typescript: 'const n: number = Number(prompt()); const arr: number[] = []; for (let i = 0; i < n; i++) { arr[i] = Number(prompt()); }',
    c: 'int n, arr[100]; scanf("%d", &n); for (int i = 0; i < n; i++) { scanf("%d", &arr[i]); }',
    cpp: 'int n, arr[100]; cin >> n; for (int i = 0; i < n; i++) { cin >> arr[i]; }',
    java: 'int n = scanner.nextInt(); int[] arr = new int[n]; for (int i = 0; i < n; i++) { arr[i] = scanner.nextInt(); }',
    go: 'var n int; fmt.Scan(&n); arr := make([]int, n); for i := 0; i < n; i++ { fmt.Scan(&arr[i]) }',
    kotlin: 'val n = readLine()!!.toInt(); val arr = IntArray(n); for (i in 0 until n) { arr[i] = readLine()!!.toInt() }',
    swift: 'let n = Int(readLine()!)!; var arr = [Int](repeating: 0, count: n); for i in 0..<n { arr[i] = Int(readLine()!)! }',
    ruby: 'n = gets.to_i\narr = []\nn.times do |i|\n  arr[i] = gets.to_i\nend',
    php: '$n = intval(trim(fgets(STDIN))); $arr = array(); for ($i = 0; $i < $n; $i++) { $arr[$i] = intval(trim(fgets(STDIN))); }',
    perl: 'my $n = <STDIN>; my @arr; for (my $i = 0; $i < $n; $i++) { $arr[$i] = <STDIN>; }',
    bash: 'read -r n\narr=()\nfor ((i=0; i<n; i++)); do\n  read -r arr[i]\ndone'
  };

  for (const [language, code] of Object.entries(examples)) {
    const initial = context.detectArrayInputPrompts(language, code, []);
    assert.equal(initial.length, 2, `${language} should initially ask for size and one array read`);
    assert.match(initial[0], /array size/i, `${language} should label the size prompt`);

    const prompts = context.detectArrayInputPrompts(language, code, ['3']);
    assert.equal(prompts.length, 4, `${language} should ask for three elements individually`);
    assert.deepEqual(Array.from(prompts.slice(1)), ['Enter arr[0]', 'Enter arr[1]', 'Enter arr[2]']);

    assert.deepEqual(
      Array.from(context.formatCollectedInputValues(language, code, ['3', '7', '11', '13'])),
      ['3', '7', '11', '13'],
      `${language} token-based array input should be sent in order`
    );
  }
});

test('collects split-based array values one at a time and repacks them onto the line the program reads', () => {
  const code = 'n = int(input())\narr = list(map(int, input().split()))\nprint(sum(arr))';
  const prompts = context.detectArrayInputPrompts('python', code, ['3']);

  assert.deepEqual(Array.from(prompts), [
    'Enter array size (n)',
    'Enter array element 1 (index 0)',
    'Enter array element 2 (index 1)',
    'Enter array element 3 (index 2)'
  ]);
  assert.deepEqual(
    Array.from(context.formatCollectedInputValues('python', code, ['3', '7', '11', '13'])),
    ['3', '7 11 13']
  );
});

test('prompts TypeScript token-stream arrays by index and repacks the answers for stdin', () => {
  const code = [
    'declare const require: (name: string) => any;',
    'const fs = require("fs");',
    'const data: number[] = fs.readFileSync(0, "utf8").trim().split(/\\s+/).map(Number);',
    'const n = data[0] || 0;',
    'const values: number[] = data.slice(1, n + 1);',
    'console.log("Values:", values.join(" "));'
  ].join('\n');

  assert.deepEqual(
    Array.from(context.detectArrayInputPrompts('typescript', code, [])),
    ['Enter array size (n)']
  );
  assert.deepEqual(
    Array.from(context.detectArrayInputPrompts('typescript', code, ['3'])),
    ['Enter array size (n)', 'Enter values[0]', 'Enter values[1]', 'Enter values[2]']
  );
  assert.deepEqual(
    Array.from(context.formatCollectedInputValues('typescript', code, ['3', '7', '11', '13'])),
    ['3 7 11 13']
  );
});

test('prompts fixed-size arrays without requesting a size the program does not read', () => {
  const code = 'int arr[3]; for (int i = 0; i < 3; i++) { cin >> arr[i]; }';
  assert.deepEqual(
    Array.from(context.detectArrayInputPrompts('cpp', code, [])),
    ['Enter arr[0]', 'Enter arr[1]', 'Enter arr[2]']
  );

  
  const pythonCode = 'values = [0] * 3\nfor i in range(3):\n    values[i] = int(input())\nprint(sum(values))';
  assert.deepEqual(
    Array.from(context.detectArrayInputPrompts('python', pythonCode, [])),
    ['Enter values[0]', 'Enter values[1]', 'Enter values[2]']
  );
  assert.deepEqual(
    Array.from(context.formatCollectedInputValues('python', pythonCode, ['7', '11', '13'])),
    ['7', '11', '13']
  );
});

test('rejects pasted multi-line text for one array prompt but keeps multiline scalar input', () => {
  const code = 'int values[3]; for (int i = 0; i < 3; i++) { scanf("%d", &values[i]); }';
  const pastedValues = ['1', '2', '3'].join(String.fromCharCode(10));
  assert.match(context.validateInteractiveAnswer('c', code, pastedValues), /one array value per prompt/i);
  assert.equal(context.validateInteractiveAnswer('c', code, '1'), '');
  assert.match(context.validateInteractiveAnswer('c', code, ''), /enter an answer/i);
  assert.equal(context.validateInteractiveAnswer('c', 'char line[80]; fgets(line, 80, stdin);', 'hello' + String.fromCharCode(10) + 'world'), '');
});

test('shows a useful error when a numeric array receives non-numeric characters', () => {
  const cCode = 'int values[3]; for (int i = 0; i < 3; i++) { scanf("%d", &values[i]); }';
  assert.equal(context.detectArrayInputValueKind('c', cCode, {
    arrayName: 'values', bodyRange: { body: 'scanf("%d", &values[i]);' }
  }), 'integer');
  assert.equal(context.validateInteractiveAnswer('c', cCode, '12'), '');
  assert.equal(context.validateInteractiveAnswer('c', cCode, '-12'), '');
  assert.match(context.validateInteractiveAnswer('c', cCode, '12x'), /must be an integer/i);
  assert.match(context.validateInteractiveAnswer('c', cCode, '3.5'), /must be an integer/i);

  const floatCode = 'float values[2]; for (int i = 0; i < 2; i++) { scanf("%f", &values[i]); }';
  assert.equal(context.validateInteractiveAnswer('c', floatCode, '-3.5'), '');
  assert.equal(context.validateInteractiveAnswer('c', floatCode, '1e-2'), '');
  assert.match(context.validateInteractiveAnswer('c', floatCode, 'three'), /must be a number/i);
});

test('validates numeric array entries across the live language families', () => {
  const examples = {
    cpp: 'int values[2]; for (int i = 0; i < 2; i++) { std::cin >> values[i]; }',
    java: 'int[] values = new int[2]; for (int i = 0; i < 2; i++) { values[i] = scanner.nextInt(); }',
    javascript: 'const values = []; for (let i = 0; i < 2; i++) { values[i] = parseInt(prompt(), 10); }',
    typescript: 'const values: number[] = []; for (let i = 0; i < 2; i++) { values[i] = Number(prompt()); }',
    go: 'values := make([]int, 2); for i := 0; i < 2; i++ { fmt.Scan(&values[i]) }',
    kotlin: 'val values = IntArray(2); for (i in 0 until 2) { values[i] = readLine()!!.toInt() }',
    swift: 'var values = [Int](repeating: 0, count: 2); for i in 0..<2 { values[i] = Int(readLine()!)! }',
    ruby: 'values = []; 2.times do |i|; values[i] = gets.to_i; end',
    php: '$values = array(); for ($i = 0; $i < 2; $i++) { $values[$i] = intval(fgets(STDIN)); }',
    perl: 'my @values; for (my $i = 0; $i < 2; $i++) { $values[$i] = int(<STDIN>); }',
    bash: 'declare -ai values; for ((i=0; i<2; i++)); do read -r values[i]; done'
  };

  for (const [language, code] of Object.entries(examples)) {
    assert.equal(context.validateInteractiveAnswer(language, code, '-8'), '', `${language} should accept signed integers`);
    assert.match(context.validateInteractiveAnswer(language, code, '8x'), /must be (?:an integer|a number)/i, `${language} should reject letters`);
  }
});

test('does not reject values for arrays declared as text', () => {
  const javaCode = 'String[] words = new String[2]; for (int i = 0; i < 2; i++) { words[i] = scanner.nextLine(); }';
  assert.equal(context.validateInteractiveAnswer('java', javaCode, 'hello'), '');
});

test('validates boolean and character arrays while leaving char buffers usable as text', () => {
  const booleanCode = 'boolean[] flags = new boolean[2]; for (int i = 0; i < 2; i++) { flags[i] = scanner.nextBoolean(); }';
  assert.equal(context.validateInteractiveAnswer('java', booleanCode, 'true'), '');
  assert.match(context.validateInteractiveAnswer('java', booleanCode, 'yes'), /must be true or false/i);

  const characterCode = "char values[2]; for (int i = 0; i < 2; i++) { scanf(\"%c\", &values[i]); }";
  assert.equal(context.validateInteractiveAnswer('c', characterCode, 'x'), '');
  assert.match(context.validateInteractiveAnswer('c', characterCode, 'word'), /single character/i);

  const textBuffer = 'char name[80]; fgets(name, sizeof(name), stdin);';
  assert.equal(context.validateInteractiveAnswer('c', textBuffer, 'TraceLab'), '');
});

test('validates variable array sizes and leaves text arrays free to accept words', () => {
  const numeric = 'n = int(input())\nvalues = []\nfor i in range(n):\n    values.append(int(input()))';
  assert.match(context.validateInteractiveAnswer('python', numeric, 'three'), /array size must be a whole number/i);
  assert.match(context.validateInteractiveAnswer('python', numeric, '501'), /cannot be greater than 500/i);
  assert.equal(context.validateInteractiveAnswer('python', numeric, '3'), '');
  assert.match(context.validateInteractiveAnswer('python', numeric, 'oops', ['3']), /must be an integer/i);

  const words = 'n = int(input())\nwords = []\nfor i in range(n):\n    words.append(input())';
  assert.equal(context.validateInteractiveAnswer('python', words, 'hello', ['2']), '');
});


test('asks for each element in the five-integer C sample before its display loop', () => {
  const code = [
    '#include <stdio.h>',
    'int main() {',
    '    int values[5];',
    '    printf("Enter 5 integers: ");',
    '    for (int i = 0; i < 5; ++i) {',
    '        scanf("%d", &values[i]);',
    '    }',
    '    printf("Displaying integers:\n");',
    '    for (int i = 0; i < 5; ++i) {',
    '        printf("%d\n", values[i]);',
    '    }',
    '    return 0;',
    '}'
  ].join('\n');
  assert.deepEqual(
    Array.from(context.detectArrayInputPrompts('c', code, [])),
    ['Enter values[0]', 'Enter values[1]', 'Enter values[2]', 'Enter values[3]', 'Enter values[4]']
  );
});

test('keeps prompts printed by the actual compiled program in console output', () => {
  const raw = 'Enter 5 integers: \r\nDisplaying integers:\r\n10\r\n20\r\n30\r\n40\r\n50\r\n';
  assert.equal(
    outputContext.cleanCompilerOutput(raw, 'printf("Enter 5 integers: ");'),
    'Enter 5 integers: \nDisplaying integers:\n10\n20\n30\n40\n50\n'
  );
});



test('follows a repeated C switch menu and stops after its exit choice', () => {
  const code = [
    '#include <stdio.h>',
    '#include <stdlib.h>',
    'int main() {',
    '  int choice, value;',
    '  while (1) {',
    '    printf("\\n1. Insert at Beginning\\n2. Insert at End\\n3. Delete\\n4. Display\\n5. Exit\\n");',
    '    printf("Enter choice: ");',
    '    scanf("%d", &choice);',
    '    switch (choice) {',
    '      case 1:',
    '        printf("Enter value: ");',
    '        scanf("%d", &value);',
    '        break;',
    '      case 2:',
    '        printf("Enter value: ");',
    '        scanf("%d", &value);',
    '        break;',
    '      case 3:',
    '        printf("Enter value to delete: ");',
    '        scanf("%d", &value);',
    '        break;',
    '      case 4:',
    '        break;',
    '      case 5:',
    '        exit(0);',
    '      default:',
    '        printf("Invalid choice.\\n");',
    '    }',
    '  }',
    '}'
  ].join('\n');

  const prompts = (answers = []) => Array.from(context.detectArrayInputPrompts('c', code, answers));
  assert.deepEqual(prompts(), ['Enter choice:']);
  assert.deepEqual(prompts(['1']), ['Enter choice:', 'Enter value:']);
  assert.deepEqual(prompts(['1', '42']), ['Enter choice:', 'Enter value:', 'Enter choice:']);
  assert.deepEqual(prompts(['1', '42', '4']), ['Enter choice:', 'Enter value:', 'Enter choice:', 'Enter choice:']);
  assert.deepEqual(prompts(['1', '42', '4', '5']), ['Enter choice:', 'Enter value:', 'Enter choice:', 'Enter choice:']);
  assert.deepEqual(prompts(['3']), ['Enter choice:', 'Enter value to delete:']);
  assert.deepEqual(prompts(['5']), ['Enter choice:']);

  assert.match(context.validateInteractiveAnswer('c', code, 'word', []), /menu choice must be a whole number/i);
  assert.match(context.validateInteractiveAnswer('c', code, '42x', ['1']), /must be an integer/i);
  assert.equal(context.validateInteractiveAnswer('c', code, '-42', ['1']), '');
});


test('recognizes temporary Wandbox worker failures for a single retry', () => {
  assert.equal(context.detectTransientCompilerError('Error: OCI runtime error: crun: clone: Resource temporarily unavailable'), true);
  assert.equal(context.detectTransientCompilerError('Resource temporarily unavailable'), true);
  assert.equal(context.detectTransientCompilerError('Compilation failed: expected ; before }'), false);
});

test('uses the actual prompt at each read and ignores comments and printed output', () => {
  const code='// printf("Enter fake: ");\nint x,y; printf("Enter n: "); scanf("%d",&x); printf("Enter n: "); scanf("%d",&y); printf("Input result: ");';
  assert.deepEqual(Array.from(context.buildInputPromptSteps('c',code)),['Enter n:','Enter n:']);
  assert.equal(context.inputCount('python','x=9//2 + int(input("x"))'),1);
});

test('chooses Java before C printf and follows the selected branch with original labels', () => {
  const code='import java.util.*; public class Main { public static void main(String[] args) { Scanner s=new Scanner(System.in); System.out.printf("Enter choice: "); int c=s.nextInt(); switch(c){ case 1: System.out.print("Enter a phrase: "); s.nextLine(); String name=s.nextLine(); break; case 2: String word=s.next(); break; } } }';
  assert.equal(mismatchContext.detectLanguageFromCode(code),'java');
  assert.deepEqual(Array.from(context.buildInputPromptSteps('java',code)),['Enter choice:']);
  assert.deepEqual(Array.from(context.buildInputPromptSteps('java',code,['1'])),['Enter choice:','Enter a phrase:']);
  assert.equal(context.estimatedInputCount('java','int n=sc.nextInt(); String line=sc.nextLine();'),2);
  assert.equal(mismatchContext.detectLanguageFromCode('package main\nfunc main(){fmt.Printf("x")}'),'go');
  assert.equal(mismatchContext.detectLanguageFromCode('console.log("<div>printf()")'),'javascript');
});

test('typed scalar reads reject bad numbers and respect multi-value scanf', () => {
  const check=context.validateInteractiveAnswer;
  for(const [lang,code] of [['c','scanf("%d",&x);'],['cpp','int x; cin>>x;'],['python','x=int(input())'],['java','int n=sc.nextInt();'],['javascript','const x=Number(prompt());']]){
    assert.match(check(lang,code,'abc'),/integer|number/,lang);
    assert.equal(check(lang,code,'-3'),'',lang);
  }
  assert.match(check('java','int n=sc.nextInt();','2147483648'),/between/);
  assert.equal(check('c','scanf("%d %lf",&i,&x);','4 -1.25e3'),'');
  assert.match(check('c','scanf("%d %d",&i,&x);','1'),/2 numeric/);
  assert.equal(check('python','name=input(); data=input().split()','Jaya'),'');
  assert.equal(check('c','scanf("%x",&i);','0xff'),'');
});

test('resolves Java length, C capacity and the scalar after an array', () => {
  const code='int a[100],temp[100]; int n,i,key; scanf("%d",&n); for(i=0;i<n;i++)scanf("%d",&a[i]); scanf("%d",&key);';
  assert.match(context.validateInteractiveAnswer('c',code,'101'),/100 elements/);
  assert.match(context.validateInteractiveAnswer('c',code,'abc',['2','4','5']),/integer/);
  const java='int[] a = new int[3]; for(int i=0;i<a.length;i++){ a[i]=sc.nextInt(); }';
  assert.deepEqual(Array.from(context.buildInputPromptSteps('java',java)),['Enter a[0]','Enter a[1]','Enter a[2]']);
});

test('five array reads with appends, ranges or Bash indexes are collected separately',()=>{
  const cases={
    php:'<?php $a=[]; for ($i=0;$i<5;$i++){ $a[] = (int)fgets(STDIN); }',
    ruby:'a = []\n5.times do\n  a << gets.to_i\nend',
    perl:'my @a = ();\nfor my $i (0..4) { $a[$i] = int(<STDIN>); }',
    bash:'a=()\nfor i in 0 1 2 3 4; do\n  read -r n\n  a[i]=$n\ndone'
  };
  for(const [lang,code] of Object.entries(cases)){
    const values=['5','-2','0','5','3'];
    const expected=values.map((_,i)=>'Enter a['+i+']');
    for(let i=0;i<values.length;i++){
      const prior=values.slice(0,i);
      assert.deepEqual([...context.detectArrayInputPrompts(lang,code,prior)],expected,lang);
      assert.equal(context.validateInteractiveAnswer(lang,code,values[i],prior),'',lang);
      if(lang!=='bash')assert.match(context.validateInteractiveAnswer(lang,code,'x',prior),/integer/,lang);
    }
    assert.deepEqual([...context.formatCollectedInputValues(lang,code,values)],values,lang);
  }
});

test('indexed prompts respect range endpoints and avoid guessing sparse or unrelated reads',()=>{
  for(const [lang,code] of [
    ['ruby','for i in 0...3 do\n a[i] = gets.to_i\nend'],
    ['ruby','for i in 0..2 do\n a[i] = gets.to_i\nend'],
    ['bash','for i in {0..2}; do read -r a[i]; done'],
    ['perl','foreach my $i (0 .. 2) {push @a, int(<STDIN>);}']
  ]){
    assert.deepEqual([...context.detectArrayInputPrompts(lang,code,[])],['Enter a[0]','Enter a[1]','Enter a[2]'],lang);
  }
  assert.equal(context.detectArrayInputPrompts('bash','for i in 2 7 9; do read -r a[i]; done',[]).length,1);
  assert.equal(context.detectArrayInputPrompts('ruby','5.times do\n puts gets\nend',[]).length,1);
});
