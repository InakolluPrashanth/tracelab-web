const express = require('express');
const { rateLimit } = require('express-rate-limit');
const path = require('path');
const nodemailer = require('nodemailer');

const app = express();
const PORT = process.env.PORT || 10000;
const WANDBOX_API_URL = (process.env.WANDBOX_API_URL || 'https://wandbox.org/api').replace(/\/+$/, '');
const FRONTEND_ORIGINS = new Set(
  (process.env.FRONTEND_ORIGINS || process.env.FRONTEND_ORIGIN || 'https://tracelab-web.pages.dev,https://tracelab-free.netlify.app,https://tracelabcompiler.netlify.app')
    .split(',').map(s => s.trim()).filter(Boolean)
);
function isAllowedFrontendOrigin(origin) {
  if (FRONTEND_ORIGINS.has(origin)) return true;
  // Cloudflare Pages branch previews use a project-scoped subdomain. Match only
  // HTTPS hosts under this exact project so unrelated *.pages.dev sites stay blocked.
  return /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.tracelab-web\.pages\.dev$/i.test(origin);
}

app.set('trust proxy', 1);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && isAllowedFrontendOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '32kb' }));
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use('/api', rateLimit({
  windowMs: 60 * 1000,
  max: 20,
  skip: req => req.method === 'GET' && req.path === '/health',
  standardHeaders: true,
  legacyHeaders: false,
  message: { ok: false, error: 'Too many requests. Please wait a minute and try again.' }
}));

// Languages exposed by the existing TraceLab interface. Wandbox's live compiler
// catalog is checked at runtime; a language not listed there returns HTTP 501.
const SUPPORTED = {
  typescript: { id: 'typescript', name: 'TypeScript' },
  c: { id: 'c', name: 'C' },
  cpp: { id: 'cpp', name: 'C++' },
  java: { id: 'java', name: 'Java' },
  go: { id: 'go', name: 'Go' },
  kotlin: { id: 'kotlin', name: 'Kotlin' },
  swift: { id: 'swift', name: 'Swift' },
  ruby: { id: 'ruby', name: 'Ruby' },
  php: { id: 'php', name: 'PHP' },
  perl: { id: 'perl', name: 'Perl' },
  bash: { id: 'bash', name: 'Bash' },
  sql: { id: 'sql', name: 'SQL / SQLite' }
};

const WANDBOX_LANGUAGES = {
  typescript: 'TypeScript', c: 'C', cpp: 'C++', java: 'Java', go: 'Go',
  kotlin: 'Kotlin', swift: 'Swift', ruby: 'Ruby', php: 'PHP', perl: 'Perl',
  bash: 'Bash script', sql: 'SQL'
};
const COMPILER_NAME_PREFERENCES = {
  typescript: [/^wandbox-tsc$/i, /^tsc-head$/i, /^tsc-/i, /typescript/i],
  c: [/^gcc-head-c$/i, /^clang-head-c$/i, /^gcc-.*-c$/i, /^clang-.*-c$/i],
  cpp: [/^gcc-head$/i, /^clang-head$/i, /^g\+\+-head$/i, /^gcc-/i, /^clang-/i, /^g\+\+-/i],
  java: [/^openjdk-head$/i, /^java-head$/i, /^openjdk-/i, /^java-/i],
  kotlin: [/^kotlinc-head$/i, /^kotlin-/i, /kotlin/i],
  go: [/^go-head$/i, /^go-/i],
  swift: [/^swift-head$/i, /^swift-/i],
  ruby: [/^ruby-head$/i, /^ruby-/i],
  php: [/^php-head$/i, /^php-/i],
  perl: [/^perl-head$/i, /^perl-/i],
  bash: [/^wandbox-bash$/i, /^bash$/i, /bash/i],
  sql: [/^wandbox-sqlite3$/i, /^sqlite3-/i, /^sqlite-/i, /sqlite/i]
};

let compilersCache = null;
let compilersCacheAt = 0;
let compilersInFlight = null;
const COMPILERS_CACHE_MS = 5 * 60 * 1000;

function normalizeLanguage(value) {
  let language = '';
  if (typeof value === 'string') language = value.trim().toLowerCase();
  else if (value && typeof value === 'object') {
    const candidate = value.id ?? value.value ?? value.language ?? value.name;
    if (typeof candidate === 'string') language = candidate.trim().toLowerCase();
  }
  const aliases = { 'c++': 'cpp', 'sql / sqlite': 'sql', 'typescript': 'typescript' };
  return Object.hasOwn(aliases, language) ? aliases[language] : language;
}

async function readJson(response) {
  const text = await response.text();
  try { return { text, data: text ? JSON.parse(text) : {} }; }
  catch { return { text, data: { message: text || `HTTP ${response.status}` } }; }
}

async function getWandboxCompilers() {
  if (Array.isArray(compilersCache) && Date.now() - compilersCacheAt < COMPILERS_CACHE_MS) {
    return compilersCache;
  }
  if (compilersInFlight) return compilersInFlight;
  compilersInFlight = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(`${WANDBOX_API_URL}/list.json`, {
        headers: { Accept: 'application/json' }, signal: controller.signal
      });
      const { data } = await readJson(response);
      if (!response.ok) throw new Error(data.message || data.error || `Wandbox compiler-list request failed (HTTP ${response.status}).`);
      if (!Array.isArray(data)) throw new Error('Wandbox returned an unexpected compiler-list response.');
      compilersCache = data.filter(x => x && typeof x.name === 'string' && typeof x.language === 'string');
      compilersCacheAt = Date.now();
      return compilersCache;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('Timed out while asking Wandbox for its available compilers. Please retry.');
      throw error;
    } finally {
      clearTimeout(timer);
      compilersInFlight = null;
    }
  })();
  return compilersInFlight;
}

function compilerPreferenceScore(language, name) {
  const patterns = COMPILER_NAME_PREFERENCES[language] || [];
  const score = patterns.findIndex(pattern => pattern.test(name));
  return score === -1 ? patterns.length + 10 : score;
}

async function listWandboxCompilers(language) {
  const wantedLanguage = WANDBOX_LANGUAGES[language];
  if (!wantedLanguage) {
    const error = new Error(`Wandbox is not configured for ${language}.`);
    error.statusCode = 501;
    throw error;
  }
  const compilers = await getWandboxCompilers();
  const wanted = wantedLanguage.toLowerCase();
  const candidates = compilers.filter(item => String(item.language).trim().toLowerCase() === wanted);
  if (!candidates.length) {
    const error = new Error(language === 'kotlin'
      ? 'Wandbox does not currently list a Kotlin compiler. Kotlin needs a separate execution provider.'
      : `Wandbox does not currently list a compiler for ${wantedLanguage}.`);
    error.statusCode = 501;
    throw error;
  }
  candidates.sort((a, b) => {
    const diff = compilerPreferenceScore(language, a.name) - compilerPreferenceScore(language, b.name);
    if (diff) return diff;
    const aHead = /head/i.test(a.name), bHead = /head/i.test(b.name);
    if (aHead !== bHead) return aHead ? 1 : -1;
    return b.name.localeCompare(a.name, 'en', { numeric: true });
  });
  return candidates;
}

function isWandboxRunnerUnavailable(data) {
  // Match only the provider's entire startup diagnostic. Do not retry an
  // ordinary exit or a process that already produced output.
  const stderr = String(data?.program_error || '').trim();
  const cloneFailed = String(data?.status) === '126' &&
    /^(?:Error:\s*)?OCI runtime error:\s*(?:crun|runc):\s*clone:\s*Resource temporarily unavailable\.?$/i.test(stderr);
  const spawnFailed = String(data?.status) === '1' &&
    /^ERROR \(catatonit:\d+\): failed to fork child: Resource temporarily unavailable\r?\nERROR \(catatonit:\d+\): failed to spawn pid1: Resource temporarily unavailable$/i.test(stderr);
  if (!data?.program_output && !data?.signal && (cloneFailed || spawnFailed)) return true;
  const diagnostic = [data?.compiler_message, data?.compiler_output, data?.compiler_error]
    .filter(Boolean).join('\n');
  if (data?.program_output || data?.program_error || data?.program_message) return false;
  return /catatonit:\d+\).*failed to exec pid1: No such file or directory|OCI runtime error:[^\n]*\b(?:crun|runc)\b[^\n]*(?:clone|resource temporarily unavailable)/i.test(diagnostic);
}

async function compileWithWandbox(compiler, code, stdin) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const response = await fetch(`${WANDBOX_API_URL}/compile.json`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ compiler: compiler.name, code, stdin, save: false }),
      signal: controller.signal
    });
    const { data } = await readJson(response);
    if (!response.ok) {
      const error = new Error(data.message || data.error || data.compiler_error || `Wandbox execution failed (HTTP ${response.status}).`);
      error.statusCode = 502;
      throw error;
    }
    const hasStatus = /^\d+$/.test(String(data?.status));
    const hasDiagnostic = ['signal', 'compiler_message', 'compiler_error', 'program_error']
      .some(key => typeof data?.[key] === 'string' && data[key].trim());
    if (!hasStatus && !hasDiagnostic) {
      const error = new Error('Wandbox returned an unexpected execution response.');
      error.statusCode = 502;
      throw error;
    }
    return { data, compiler };
  } catch (error) {
    if (error.name === 'AbortError') {
      const timeoutError = new Error('Wandbox took too long to respond. Please try a shorter program or retry later.');
      timeoutError.statusCode = 503;
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function executeOnWandbox(language, code, stdin) {
  // Wandbox compiles Java from prog.java and launches the prog class. Rename
  // the class that owns main so ordinary submissions such as `public class
  // Core` work without requiring users to know Wandbox's internal filename.
  if (language === 'java') code = normalizeJavaEntryClass(code);
  const compilers = await listWandboxCompilers(language);
  const candidates = compilers.slice(0, 2);
  // Allow one more attempt when the only available runner failed to start.
  if (candidates.length === 1) candidates.push(candidates[0]);
  let lastResult;
  for (const compiler of candidates) {
    if (lastResult && compiler === candidates[0]) await new Promise(resolve => setTimeout(resolve, 500));
    lastResult = await compileWithWandbox(compiler, code, stdin);
    if (!isWandboxRunnerUnavailable(lastResult.data)) return lastResult;
  }
  return lastResult;
}

function maskJavaNonCode(source) {
  const chars = source.split('');
  const blank = (start, end) => {
    for (let i = start; i < end; i++) if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' ';
  };
  for (let i = 0; i < source.length;) {
    if (source.startsWith('//', i)) {
      let end = i + 2;
      while (end < source.length && source[end] !== '\n' && source[end] !== '\r') end++;
      blank(i, end);
      i = end;
      continue;
    }
    if (source.startsWith('/*', i)) {
      const close = source.indexOf('*/', i + 2);
      const end = close < 0 ? source.length : close + 2;
      blank(i, end);
      i = end;
      continue;
    }
    if (source.startsWith('"""', i)) {
      let end = i + 3;
      while (end < source.length) {
        if (source.startsWith('"""', end)) {
          let slashes = 0;
          for (let j = end - 1; j >= i && source[j] === '\\'; j--) slashes++;
          if (slashes % 2 === 0) { end += 3; break; }
        }
        end++;
      }
      blank(i, end);
      i = end;
      continue;
    }
    if (source[i] === '"' || source[i] === "'") {
      const quote = source[i];
      let end = i + 1;
      while (end < source.length) {
        if (source[end] === '\\') { end += 2; continue; }
        if (source[end++] === quote) break;
      }
      blank(i, Math.min(end, source.length));
      i = end;
      continue;
    }
    i++;
  }
  return chars.join('');
}

function normalizeJavaEntryClass(source) {
  const code = maskJavaNonCode(source);
  const declarations = [...code.matchAll(/\b(?:public\s+)?class\s+([A-Za-z_$][\w$]*)\b/g)];
  for (let i = 0; i < declarations.length; i++) {
    const match = declarations[i];
    const start = match.index;
    const open = code.indexOf('{', start);
    if (open < 0) continue;
    // Ignore nested class bodies when locating the entry method.
    let depth = 1, segment = '';
    for (let j = open + 1; j < code.length && depth; j++) {
      if (code[j] === '{') depth++;
      else if (code[j] === '}') depth--;
      else if (depth === 1) segment += code[j];
    }
    if (!/\bstatic\s+void\s+main\s*\(/.test(segment)) continue;
    const oldName = match[1];
    if (oldName === 'prog') return source;
    let result = '';
    let cursor = 0;
    for (const token of code.matchAll(/[A-Za-z_$][\w$]*/g)) {
      if (token[0] !== oldName) continue;
      result += source.slice(cursor, token.index) + 'prog';
      cursor = token.index + token[0].length;
    }
    return result + source.slice(cursor);
  }
  return source;
}

function health() {
  return { ok: true, service: 'TraceLab code execution backend', provider: 'Wandbox public API', executorConfigured: true, note: 'Public API; availability and throttling are controlled by Wandbox.' };
}

app.get('/api/health', (_req, res) => {
  // Warm the compiler catalog in parallel with the client's input collection.
  // The actual compile request shares this in-flight lookup if it finishes first.
  void getWandboxCompilers().catch(() => {});
  return res.json({ ...health(), timestamp: new Date().toISOString() });
});
app.get('/api/runtimes', async (_req, res) => {
  try {
    const compilers = await getWandboxCompilers();
    const available = new Set(compilers.map(item => String(item.language).trim().toLowerCase()));
    const runtimes = Object.entries(SUPPORTED)
      .filter(([id]) => available.has(String(WANDBOX_LANGUAGES[id] || '').toLowerCase()))
      .map(([id, item]) => ({ id, name: item.name }));
    return res.json(runtimes);
  } catch (error) {
    return res.status(error.statusCode || 503).json({ ok: false, error: error.message || 'Could not check available compilers.' });
  }
});

app.get('/api/diagnostics', async (_req, res) => {
  try {
    const compilers = await getWandboxCompilers();
    const availableLanguages = [...new Set(compilers.map(item => item.language))].sort();
    return res.json({
      ok: true, backend: true, provider: true, providerName: 'Wandbox public API',
      credentialsConfigured: true, compilerCount: compilers.length, availableLanguages,
      note: 'Wandbox is configured. Public service availability and request throttling are controlled by Wandbox.'
    });
  } catch (error) {
    return res.status(error.statusCode || 503).json({
      ok: false, backend: true, provider: false, providerName: 'Wandbox public API',
      error: error.message || 'Could not reach Wandbox.'
    });
  }
});

app.post('/api/execute', async (req, res) => {
  const body = req.body || {};
  let { language, code, stdin = '' } = body;
  // Accept common aliases so integrations with `lang` / `source` still run.
  language ??= body.lang ?? body.languageId;
  code ??= body.source ?? body.program;
  language = normalizeLanguage(language);
  if (!language) return res.status(400).json({ ok: false, error: 'Choose a programming language before running the code.' });
  if (typeof code !== 'string') return res.status(400).json({ ok: false, error: 'No source code was received. Paste or type code into the editor, then try again.' });
  if (!code.trim()) return res.status(400).json({ ok: false, error: 'The code editor is empty. Add code before running it.' });
  if (code.length > 18000) return res.status(413).json({ ok: false, error: 'Code is limited to 18,000 characters.' });
  if (typeof stdin !== 'string') return res.status(400).json({ ok: false, error: 'Program input must be text.' });
  if (stdin.length > 8000) return res.status(413).json({ ok: false, error: 'Input is limited to 8,000 characters.' });
  if (!Object.hasOwn(SUPPORTED, language)) return res.status(400).json({ ok: false, error: `Unsupported language: ${language}` });

  try {
    const { data, compiler } = await executeOnWandbox(language, code, stdin);
    const programError = String(data.program_error || '');
    const programOutput = String(data.program_output ?? (programError ? '' : data.program_message) ?? '');
    const compilerOutput = String(data.compiler_output || '').trimEnd();
    const compilerError = String(data.compiler_error || '').trimEnd();
    const compilerMessage = String(data.compiler_message || '').trimEnd();
    const status = data.status == null ? null : String(data.status);
    const signal = data.signal ? String(data.signal) : '';
    const compileMessage = compilerMessage || [compilerOutput, compilerError].filter(Boolean).join('\n');
    if (isWandboxRunnerUnavailable(data)) {
      return res.json({
        ok: false,
        output: `${SUPPORTED[language].name} is temporarily unavailable on Wandbox. Its runner could not start, so your code and input were not executed. Please try again later or choose another language.`,
        runtime: SUPPORTED[language].name,
        compiler: compiler.name,
        retryable: true,
        errorCode: 'provider_runner_unavailable'
      });
    }
    const failed = Boolean(signal) || status !== '0';
    const hasProgramOutput = Boolean(programOutput || programError);
    const parts = [];
    if (compileMessage) {
      const heading = failed && !signal && !hasProgramOutput ? 'Compilation failed' : 'Compiler diagnostics';
      parts.push(heading + ':\n' + compileMessage);
    }
    if (programOutput) parts.push(programOutput);
    if (programError) parts.push('stderr:\n' + programError);
    if (signal) parts.push('Signal: ' + signal);
    if (status !== null && status !== '0') parts.push('Exit code: ' + status);
    const output = parts.reduce((text, part) => text + (text && !text.endsWith('\n') ? '\n' : '') + part, '') || '(No output.)';
    return res.json({
      ok: !failed, output, stdout: programOutput, stderr: programError, diagnostics: compileMessage,
      exitCode: status === null ? null : Number(status), signal: signal || null,
      runtime: SUPPORTED[language].name, compiler: compiler.name, executionTime: null, memoryUsed: null
    });
  } catch (error) {
    return res.status(error.statusCode || 503).json({ ok: false, error: error.message || 'Wandbox execution service is temporarily unavailable.', retryable: error.statusCode !== 501 });
  }
});

function getFeedbackSmtpSettings() {
  const host = (process.env.SMTP_HOST || '').trim();
  const user = (process.env.SMTP_USER || '').trim();
  const pass = process.env.SMTP_PASS || '';
  const to = (process.env.FEEDBACK_EMAIL_TO || '').trim();
  const from = (process.env.SMTP_FROM || user).trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const secureSetting = (process.env.SMTP_SECURE || '').trim().toLowerCase();
  if (!host || !user || !pass || !to || !from) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (secureSetting && secureSetting !== 'true' && secureSetting !== 'false') return null;
  return { host, user, pass, to, from, port, secure: secureSetting ? secureSetting === 'true' : port === 465 };
}

app.post('/api/feedback', async (req, res) => {
  const body = req.body || {};
  const category = ['idea', 'bug', 'other'].includes(body.category) ? body.category : '';
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (!category) return res.status(400).json({ ok: false, error: 'Choose a feedback category.' });
  if (message.length < 5) return res.status(400).json({ ok: false, error: 'Please enter at least 5 characters of feedback.' });
  if (message.length > 1500) return res.status(413).json({ ok: false, error: 'Feedback is limited to 1,500 characters.' });
  const rating = Number.isInteger(body.rating) && body.rating >= 1 && body.rating <= 5 ? body.rating : null;
  const feedback = { category, rating, message, receivedAt: new Date().toISOString() };

  // Render logs are the no-cost fallback and keep a copy if email is not configured
  // or the SMTP provider is temporarily unavailable.
  console.info('TraceLab feedback received', JSON.stringify(feedback));
  const smtp = getFeedbackSmtpSettings();
  if (!smtp) {
    return res.json({
      ok: true,
      message: 'Feedback was recorded in the Render service logs. Email alerts are not configured yet.'
    });
  }

  try {
    const transporter = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      requireTLS: !smtp.secure,
      auth: { user: smtp.user, pass: smtp.pass },
      connectionTimeout: 8000,
      greetingTimeout: 8000,
      socketTimeout: 15000
    });
    await transporter.sendMail({
      from: smtp.from,
      to: smtp.to,
      subject: `TraceLab feedback: ${category}`,
      text: [
        'New feedback was submitted through TraceLab.',
        `Category: ${category}`,
        `Rating: ${rating === null ? 'Not provided' : rating + ' / 5'}`,
        `Received: ${feedback.receivedAt}`,
        '',
        message
      ].join('\n')
    });
    return res.json({
      ok: true,
      message: 'Thanks — your feedback was emailed to TraceLab and recorded in Render logs.'
    });
  } catch (error) {
    console.error('TraceLab feedback email delivery failed', JSON.stringify({
      code: typeof error?.code === 'string' ? error.code : 'EMAIL_DELIVERY_ERROR',
      receivedAt: feedback.receivedAt
    }));
    return res.json({
      ok: true,
      message: 'Your feedback was recorded in Render logs, but its email alert could not be sent.'
    });
  }
});

app.use((error, _req, res, _next) => {
  if (error?.type === 'entity.parse.failed') {
    return res.status(400).json({ ok: false, error: 'The execution request was not valid JSON. Please try again.' });
  }
  if (error?.type === 'entity.too.large') {
    return res.status(413).json({ ok: false, error: 'The request is too large. Shorten the code or input and try again.' });
  }
  console.error('Unhandled request error:', error);
  return res.status(500).json({ ok: false, error: 'TraceLab hit an unexpected server error. Please retry.' });
});

app.use(express.static(path.join(__dirname, 'public')));
app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ ok: false, error: 'Not found' });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});


if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`TraceLab backend listening on ${PORT}`);
    console.log('Execution provider: Wandbox public API');
  });
}

module.exports = { app, normalizeLanguage, normalizeJavaEntryClass, getWandboxCompilers };
