const express = require('express');
const router = express.Router();
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');
const prisma = require('../lib/prisma');
const { emitStatus, getIO } = require('../socket');
const { generatePlaywrightTest, refinePlaywrightTest } = require('../services/playwrightGenerator');

const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

const emitAutomationEvent = (event, payload) => {
  try {
    const io = getIO();
    if (io) io.emit(event, payload);
  } catch {
    // Socket not initialized in serverless mode
  }
};

const getBrowserProjectConfig = (browser) => {
  switch (browser) {
    case 'msedge':
      return `{ name: 'msedge', use: { browserName: 'chromium', channel: 'msedge' } }`;
    case 'firefox':
      return `{ name: 'firefox', use: { browserName: 'firefox' } }`;
    case 'webkit':
      return `{ name: 'webkit', use: { browserName: 'webkit' } }`;
    case 'chromium':
    default:
      return `{ name: 'chromium', use: { browserName: 'chromium' } }`;
  }
};

// GET /api/automation/capabilities
router.get('/capabilities', (req, res) => {
  res.json({
    canRunLocally: !isServerless,
    environment: isServerless ? 'serverless' : 'local',
    browsers: [
      { id: 'chromium', label: 'Chromium' },
      { id: 'msedge', label: 'Microsoft Edge' },
      { id: 'firefox', label: 'Firefox' },
      { id: 'webkit', label: 'WebKit (Safari)' }
    ]
  });
});

// POST /api/automation/generate
router.post('/generate', async (req, res) => {
  const { targetUrl, feature, prompt, scope, browser, language, testName } = req.body;
  if (!targetUrl || !feature) {
    return res.status(400).json({ error: 'Target URL and Feature are required.' });
  }

  try {
    const code = await generatePlaywrightTest(
      { targetUrl, feature, prompt, scope, browser, language, testName },
      (msg) => emitStatus(msg)
    );
    res.json({ code });
  } catch (error) {
    console.error('Automation generate error:', error);
    res.status(500).json({ error: error.message || 'Failed to generate Playwright test.' });
  }
});

// POST /api/automation/refine
router.post('/refine', async (req, res) => {
  const { code, instruction, language, errorLog } = req.body;
  if (!code || !instruction) {
    return res.status(400).json({ error: 'Existing code and refinement instruction are required.' });
  }

  try {
    const updatedCode = await refinePlaywrightTest(
      { code, instruction, language, errorLog },
      (msg) => emitStatus(msg)
    );
    res.json({ code: updatedCode });
  } catch (error) {
    console.error('Automation refine error:', error);
    res.status(500).json({ error: error.message || 'Failed to refine Playwright test.' });
  }
});

// GET /api/automation?projectId=...
router.get('/', async (req, res) => {
  const { projectId } = req.query;
  try {
    const where = projectId ? { projectId } : {};
    const tests = await prisma.automationTest.findMany({
      where,
      include: {
        runs: {
          orderBy: { createdAt: 'desc' },
          take: 5
        }
      },
      orderBy: { updatedAt: 'desc' }
    });
    res.json(tests);
  } catch (error) {
    console.error('Automation list error:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/automation
router.post('/', async (req, res) => {
  const { name, targetUrl, feature, prompt, scope, browser, language, code, projectId } = req.body;
  if (!projectId || !name || !code) {
    return res.status(400).json({ error: 'projectId, name, and code are required.' });
  }
  try {
    const created = await prisma.automationTest.create({
      data: {
        name,
        targetUrl: targetUrl || '',
        feature: feature || '',
        prompt: prompt || '',
        scope: typeof scope === 'string' ? scope : JSON.stringify(scope || {}),
        browser: browser || 'chromium',
        language: language || 'ts',
        code,
        projectId
      },
      include: { runs: true }
    });
    res.status(201).json(created);
  } catch (error) {
    console.error('Automation create error:', error);
    res.status(500).json({ error: error.message });
  }
});

// PUT /api/automation/:id
router.put('/:id', async (req, res) => {
  const { id } = req.params;
  const { name, targetUrl, feature, prompt, scope, browser, language, code } = req.body;
  try {
    const updated = await prisma.automationTest.update({
      where: { id },
      data: {
        ...(name !== undefined && { name }),
        ...(targetUrl !== undefined && { targetUrl }),
        ...(feature !== undefined && { feature }),
        ...(prompt !== undefined && { prompt }),
        ...(scope !== undefined && { scope: typeof scope === 'string' ? scope : JSON.stringify(scope) }),
        ...(browser !== undefined && { browser }),
        ...(language !== undefined && { language }),
        ...(code !== undefined && { code })
      },
      include: {
        runs: { orderBy: { createdAt: 'desc' }, take: 5 }
      }
    });
    res.json(updated);
  } catch (error) {
    console.error('Automation update error:', error);
    res.status(500).json({ error: error.message });
  }
});

// DELETE /api/automation/:id
router.delete('/:id', async (req, res) => {
  const { id } = req.params;
  try {
    await prisma.automationTest.delete({ where: { id } });
    res.json({ ok: true });
  } catch (error) {
    console.error('Automation delete error:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/automation/:id/run
router.post('/:id/run', async (req, res) => {
  if (isServerless) {
    return res.status(400).json({
      error: 'Live Playwright execution is not available on serverless hosting (Vercel). Use Export (.spec) mode or run Test Nexus locally.'
    });
  }

  const { id } = req.params;
  const { browser: overrideBrowser, headed = false } = req.body || {};

  try {
    const testRecord = await prisma.automationTest.findUnique({ where: { id } });
    if (!testRecord) return res.status(404).json({ error: 'Automation test not found.' });

    const browser = overrideBrowser || testRecord.browser || 'chromium';
    const ext = testRecord.language === 'js' ? 'js' : 'ts';

    const run = await prisma.automationRun.create({
      data: {
        automationTestId: testRecord.id,
        status: 'RUNNING',
        browser,
        headed: Boolean(headed),
        logs: `Starting Playwright run (${browser}, ${headed ? 'headed' : 'headless'})...\n`
      }
    });

    // Return immediately while streaming live logs over Socket.IO
    res.status(202).json({ run });

    const startTime = Date.now();
    const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'testnexus-pw-'));
    const safeName = (testRecord.name || 'generated').replace(/[^a-z0-9-_]/gi, '_').toLowerCase();
    const specFile = path.join(runDir, `${safeName}.spec.${ext}`);
    const configFile = path.join(runDir, 'playwright.config.mjs');

    fs.writeFileSync(specFile, testRecord.code, 'utf8');
    fs.writeFileSync(
      configFile,
      `export default {
  testDir: '.',
  timeout: 60000,
  reporter: [['list']],
  use: { headless: ${headed ? 'false' : 'true'}, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
  projects: [${getBrowserProjectConfig(browser)}]
};\n`,
      'utf8'
    );

    const args = ['playwright', 'test', `${safeName}.spec.${ext}`, '--config=playwright.config.mjs'];
    const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
    const child = spawn(npxCmd, args, { cwd: runDir, env: { ...process.env } });

    let logs = `Starting Playwright run (${browser}, ${headed ? 'headed' : 'headless'})...\n`;
    const appendLog = (chunk) => {
      const text = chunk.toString();
      logs += text;
      emitAutomationEvent('automation:log', { runId: run.id, testId: testRecord.id, chunk: text });
    };

    child.stdout.on('data', appendLog);
    child.stderr.on('data', appendLog);

    child.on('error', async (err) => {
      const durationMs = Date.now() - startTime;
      const errMsg = `Failed to spawn Playwright runner: ${err.message}\nMake sure @playwright/test is installed locally (npm i -D @playwright/test && npx playwright install).`;
      logs += `\n${errMsg}\n`;
      emitAutomationEvent('automation:log', { runId: run.id, testId: testRecord.id, chunk: `\n${errMsg}\n` });
      const updatedRun = await prisma.automationRun.update({
        where: { id: run.id },
        data: { status: 'ERROR', logs, durationMs, errorMessage: err.message }
      });
      emitAutomationEvent('automation:complete', { run: updatedRun, testId: testRecord.id });
      fs.rmSync(runDir, { recursive: true, force: true });
    });

    child.on('close', async (exitCode) => {
      const durationMs = Date.now() - startTime;
      const status = exitCode === 0 ? 'PASS' : 'FAIL';
      const updatedRun = await prisma.automationRun.update({
        where: { id: run.id },
        data: {
          status,
          logs,
          durationMs,
          errorMessage: exitCode === 0 ? null : `Playwright exited with code ${exitCode}`
        }
      });
      emitAutomationEvent('automation:complete', { run: updatedRun, testId: testRecord.id });
      fs.rmSync(runDir, { recursive: true, force: true });
    });
  } catch (error) {
    console.error('Automation run error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: error.message });
    }
  }
});

module.exports = router;
