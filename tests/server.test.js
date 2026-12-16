const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { app } = require('../server');
const nodemailer = require('nodemailer');

const originalFetch = global.fetch;
let server;
let baseUrl;
let compileRequest;
const compileRequests = [];
let requestId = 0;
let compilerListRequests = 0;

const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' }
});

global.fetch = async (url, options = {}) => {
  const address = String(url);
  if (address.endsWith('/list.json')) {
    compilerListRequests += 1;
    return jsonResponse([
      { name: 'tsc-head', language: 'TypeScript' },
      { name: 'gcc-head-c', language: 'C' },
      { name: 'clang-head-c', language: 'C' },
      { name: 'gcc-head', language: 'C++' },
      { name: 'openjdk-head', language: 'Java' },
      { name: 'go-1.9', language: 'Go' },
      { name: 'go-1.21', language: 'Go' },
      { name: 'swift-head', language: 'Swift' },
      { name: 'swift-5.9', language: 'Swift' },
      { name: 'ruby-head', language: 'Ruby' },
      { name: 'php-head', language: 'PHP' },
      { name: 'perl-head', language: 'Perl' },
      { name: 'wandbox-bash', language: 'Bash script' },
      { name: 'wandbox-sqlite3', language: 'SQL' }
    ]);
  }
  if (address.endsWith('/compile.json')) {
    compileRequest = JSON.parse(options.body);
    compileRequests.push(compileRequest);
    if (compileRequest.code === 'offline-container' && compileRequests.at(-2)?.code !== 'offline-container') {
      return jsonResponse({status:'1',compiler_error:'Error: OCI runtime error: crun: clone: Resource temporarily unavailable'});
    }
    if (compileRequest.code === 'cannot-spawn') {
      return jsonResponse({status:'1',program_error:'ERROR (catatonit:1): failed to fork child: Resource temporarily unavailable\nERROR (catatonit:1): failed to spawn pid1: Resource temporarily unavailable\n'});
    }
    if (compileRequest.code.startsWith('runtime-126')) {
      return jsonResponse({status:'126',program_error:'Error: OCI runtime error: crun: clone: Resource temporarily unavailable\n',
        program_output:compileRequest.code==='runtime-126-output'?'program started':''});
    }
    if (compileRequest.code === 'exit-seven') return jsonResponse({status:'7'});
    if (compileRequest.code === 'signal-test') return jsonResponse({signal:'Segmentation fault',program_output:'begin\n'});
    if (compileRequest.code === 'broken-json') return jsonResponse({message:'missing result'});
    if (compileRequest.code === 'warning') return jsonResponse({status:'0',compiler_error:'warning: unused x',program_output:'  42  \n'});
    if (compileRequest.code === 'provider-error') {
      return jsonResponse({ message: 'Wandbox maintenance window' }, 503);
    }
    if (compileRequest.code.includes('swift-runner-unavailable') &&
        (compileRequest.compiler === 'swift-head' || compileRequest.code.includes('all-runners'))) {
      return jsonResponse({ status: '1', compiler_error: 'ERROR (catatonit:2): failed to exec pid1: No such file or directory' });
    }
    if (compileRequest.code.includes('syntaxerror')) {
      return jsonResponse({ status: '1', compiler_error: 'syntax error near token' });
    }
    return jsonResponse({ status: '0', program_output: compileRequest.stdin ? `input=${compileRequest.stdin}` : 'PASS' });
  }
  return originalFetch(url, options);
};

before(async () => {
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  global.fetch = originalFetch;
  await new Promise(resolve => server.close(resolve));
});

async function request(path, body, method = 'POST') {
  requestId += 1;
  const response = await fetch(baseUrl + path, {
    method,
    headers: {
      'X-Forwarded-For': `198.51.100.${requestId}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  return { response, data: await response.json() };
}

async function requestWithOrigin(path, origin, method = 'GET') {
  requestId += 1;
  const headers = { Origin: origin, 'X-Forwarded-For': `198.51.100.${requestId}` };
  if (method === 'OPTIONS') headers['Access-Control-Request-Method'] = 'POST';
  return fetch(baseUrl + path, { method, headers });
}

async function withFeedbackSmtpEnv(values, callback) {
  const keys = ['FEEDBACK_EMAIL_TO', 'SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  keys.forEach(key => delete process.env[key]);
  Object.entries(values).forEach(([key, value]) => { process.env[key] = value; });
  try {
    return await callback();
  } finally {
    keys.forEach(key => {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    });
  }
}


test('serves the IDE without AI controls or AI health metadata', async () => {
  const page = await fetch(baseUrl + '/');
  assert.equal(page.status, 200);
  const pageText = await page.text();
  assert.doesNotMatch(pageText, /AI Agent|AI coding tutor|Gemini|assistantPanel/i);
  assert.match(pageText, /Feedback/);
  assert.match(pageText, /Main code explanation/);
  const health = await request('/api/health', undefined, 'GET');
  assert.equal(health.data.provider, 'Wandbox public API');
  assert.equal(Object.hasOwn(health.data, 'assistantConfigured'), false);
  assert.ok(compilerListRequests > 0, 'health pings should warm the compiler catalog');
});

test('serves search metadata, structured app details, and crawler files', async () => {
  const page = await fetch(baseUrl + '/');
  assert.equal(page.status, 200);
  const markup = await page.text();
  assert.match(markup, /<title>TraceLab Compiler: Free Online Code Compiler<\/title>/);
  assert.match(markup, /name="description" content="Free online compiler and code visualizer/);
  assert.match(markup, /application\/ld\+json/);
  const robots = await fetch(baseUrl + '/robots.txt');
  assert.equal(robots.status, 200);
  assert.match(await robots.text(), /Sitemap: https:\/\/tracelab-web\.pages\.dev\/sitemap\.xml/);
  const sitemap = await fetch(baseUrl + '/sitemap.xml');
  assert.equal(sitemap.status, 200);
  assert.match(await sitemap.text(), /https:\/\/tracelab-web\.pages\.dev\//);
});

test('allows the production site and only project-owned Cloudflare preview origins', async () => {
  const allowedOrigins = [
    'https://tracelab-web.pages.dev',
    'https://preview-branch.tracelab-web.pages.dev'
  ];
  for (const origin of allowedOrigins) {
    const response = await requestWithOrigin('/api/health', origin);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
  }

  const preflight = await requestWithOrigin('/api/execute', allowedOrigins[1], 'OPTIONS');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), allowedOrigins[1]);
  assert.match(preflight.headers.get('access-control-allow-methods'), /POST/);

  const deniedOrigins = [
    'http://preview-branch.tracelab-web.pages.dev',
    'https://tracelab-web.pages.dev.attacker.test',
    'https://another-project.pages.dev',
    'https://preview-branch.tracelab-web.pages.dev.evil.com'
  ];
  for (const origin of deniedOrigins) {
    const response = await requestWithOrigin('/api/health', origin);
    assert.equal(response.headers.get('access-control-allow-origin'), null, `${origin} must stay blocked`);
  }
});

test('rejects invalid execution requests clearly', async () => {
  let result = await request('/api/execute', { language: '', code: 'x' });
  assert.equal(result.response.status, 400);
  assert.match(result.data.error, /language/i);

  result = await request('/api/execute', { language: 'java', code: '' });
  assert.equal(result.response.status, 400);
  assert.match(result.data.error, /empty/i);

  result = await request('/api/execute', { language: 'java', code: 'x'.repeat(18001) });
  assert.equal(result.response.status, 413);

  result = await request('/api/execute', { language: 'unknown', code: 'main()' });
  assert.equal(result.response.status, 400);
  assert.match(result.data.error, /unsupported language/i);

  result = await request('/api/execute', { language: 'c', code: 'int main() {}', stdin: 42 });
  assert.equal(result.response.status, 400);
  assert.match(result.data.error, /must be text/);

  result = await request('/api/execute', { language: 'c', code: 'int main() {}', stdin: 'x'.repeat(8001) });
  assert.equal(result.response.status, 413);
});

test('runs code with stdin through the Wandbox adapter', async () => {
  const result = await request('/api/execute', { language: 'c++', code: 'int main() {}', stdin: '17' });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.ok, true);
  assert.equal(result.data.output, 'input=17');
  assert.equal(compileRequest.stdin, '17');
  assert.equal(compileRequest.compiler, 'gcc-head');
});

test('advertises the available hosted runtimes and excludes unavailable Kotlin', async () => {
  const result = await request('/api/runtimes', undefined, 'GET');
  assert.equal(result.response.status, 200);
  assert.deepEqual(result.data.map(runtime => runtime.id).sort(), [
    'bash', 'c', 'cpp', 'go', 'java', 'perl', 'php', 'ruby', 'sql', 'swift', 'typescript'
  ]);
});

test('forwards multiline input unchanged for every hosted runtime', async () => {
  const languages = ['typescript', 'c', 'cpp', 'java', 'go', 'swift', 'ruby', 'php', 'perl', 'bash', 'sql'];
  for (const language of languages) {
    const stdin = '42\nhello world\n';
    const result = await request('/api/execute', { language, code: 'test program', stdin });
    assert.equal(result.response.status, 200, `${language} should execute`);
    assert.equal(result.data.ok, true, `${language} should succeed`);
    assert.equal(compileRequest.compiler, {
      typescript: 'tsc-head', c: 'gcc-head-c', cpp: 'gcc-head', java: 'openjdk-head',
      go: 'go-1.21', swift: 'swift-head', ruby: 'ruby-head', php: 'php-head',
      perl: 'perl-head', bash: 'wandbox-bash', sql: 'wandbox-sqlite3'
    }[language]);
    assert.equal(compileRequest.stdin, stdin, `${language} must preserve line breaks and spaces`);
    assert.equal(result.data.output, 'input=' + stdin);
    assert.equal(result.data.stdout, 'input=' + stdin);
  }
});

test('tries another Swift compiler if the preferred runner cannot start', async () => {
  const start = compileRequests.length;
  const result = await request('/api/execute', { language: 'swift', code: 'swift-runner-unavailable-fallback', stdin: 'TraceLab' });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.ok, true);
  assert.deepEqual(compileRequests.slice(start).map(item => item.compiler), ['swift-head', 'swift-5.9']);
});

test('reports a provider outage when every Swift runner fails to start', async () => {
  const start = compileRequests.length;
  const result = await request('/api/execute', { language: 'swift', code: 'swift-runner-unavailable-all-runners', stdin: 'TraceLab' });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.ok, false);
  assert.equal(result.data.errorCode, 'provider_runner_unavailable');
  assert.equal(result.data.retryable, true);
  assert.match(result.data.output, /Swift is temporarily unavailable on Wandbox/);
  assert.match(result.data.output, /code and input were not executed/);
  assert.deepEqual(compileRequests.slice(start).map(item => item.compiler), ['swift-head', 'swift-5.9']);
});

test('returns a retryable provider error when Wandbox is unavailable', async () => {
  const result = await request('/api/execute', { language: 'c', code: 'provider-error' });
  assert.equal(result.response.status, 502);
  assert.match(result.data.error, /Wandbox maintenance window/);
  assert.equal(result.data.retryable, true);
});

test('returns compiler diagnostics instead of disguising compile errors as success', async () => {
  const result = await request('/api/execute', { language: 'c', code: 'syntaxerror' });
  assert.equal(result.response.status, 200);
  assert.equal(result.data.ok, false);
  assert.match(result.data.output, /Compilation failed/);
  assert.match(result.data.output, /syntax error/);
});

test('normalizes Java entry class names without rewriting comments or string literals', async () => {
  const code = 'public class Core {\n  public static void main(String[] args) {\n    // Core remains in this comment\n    System.out.println("Core");\n  }\n}';
  const result = await request('/api/execute', { language: 'java', code });
  assert.equal(result.data.ok, true);
  assert.match(compileRequest.code, /class prog/);
  assert.match(compileRequest.code, /\/\/ Core remains in this comment/);
  assert.match(compileRequest.code, /println\("Core"\)/);
});

test('validates feedback and records it in Render logs when SMTP is not configured', async () => {
  await withFeedbackSmtpEnv({}, async () => {
    let result = await request('/api/feedback', { category: 'spam', message: 'A message' });
    assert.equal(result.response.status, 400);
    result = await request('/api/feedback', { category: 'idea', message: 'Please add a dark theme.', rating: 5 });
    assert.equal(result.response.status, 200);
    assert.match(result.data.message, /recorded in the Render service logs/i);
    result = await request('/api/feedback', { category: 'bug', message: 'tiny' });
    assert.equal(result.response.status, 400);
  });
});

test('emails feedback when SMTP is configured and still records it in Render logs', async () => {
  const originalCreateTransport = nodemailer.createTransport;
  let sentMessage;
  await withFeedbackSmtpEnv({
    FEEDBACK_EMAIL_TO: 'owner@example.com',
    SMTP_HOST: 'smtp.example.test',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'trace@example.test',
    SMTP_PASS: 'not-a-real-secret',
    SMTP_FROM: 'trace@example.test'
  }, async () => {
    nodemailer.createTransport = options => {
      assert.equal(options.host, 'smtp.example.test');
      assert.equal(options.port, 587);
      assert.equal(options.secure, false);
      assert.equal(options.requireTLS, true);
      return { sendMail: async message => { sentMessage = message; return { messageId: 'fake-id' }; } };
    };
    try {
      const result = await request('/api/feedback', {
        category: 'idea',
        message: 'Add an array visualization.',
        rating: 4
      });
      assert.equal(result.response.status, 200);
      assert.match(result.data.message, /emailed to TraceLab/i);
      assert.equal(sentMessage.to, 'owner@example.com');
      assert.match(sentMessage.text, /Add an array visualization/);
      assert.match(sentMessage.text, /4 \/ 5/);
    } finally {
      nodemailer.createTransport = originalCreateTransport;
    }
  });
});

test('keeps feedback in Render logs and returns a clear status if email fails', async () => {
  const originalCreateTransport = nodemailer.createTransport;
  const originalConsoleError = console.error;
  await withFeedbackSmtpEnv({
    FEEDBACK_EMAIL_TO: 'owner@example.com',
    SMTP_HOST: 'smtp.example.test',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'trace@example.test',
    SMTP_PASS: 'not-a-real-secret'
  }, async () => {
    nodemailer.createTransport = () => ({ sendMail: async () => { throw Object.assign(new Error('private provider details'), { code: 'ETIMEDOUT' }); } });
    console.error = () => {};
    try {
      const result = await request('/api/feedback', { category: 'bug', message: 'Email delivery test.' });
      assert.equal(result.response.status, 200);
      assert.match(result.data.message, /recorded in Render logs/i);
      assert.match(result.data.message, /email alert could not be sent/i);
      assert.doesNotMatch(JSON.stringify(result.data), /private provider details/i);
    } finally {
      nodemailer.createTransport = originalCreateTransport;
      console.error = originalConsoleError;
    }
  });
});

test('returns helpful errors for malformed JSON and unknown API routes', async () => {
  requestId += 1;
  const malformed = await fetch(baseUrl + '/api/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `198.51.100.${requestId}` }, body: '{' });
  assert.equal(malformed.status, 400);
  assert.match((await malformed.json()).error, /JSON/i);
  const missing = await request('/api/not-a-route', undefined, 'GET');
  assert.equal(missing.response.status, 404);
  const removedAssistantGet = await request('/api/assistant/status', undefined, 'GET');
  assert.equal(removedAssistantGet.response.status, 404);
  const removedAssistantPost = await request('/api/assistant', { prompt: 'hello' });
  assert.equal(removedAssistantPost.response.status, 404);
});

test('handles a container startup failure with one alternative compiler', async () => {
  const start = compileRequests.length;
  const result = await request('/api/execute', {language:'c', code:'offline-container', stdin:'19'});
  assert.equal(result.data.output, 'input=19');
  assert.equal(new Set(compileRequests.slice(start).map(c=>c.compiler)).size, 2);
});

test('rejects an incomplete provider result rather than reporting success', async () => {
  const result=await request('/api/execute',{language:'c',code:'broken-json'});
  assert.equal(result.response.status,502);
  assert.equal(result.data.ok,false);
});

test('reports process failures, signals and warnings without losing output', async () => {
  const execute=code=>request('/api/execute',{language:'c',code});
  const exit=await execute('exit-seven');
  assert.equal(exit.data.ok,false);
  assert.equal(exit.data.exitCode,7);
  assert.match(exit.data.output,/Exit code: 7/);
  const signal=await execute('signal-test');
  assert.equal(signal.data.ok,false);
  assert.match(signal.data.output,/begin\nSignal: Segmentation fault/);
  const success=await execute('warning');
  assert.equal(success.data.ok,true);
  assert.equal(success.data.stdout,'  42  \n');
  assert.match(success.data.output,/warning: unused x/);
});

test('Java finds main after a nested class', async () => {
  const code='public class ListDemo { static class Node {int x;} public static void main(String[] args){System.out.println(1);} }';
  await request('/api/execute',{ language:'java', code });
  assert.match(compileRequest.code,/class prog \{ static class Node/);
});

test('rejects invalid input types before contacting the provider', async () => {
  const count = compileRequests.length;
  for (const stdin of [false, 42, [], {}]) {
    const result = await request('/api/execute', { language:'c', code:'int main(){}', stdin });
    assert.equal(result.response.status, 400);
  }
  assert.equal(compileRequests.length, count);
});

test('reports a failed runner on program stderr and preserves real program failures',async()=>{
  const start=compileRequests.length;
  const busy=await request('/api/execute',{language:'typescript',code:'runtime-126'});
  assert.equal(busy.data.errorCode,'provider_runner_unavailable');
  assert.equal(compileRequests.length-start,2);
  const actual=await request('/api/execute',{language:'typescript',code:'runtime-126-output'});
  assert.equal(actual.data.exitCode,126);
  assert.equal(actual.data.stdout,'program started');
  assert.equal(compileRequests.length-start,3);
  const spawn=await request('/api/execute',{language:'go',code:'cannot-spawn'});
  assert.equal(spawn.data.errorCode,'provider_runner_unavailable');
});
