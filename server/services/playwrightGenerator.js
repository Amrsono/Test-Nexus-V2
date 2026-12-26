const { GoogleGenerativeAI } = require('@google/generative-ai');
const dotenv = require('dotenv');
const path = require('path');
const prisma = require('../lib/prisma');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const CANDIDATE_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-1.5-pro'];

const SCOPE_LABELS = {
  happyPath: 'Happy Path / Core Flow',
  negative: 'Negative & Validation Errors',
  edgeCases: 'Edge Cases & Boundary Inputs',
  responsive: 'Responsive / Mobile Viewport Check',
  accessibility: 'Accessibility (a11y basics: labels, roles, keyboard focus)',
  consoleNetwork: 'Console & Network Error Monitoring (page.on console & failed 4xx/5xx responses)',
  screenshots: 'Visual Screenshot Capture at key steps',
  performance: 'Performance / Load Timing Check'
};

const BROWSER_LABELS = {
  chromium: 'Chromium',
  msedge: 'Microsoft Edge (channel: "msedge")',
  firefox: 'Firefox',
  webkit: 'WebKit (Safari)'
};

const getGeminiClient = async () => {
  let apiKey = null;
  try {
    const setting = await prisma.systemSettings.findUnique({ where: { key: 'GEMINI_API_KEY' } });
    if (setting && setting.value && setting.value.trim()) {
      apiKey = setting.value.trim();
    }
  } catch (err) {
    console.error('Error fetching GEMINI_API_KEY from settings:', err);
  }

  if (!apiKey && process.env.GEMINI_API_KEY) {
    apiKey = process.env.GEMINI_API_KEY.trim();
  }

  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in settings or .env file.');
  }

  return new GoogleGenerativeAI(apiKey);
};

const runWithFallback = async (prompt, onProgress) => {
  const genAI = await getGeminiClient();
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  let lastError;

  for (const modelName of CANDIDATE_MODELS) {
    let attempts = 0;
    while (attempts < 3) {
      try {
        const attemptLabel = attempts > 0 ? ` [Attempt ${attempts + 1}/3]` : '';
        if (onProgress) onProgress(`Automation AI: Generating with ${modelName}${attemptLabel}...`);
        const model = genAI.getGenerativeModel({ model: modelName });
        const result = await model.generateContent(prompt);
        const response = await result.response;
        let text = response.text().trim();

        // Strip markdown code fences if present
        text = text.replace(/^```(?:typescript|ts|javascript|js)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim();
        if (onProgress) onProgress('Automation AI: Playwright script ready.');
        return text;
      } catch (error) {
        lastError = error;
        const errStr = String(error).toLowerCase();
        const statusCode = error.status || error.response?.status || 0;
        const isNotFound = statusCode === 404 || errStr.includes('404') || errStr.includes('not found');
        const isRetryable =
          statusCode === 429 || statusCode === 503 || statusCode === 500 ||
          errStr.includes('429') || errStr.includes('quota') || errStr.includes('503');

        if (isNotFound) {
          if (onProgress) onProgress(`Automation AI: ${modelName} unavailable, switching model...`);
          break;
        }
        if (isRetryable) {
          attempts++;
          if (attempts < 3) {
            const waitTime = attempts * 15000;
            if (onProgress) onProgress(`Automation AI: Model busy/rate-limited. Retrying in ${waitTime / 1000}s...`);
            await sleep(waitTime);
            continue;
          }
        }
        break;
      }
    }
  }

  throw lastError || new Error('All AI models failed to generate the Playwright test.');
};

const generatePlaywrightTest = async ({ targetUrl, feature, prompt, scope = {}, browser = 'chromium', language = 'ts', testName }, onProgress) => {
  const selectedScopes = Object.entries(scope)
    .filter(([, enabled]) => Boolean(enabled))
    .map(([key]) => `- ${SCOPE_LABELS[key] || key}`)
    .join('\n') || '- Happy Path / Core Flow';

  const langLabel = language === 'js' ? 'JavaScript (.spec.js using CommonJS require)' : 'TypeScript (.spec.ts using ES import)';
  const importLine = language === 'js'
    ? "const { test, expect } = require('@playwright/test');"
    : "import { test, expect } from '@playwright/test';";

  const fullPrompt = `
You are a Principal QA Automation Engineer specializing in Playwright.
Generate a complete, clean, runnable Playwright test file.

TARGET DETAILS:
- Test Suite Name: ${testName || feature}
- Target URL: ${targetUrl}
- Feature / Flow to Test: ${feature}
- Browser Target: ${BROWSER_LABELS[browser] || browser}
- Language / Format: ${langLabel}

SELECTED TEST SCOPE:
${selectedScopes}

USER INSTRUCTIONS / PROMPT:
${prompt || 'Test the main user flow and verify expected UI state.'}

STRICT REQUIREMENTS:
1. Start the file with: ${importLine}
2. Use resilient, user-facing Playwright locators (getByRole, getByLabel, getByPlaceholder, getByTestId, getByText) over brittle CSS/XPath selectors.
3. Wrap logical steps in test.step(...) for clear reporting.
4. Include assertions for EVERY selected scope item above.
5. Never hardcode real credentials; use process.env.TEST_EMAIL / process.env.TEST_PASSWORD with sensible placeholder comments if login is needed.
6. If "consoleNetwork" is selected, attach page.on('console') and page.on('response') listeners to fail or report unexpected console errors and 4xx/5xx responses.
7. If "responsive" is selected, include a mobile viewport test (e.g. 390x844).
8. If "screenshots" is selected, capture screenshots using await page.screenshot({ path: 'test-results/<name>.png', fullPage: true }).
9. Output ONLY the raw runnable code. No markdown fences, no explanations before or after the code.
  `.trim();

  return runWithFallback(fullPrompt, onProgress);
};

const refinePlaywrightTest = async ({ code, instruction, language = 'ts', errorLog = '' }, onProgress) => {
  const langLabel = language === 'js' ? 'JavaScript (.spec.js)' : 'TypeScript (.spec.ts)';
  const errorSection = errorLog
    ? `\nLAST RUN ERROR LOG (fix the failure if relevant):\n${errorLog.slice(0, 3000)}\n`
    : '';

  const fullPrompt = `
You are a Principal QA Automation Engineer specializing in Playwright.
Update the existing ${langLabel} Playwright test according to the user's instruction.
${errorSection}
USER INSTRUCTION:
${instruction}

EXISTING CODE:
${code}

STRICT REQUIREMENTS:
1. Preserve working tests and imports unless the instruction asks to remove them.
2. Output ONLY the complete updated runnable code. No markdown fences, no explanations.
  `.trim();

  return runWithFallback(fullPrompt, onProgress);
};

module.exports = { generatePlaywrightTest, refinePlaywrightTest };
