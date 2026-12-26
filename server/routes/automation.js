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
const ARTIFACTS_ROOT = path.resolve(__dirname, '../automation-artifacts');

const findArtifactFiles = (dir, results = []) => {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      findArtifactFiles(full, results);
    } else if (/\.(png|webm)$/i.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
};

// GET /api/automation/artifacts/:runId/:filename
router.get('/artifacts/:runId/:filename', (req, res) => {
  const safeRunId = path.basename(req.params.runId);
  const safeFile = path.basename(req.params.filename);
  const filePath = path.join(ARTIFACTS_ROOT, safeRunId, safeFile);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'Artifact not found.' });
  res.sendFile(filePath);
});
const hasGithubRunner = Boolean(process.env.GITHUB_TOKEN);
const GITHUB_OWNER = process.env.GITHUB_OWNER || 'Amrsono';
const GITHUB_REPO = process.env.GITHUB_REPO || 'Test-Nexus-V2';
const GITHUB_REF = process.env.GITHUB_REF || 'main';
const GITHUB_WORKFLOW_FILE = process.env.GITHUB_WORKFLOW_FILE || 'playwright-runner.yml';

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
  const canRunLocally = !isServerless;
  const canRunInCloud = hasGithubRunner;
  const runnerMode = canRunLocally ? 'local' : (canRunInCloud ? 'github-actions' : 'none');

  res.json({
    canRunLocally,
    canRunInCloud,
    runnerMode,
    environment: isServerless ? 'serverless' : 'local',
    browsers: [
      { id: 'chromium', label: 'Chromium' },
      { id: 'msedge', label: 'Microsoft Edge' },
      { id: 'firefox', label: 'Firefox' },
      { id: 'webkit', label: 'WebKit (Safari)' }
    ]
  });
});

// GET /api/automation/runs/:runId (for polling cloud runs with live GitHub step updates)
router.get('/runs/:runId', async (req, res) => {
  try {
    let run = await prisma.automationRun.findUnique({
      where: { id: req.params.runId }
    });
    if (!run) return res.status(404).json({ error: 'Run not found.' });

    let githubMeta = null;

    if (run.status === 'RUNNING' && hasGithubRunner) {
      try {
        const ghHeaders = {
          Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'User-Agent': 'Test-Nexus-Automation-Runner'
        };
        const runsUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/actions/workflows/${GITHUB_WORKFLOW_FILE}/runs?per_page=5`;
        const runsRes = await fetch(runsUrl, { headers: ghHeaders });
        if (runsRes.ok) {
          const runsData = await runsRes.json();
          const createdMs = new Date(run.createdAt).getTime();
          // Find the workflow run started closest to (and around/after) this DB run
          const match = (runsData.workflow_runs || []).find((wf) => {
            const wfMs = new Date(wf.created_at).getTime();
            return wfMs >= createdMs - 30000;
          }) || (runsData.workflow_runs || [])[0];

          if (match) {
            let steps = [];
            const jobsRes = await fetch(match.jobs_url, { headers: ghHeaders });
            if (jobsRes.ok) {
              const jobsData = await jobsRes.json();
              const job = (jobsData.jobs || [])[0];
              if (job?.steps) {
                steps = job.steps.map((s) => ({
                  name: s.name,
                  status: s.status,
                  conclusion: s.conclusion
                }));
              }
            }
            let artifacts = [];
            if (match.artifacts_url) {
              const artRes = await fetch(match.artifacts_url, { headers: ghHeaders });
              if (artRes.ok) {
                const artData = await artRes.json();
                artifacts = (artData.artifacts || []).map((a) => ({
                  id: a.id,
                  name: a.name,
                  sizeBytes: a.size_in_bytes,
                  expired: a.expired,
                  url: `${match.html_url}#artifacts`
                }));
              }
            }
            githubMeta = {
              workflowRunId: match.id,
              status: match.status,
              conclusion: match.conclusion,
              htmlUrl: match.html_url,
              steps,
              artifacts
            };

            // If GitHub finished but callback hasn't updated DB yet, sync terminal state
            if (match.status === 'completed' && match.conclusion && run.status === 'RUNNING') {
              const mappedStatus = match.conclusion === 'success' ? 'PASS' : 'FAIL';
              const stepSummary = steps.map((s) => `- ${s.name}: ${s.conclusion || s.status}`).join('\n');
              run = await prisma.automationRun.update({
                where: { id: run.id },
                data: {
                  status: mappedStatus,
                  logs: `${run.logs}\nGitHub Actions finished (${match.conclusion}).\n${stepSummary}\n`,
                  durationMs: Math.max(0, new Date(match.updated_at).getTime() - new Date(match.created_at).getTime()),
                  errorMessage: mappedStatus === 'PASS' ? null : `GitHub Actions conclusion: ${match.conclusion}`
                }
              });
            }
          }
        }
      } catch (ghErr) {
        console.error('GitHub progress poll error:', ghErr.message);
      }
    }

    res.json({ run, github: githubMeta });
  } catch (error) {
    console.error('Automation run fetch error:', error);
    res.status(500).json({ error: error.message });
  }
});

// POST /api/automation/runs/:runId/callback (called by GitHub Actions runner)
router.post('/runs/:runId/callback', async (req, res) => {
  const expectedSecret = process.env.AUTOMATION_CALLBACK_SECRET;
  if (expectedSecret && req.headers['x-automation-secret'] !== expectedSecret) {
    return res.status(401).json({ error: 'Unauthorized callback.' });
  }

  const { status, logs, durationMs, errorMessage } = req.body || {};
  try {
    const updatedRun = await prisma.automationRun.update({
      where: { id: req.params.runId },
      data: {
        status: status || 'FAIL',
        logs: logs || '',
        durationMs: typeof durationMs === 'number' ? durationMs : null,
        errorMessage: errorMessage || null
      }
    });
    emitAutomationEvent('automation:complete', { run: updatedRun, testId: updatedRun.automationTestId });
    res.json({ ok: true, run: updatedRun });
  } catch (error) {
    console.error('Automation callback error:', error);
    res.status(500).json({ error: error.message });
  }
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
  const { id } = req.params;
  const { browser: overrideBrowser, headed = false } = req.body || {};

  // Serverless mode: dispatch to GitHub Actions runner
  if (isServerless) {
    if (!hasGithubRunner) {
      return res.status(400).json({
        error: 'Cloud Playwright runner is not configured yet. Add GITHUB_TOKEN in Vercel Environment Variables to enable GitHub Actions runs.'
      });
    }

    try {
      const testRecord = await prisma.automationTest.findUnique({ where: { id } });
      if (!testRecord) return res.status(404).json({ error: 'Automation test not found.' });

      const browser = overrideBrowser || testRecord.browser || 'chromium';
      const run = await prisma.automationRun.create({
        data: {
          automationTestId: testRecord.id,
          status: 'RUNNING',
          browser,
          headed: false,
          logs: `Dispatching Playwright test to GitHub Actions runner (${browser})...\n`
        }
      });

      const protocol = req.headers['x-forwarded-proto'] || 'https';
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const baseUrl = process.env.PUBLIC_API_URL || `${protocol}://${host}`;
      const callbackUrl = `${baseUrl}/api/automation/runs/${run.id}/callback`;
      const codeBase64 = Buffer.from(testRecord.code, 'utf8').toString('base64');

      const dispatchUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/actions/workflows/${GITHUB_WORKFLOW_FILE}/dispatches`;
      const ghRes = await fetch(dispatchUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'Test-Nexus-Automation-Runner'
        },
        body: JSON.stringify({
          ref: GITHUB_REF,
          inputs: {
            runId: run.id,
            testId: testRecord.id,
            testName: testRecord.name || 'generated',
            browser,
            language: testRecord.language || 'ts',
            codeBase64,
            callbackUrl
          }
        })
      });

      if (!ghRes.ok) {
        const ghText = await ghRes.text();
        const errMsg = `GitHub dispatch failed (${ghRes.status}): ${ghText}`;
        const failedRun = await prisma.automationRun.update({
          where: { id: run.id },
          data: { status: 'ERROR', logs: `${run.logs}${errMsg}\n`, errorMessage: errMsg }
        });
        return res.status(502).json({ error: errMsg, run: failedRun });
      }

      const updatedRun = await prisma.automationRun.update({
        where: { id: run.id },
        data: {
          logs: `${run.logs}Workflow dispatched to ${GITHUB_OWNER}/${GITHUB_REPO} (${GITHUB_REF}). Waiting for runner to finish...\n`
        }
      });

      return res.status(202).json({ run: updatedRun, mode: 'github-actions' });
    } catch (error) {
      console.error('GitHub runner dispatch error:', error);
      return res.status(500).json({ error: error.message });
    }
  }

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
  use: { headless: ${headed ? 'false' : 'true'}, screenshot: 'only-on-failure', video: 'retain-on-failure', trace: 'retain-on-failure' },
  projects: [${getBrowserProjectConfig(browser)}]
};\n`,
      'utf8'
    );

    const args = ['test', `${safeName}.spec.${ext}`, '--config=playwright.config.mjs'];
    const serverRoot = path.resolve(__dirname, '..');
    const serverNodeModules = path.join(serverRoot, 'node_modules');
    const playwrightCli = require.resolve('@playwright/test/cli', {
      paths: [serverRoot, path.resolve(serverRoot, '..')]
    });
    const child = spawn(process.execPath, [playwrightCli, ...args], {
      cwd: runDir,
      env: {
        ...process.env,
        NODE_PATH: serverNodeModules
      }
    });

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

      // Preserve failure screenshots (.png) and videos (.webm) before cleaning temp dir
      const localArtifacts = [];
      try {
        const mediaFiles = findArtifactFiles(path.join(runDir, 'test-results'));
        if (mediaFiles.length > 0) {
          const targetDir = path.join(ARTIFACTS_ROOT, run.id);
          fs.mkdirSync(targetDir, { recursive: true });
          mediaFiles.forEach((src, idx) => {
            const extName = path.extname(src);
            const destName = `${idx + 1}_${path.basename(src, extName).replace(/[^a-z0-9-_]/gi, '_')}${extName}`;
            fs.copyFileSync(src, path.join(targetDir, destName));
            localArtifacts.push({
              name: destName,
              type: extName.toLowerCase() === '.webm' ? 'video' : 'image',
              url: `/automation/artifacts/${run.id}/${destName}`
            });
          });
        }
      } catch (copyErr) {
        console.error('Failed to preserve Playwright artifacts:', copyErr.message);
      }

      const updatedRun = await prisma.automationRun.update({
        where: { id: run.id },
        data: {
          status,
          logs,
          durationMs,
          errorMessage: exitCode === 0 ? null : `Playwright exited with code ${exitCode}`
        }
      });
      emitAutomationEvent('automation:complete', {
        run: updatedRun,
        testId: testRecord.id,
        localArtifacts
      });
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
