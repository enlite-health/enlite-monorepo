// Spec 134 (F13-18): proves the chat Content Security Policy with the real nginx.conf and the real build.
// Run after `pnpm build`: node e2e/chat/csp.mjs
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const NAME = 'chat134-panel-nginx';
const ORIGIN = 'http://127.0.0.1:8190';
const root = fileURLToPath(new URL('../..', import.meta.url));
const docker = (...args) => execFileSync('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });

function check(ok, message) {
  if (!ok) throw new Error(message);
}

async function waitForNginx() {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (await fetch(`${ORIGIN}/health`).then((r) => r.ok, () => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('nginx did not answer /health');
}

async function checkHeader(path, expected) {
  const response = await fetch(ORIGIN + path);
  check(response.status === 200, `${path}: status ${response.status}`);
  const policy = response.headers.get('content-security-policy');
  const seen = policy ? `csp ${policy.split(';')[0]}; unsafe-inline ${policy.split("'unsafe-inline'").length - 1}` : 'csp absent';
  console.log(`${path}: ${seen}`);
  check(seen === expected, `${path}: expected "${expected}"`);
}

async function openPage(browser, violations) {
  const context = await browser.newContext();
  await context.route('**/*', (route) =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await context.exposeFunction('reportViolation', (directive) => violations.push(directive));
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => window.reportViolation(e.violatedDirective));
  });
  return context.newPage();
}

/** Loads the built app on /admin/chat. Only the first document counts: it is the one that carries the policy. */
async function checkBundle(browser) {
  const violations = [];
  const page = await openPage(browser, violations);
  let documents = 0;
  let scripts = 0;
  page.on('request', (request) => {
    if (request.resourceType() === 'document') documents += 1;
  });
  page.on('response', (response) => {
    if (documents === 1 && response.request().resourceType() === 'script' && response.ok()) scripts += 1;
  });
  await page.goto(`${ORIGIN}/admin/chat`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(1000);
  console.log(`bundle: scripts loaded ${scripts}; violations ${violations.length}`);
  check(scripts > 0, 'bundle: no script loaded');
  check(violations.length === 0, `bundle: violated ${violations.join(', ')}`);
  await page.context().close();
}

/** Proves the instrument can fail: an inline script on the chat document must be reported and must not run. */
async function checkControl(browser) {
  const violations = [];
  const page = await openPage(browser, violations);
  await page.route('**/*.js', (route) => route.abort()); // the app must not redirect away from the document under test
  await page.goto(`${ORIGIN}/admin/chat`);
  await page.evaluate(() => {
    const script = document.createElement('script');
    script.textContent = 'window.__inlineRan = true;';
    document.body.appendChild(script);
  });
  await page.waitForTimeout(500);
  const executed = await page.evaluate(() => (window.__inlineRan ? 1 : 0));
  console.log(`control: inline script violations ${violations.length}; executed ${executed}`);
  check(violations.length === 1 && executed === 0, 'control: the policy did not block the inline script');
  await page.context().close();
}

let started = false;
let browser;
try {
  docker('run', '-d', '--name', NAME, '-p', '127.0.0.1:8190:8080',
    '-v', `${root}nginx.conf:/etc/nginx/conf.d/default.conf:ro`,
    '-v', `${root}dist:/usr/share/nginx/html:ro`,
    'nginx:stable-alpine');
  started = true;
  await waitForNginx();
  const chat = "csp script-src 'self'; unsafe-inline 0";
  await checkHeader('/admin/chat', chat);
  await checkHeader('/admin/chat?c=1', chat);
  await checkHeader('/admin', 'csp absent');
  browser = await chromium.launch();
  await checkBundle(browser);
  await checkControl(browser);
  console.log('CSP: ok');
} catch (error) {
  console.error(`CSP: FAILED, ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser?.close();
  // Only the container this run created is removed.
  if (started) docker('rm', '-f', NAME);
}
