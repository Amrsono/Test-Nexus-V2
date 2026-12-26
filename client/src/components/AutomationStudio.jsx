import React, { useState, useEffect, useRef } from 'react';
import axios from 'axios';
import {
  Play, Sparkles, Download, Save, Copy, Check, Trash2, Terminal,
  Globe, Layers, RefreshCw, AlertCircle, CheckCircle2, Clock, Wand2,
  FileCode2, Laptop, Cloud
} from 'lucide-react';

const SCOPE_OPTIONS = [
  { id: 'happyPath', label: 'Happy Path / Core Flow' },
  { id: 'negative', label: 'Negative & Validation Errors' },
  { id: 'edgeCases', label: 'Edge Cases & Boundary Inputs' },
  { id: 'responsive', label: 'Responsive / Mobile Viewport' },
  { id: 'accessibility', label: 'Accessibility (a11y basics)' },
  { id: 'consoleNetwork', label: 'Console & Network Errors' },
  { id: 'screenshots', label: 'Visual Screenshot Capture' },
  { id: 'performance', label: 'Performance / Load Timing' }
];

const BROWSER_OPTIONS = [
  { id: 'chromium', label: 'Chromium' },
  { id: 'msedge', label: 'Microsoft Edge' },
  { id: 'firefox', label: 'Firefox' },
  { id: 'webkit', label: 'WebKit (Safari)' }
];

const AutomationStudio = ({ apiBase, socket, projectId, isDark }) => {
  const [mode, setMode] = useState('export'); // 'export' | 'local'
  const [canRunLocally, setCanRunLocally] = useState(true);
  const [canRunInCloud, setCanRunInCloud] = useState(false);
  const [runnerMode, setRunnerMode] = useState('local'); // 'local' | 'github-actions' | 'none'
  const pollTimerRef = useRef(null);

  const [testName, setTestName] = useState('');
  const [targetUrl, setTargetUrl] = useState('');
  const [feature, setFeature] = useState('');
  const [prompt, setPrompt] = useState('');
  const [browser, setBrowser] = useState('chromium');
  const [language, setLanguage] = useState('ts');
  const [headed, setHeaded] = useState(false);

  const [scope, setScope] = useState({
    happyPath: true,
    negative: true,
    edgeCases: false,
    responsive: false,
    accessibility: false,
    consoleNetwork: false,
    screenshots: false,
    performance: false
  });

  const [code, setCode] = useState('');
  const [refineInstruction, setRefineInstruction] = useState('');
  const [activeTestId, setActiveTestId] = useState(null);
  const [savedTests, setSavedTests] = useState([]);

  const [isGenerating, setIsGenerating] = useState(false);
  const [isRefining, setIsRefining] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [copied, setCopied] = useState(false);
  const [localRunnerOnline, setLocalRunnerOnline] = useState(false);
  const [checkingLocalRunner, setCheckingLocalRunner] = useState(false);
  const [copiedStartCmd, setCopiedStartCmd] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [refineFeedback, setRefineFeedback] = useState('');

  const [runLogs, setRunLogs] = useState('');
  const [lastRun, setLastRun] = useState(null);
  const [githubMeta, setGithubMeta] = useState(null);
  const [localArtifacts, setLocalArtifacts] = useState([]);
  const [elapsedSec, setElapsedSec] = useState(0);
  const logEndRef = useRef(null);
  const elapsedTimerRef = useRef(null);

  useEffect(() => {
    axios.get(`${apiBase}/automation/capabilities`)
      .then((res) => {
        setCanRunLocally(Boolean(res.data?.canRunLocally));
        setCanRunInCloud(Boolean(res.data?.canRunInCloud));
        setRunnerMode(res.data?.runnerMode || (res.data?.canRunLocally ? 'local' : 'none'));
      })
      .catch(() => {
        setCanRunLocally(false);
        setCanRunInCloud(false);
        setRunnerMode('none');
      });
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      if (elapsedTimerRef.current) clearInterval(elapsedTimerRef.current);
    };
  }, [apiBase]);

  useEffect(() => {
    if (isRunning) {
      setElapsedSec(0);
      elapsedTimerRef.current = setInterval(() => {
        setElapsedSec((prev) => prev + 1);
      }, 1000);
    } else if (elapsedTimerRef.current) {
      clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
    return () => {
      if (elapsedTimerRef.current) {
        clearInterval(elapsedTimerRef.current);
        elapsedTimerRef.current = null;
      }
    };
  }, [isRunning]);

  useEffect(() => {
    if (projectId) {
      fetchSavedTests();
    }
  }, [projectId]);

  useEffect(() => {
    if (!socket) return;

    const handleLog = (data) => {
      setRunLogs((prev) => prev + (data.chunk || ''));
    };

    const handleComplete = (data) => {
      setIsRunning(false);
      setLastRun(data.run || null);
      if (Array.isArray(data.localArtifacts)) {
        setLocalArtifacts(data.localArtifacts);
      }
      if (projectId) fetchSavedTests();
    };

    socket.on('automation:log', handleLog);
    socket.on('automation:complete', handleComplete);
    return () => {
      socket.off('automation:log', handleLog);
      socket.off('automation:complete', handleComplete);
    };
  }, [socket, projectId]);

  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [runLogs]);

  const fetchSavedTests = async () => {
    try {
      const res = await axios.get(`${apiBase}/automation`, { params: { projectId } });
      setSavedTests(Array.isArray(res.data) ? res.data : []);
    } catch (err) {
      console.error('Failed to load automation tests:', err);
    }
  };

  const toggleScope = (id) => {
    setScope((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleGenerate = async () => {
    setErrorMsg('');
    setStatusMsg('');
    if (!targetUrl.trim() || !feature.trim()) {
      setErrorMsg('Please enter both Target URL and Feature to be tested.');
      return;
    }
    setIsGenerating(true);
    try {
      const res = await axios.post(`${apiBase}/automation/generate`, {
        testName: testName.trim() || feature.trim(),
        targetUrl: targetUrl.trim(),
        feature: feature.trim(),
        prompt: prompt.trim(),
        scope,
        browser,
        language
      });
      setCode(res.data.code || '');
      if (!testName.trim()) setTestName(feature.trim());
      setStatusMsg('Playwright test generated successfully.');
    } catch (err) {
      setErrorMsg(err.response?.data?.error || err.message || 'Failed to generate test.');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleRefine = async (customInstruction, includeErrorLog = false) => {
    const instruction = (customInstruction ?? refineInstruction).trim();
    if (!code.trim() || !instruction) {
      setErrorMsg('Generate a test and enter a refinement instruction first.');
      return;
    }
    setErrorMsg('');
    setStatusMsg('');
    setRefineFeedback('');
    setIsRefining(true);
    try {
      const res = await axios.post(`${apiBase}/automation/refine`, {
        code,
        instruction,
        language,
        errorLog: includeErrorLog ? runLogs : ''
      });
      setCode(res.data.code || '');
      if (!customInstruction) setRefineInstruction('');
      const msg = includeErrorLog
        ? 'AI fix applied to the script — click Run to re-test.'
        : 'Script refined successfully — click Save or Run to verify.';
      setStatusMsg(msg);
      setRefineFeedback(msg);
    } catch (err) {
      setErrorMsg(err.response?.data?.error || err.message || 'Failed to refine test.');
    } finally {
      setIsRefining(false);
    }
  };

  const handleSave = async () => {
    if (!projectId) {
      setErrorMsg('Please select or create a project first.');
      return null;
    }
    if (!code.trim()) {
      setErrorMsg('Nothing to save yet. Generate a Playwright test first.');
      return null;
    }
    setErrorMsg('');
    setIsSaving(true);
    try {
      const payload = {
        name: testName.trim() || feature.trim() || 'Untitled Playwright Test',
        targetUrl: targetUrl.trim(),
        feature: feature.trim(),
        prompt: prompt.trim(),
        scope,
        browser,
        language,
        code,
        projectId
      };
      const res = activeTestId
        ? await axios.put(`${apiBase}/automation/${activeTestId}`, payload)
        : await axios.post(`${apiBase}/automation`, payload);
      setActiveTestId(res.data.id);
      setStatusMsg('Automation test saved to project.');
      await fetchSavedTests();
      return res.data;
    } catch (err) {
      setErrorMsg(err.response?.data?.error || err.message || 'Failed to save test.');
      return null;
    } finally {
      setIsSaving(false);
    }
  };

  const handleRun = async () => {
    if (!code.trim()) {
      setErrorMsg('Generate a Playwright test before running.');
      return;
    }
    setErrorMsg('');
    setStatusMsg('');
    setRunLogs('');
    setLastRun(null);
    setGithubMeta(null);
    setLocalArtifacts([]);

    // Ensure the latest code is saved before running
    let testId = activeTestId;
    const saved = await handleSave();
    if (saved?.id) testId = saved.id;
    if (!testId) return;

    setIsRunning(true);
    try {
      const res = await axios.post(`${apiBase}/automation/${testId}/run`, {
        browser,
        headed: runnerMode === 'local' ? headed : false
      });
      const startedRun = res.data.run;
      setLastRun(startedRun);
      setRunLogs(startedRun?.logs || '');

      // When dispatched to GitHub Actions on Vercel, poll until completion
      if (res.data.mode === 'github-actions' && startedRun?.id) {
        if (pollTimerRef.current) clearInterval(pollTimerRef.current);
        pollTimerRef.current = setInterval(async () => {
          try {
            const pollRes = await axios.get(`${apiBase}/automation/runs/${startedRun.id}`);
            const current = pollRes.data.run;
            if (pollRes.data.github) setGithubMeta(pollRes.data.github);
            if (current) {
              setLastRun(current);
              if (current.logs) setRunLogs(current.logs);
              if (current.status !== 'RUNNING') {
                clearInterval(pollTimerRef.current);
                pollTimerRef.current = null;
                setIsRunning(false);
                if (projectId) fetchSavedTests();
              }
            }
          } catch {
            // Keep polling briefly on transient errors
          }
        }, 5000);
      }
    } catch (err) {
      setIsRunning(false);
      setErrorMsg(err.response?.data?.error || err.message || 'Failed to start Playwright run.');
    }
  };

  const checkLocalRunner = async () => {
    setCheckingLocalRunner(true);
    try {
      const res = await fetch('http://localhost:5000/api/health');
      setLocalRunnerOnline(res.ok);
    } catch {
      setLocalRunnerOnline(false);
    } finally {
      setCheckingLocalRunner(false);
    }
  };

  useEffect(() => {
    checkLocalRunner();
  }, []);

  const handleCopyStartCommand = async () => {
    await navigator.clipboard.writeText('npm --prefix server start');
    setCopiedStartCmd(true);
    setTimeout(() => setCopiedStartCmd(false), 1800);
  };

  const handleCopy = async () => {
    if (!code) return;
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    if (!code) return;
    const safeName = (testName || feature || 'playwright_test').replace(/[^a-z0-9-_]/gi, '_').toLowerCase();
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${safeName}.spec.${language}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const loadSavedTest = (t) => {
    setActiveTestId(t.id);
    setTestName(t.name || '');
    setTargetUrl(t.targetUrl || '');
    setFeature(t.feature || '');
    setPrompt(t.prompt || '');
    setBrowser(t.browser || 'chromium');
    setLanguage(t.language || 'ts');
    setCode(t.code || '');
    try {
      setScope(JSON.parse(t.scope || '{}'));
    } catch {
      // keep existing scope
    }
    const latest = t.runs?.[0] || null;
    setLastRun(latest);
    setRunLogs(latest?.logs || '');
    setErrorMsg('');
    setStatusMsg(`Loaded "${t.name}".`);
  };

  const handleDelete = async (id) => {
    try {
      await axios.delete(`${apiBase}/automation/${id}`);
      if (activeTestId === id) {
        setActiveTestId(null);
        setCode('');
        setRunLogs('');
        setLastRun(null);
      }
      await fetchSavedTests();
    } catch (err) {
      setErrorMsg(err.response?.data?.error || 'Failed to delete test.');
    }
  };

  const cardClass = isDark
    ? 'bg-white/5 border-white/10 text-white'
    : 'bg-white border-slate-300 text-slate-900 shadow-lg';

  const inputClass = isDark
    ? 'bg-slate-900/60 border-white/10 text-white placeholder-slate-500 focus:border-primary'
    : 'bg-slate-50 border-slate-300 text-slate-900 placeholder-slate-400 focus:border-primary';

  const mutedText = isDark ? 'text-slate-400' : 'text-slate-500';

  return (
    <div className="space-y-6">
      {/* Header & Mode Switcher */}
      <div className={`p-6 rounded-3xl border-2 flex flex-col md:flex-row md:items-center md:justify-between gap-4 ${cardClass}`}>
        <div>
          <div className="flex items-center gap-2 mb-1">
            <FileCode2 className="text-primary" size={22} />
            <h2 className="text-2xl font-black tracking-tight">AI Playwright Automation Studio</h2>
          </div>
          <p className={`text-sm ${mutedText}`}>
            Generate, refine, save, export, and optionally run Playwright automation tests with AI.
          </p>
        </div>

        {/* User-selectable mode */}
        <div className={`inline-flex p-1 rounded-2xl border ${isDark ? 'bg-slate-900/60 border-white/10' : 'bg-slate-100 border-slate-300'}`}>
          <button
            onClick={() => setMode('export')}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all ${
              mode === 'export'
                ? 'bg-primary text-white shadow'
                : mutedText
            }`}
          >
            <Cloud size={14} />
            Generate / Save / Export
          </button>
          <button
            onClick={() => setMode('local')}
            className={`px-4 py-2 rounded-xl text-xs font-bold flex items-center gap-2 transition-all ${
              mode === 'local'
                ? 'bg-primary text-white shadow'
                : mutedText
            }`}
          >
            <Laptop size={14} />
            Local Playwright Runner
          </button>
        </div>
      </div>

      {/* Status / Error Alerts */}
      {errorMsg && (
        <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-500 text-sm font-semibold flex items-center gap-2">
          <AlertCircle size={16} />
          {errorMsg}
        </div>
      )}
      {statusMsg && !errorMsg && (
        <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-500 text-sm font-semibold flex items-center gap-2">
          <CheckCircle2 size={16} />
          {statusMsg}
        </div>
      )}

      {/* Main Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Config & Scope */}
        <div className={`lg:col-span-5 p-6 rounded-3xl border-2 space-y-5 ${cardClass}`}>
          <h3 className="text-sm font-black uppercase tracking-wider flex items-center gap-2">
            <Layers size={16} className="text-primary" />
            Test Configuration & Scope
          </h3>

          <div className="space-y-3">
            <div>
              <label className={`text-xs font-bold uppercase tracking-wider block mb-1 ${mutedText}`}>
                Test Name
              </label>
              <input
                value={testName}
                onChange={(e) => setTestName(e.target.value)}
                placeholder="e.g., Login Flow Validation"
                className={`w-full px-3.5 py-2.5 rounded-xl border text-sm outline-none ${inputClass}`}
              />
            </div>

            <div>
              <label className={`text-xs font-bold uppercase tracking-wider block mb-1 ${mutedText}`}>
                URL to be Tested *
              </label>
              <div className="relative">
                <Globe size={15} className={`absolute left-3 top-3 ${mutedText}`} />
                <input
                  value={targetUrl}
                  onChange={(e) => setTargetUrl(e.target.value)}
                  placeholder="https://staging.example.com/login"
                  className={`w-full pl-9 pr-3.5 py-2.5 rounded-xl border text-sm outline-none ${inputClass}`}
                />
              </div>
            </div>

            <div>
              <label className={`text-xs font-bold uppercase tracking-wider block mb-1 ${mutedText}`}>
                Feature to be Tested *
              </label>
              <input
                value={feature}
                onChange={(e) => setFeature(e.target.value)}
                placeholder="e.g., User Authentication & Password Reset"
                className={`w-full px-3.5 py-2.5 rounded-xl border text-sm outline-none ${inputClass}`}
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={`text-xs font-bold uppercase tracking-wider block mb-1 ${mutedText}`}>
                  Browser
                </label>
                <select
                  value={browser}
                  onChange={(e) => setBrowser(e.target.value)}
                  className={`w-full px-3 py-2.5 rounded-xl border text-sm outline-none ${inputClass}`}
                >
                  {BROWSER_OPTIONS.map((b) => (
                    <option key={b.id} value={b.id}>{b.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={`text-xs font-bold uppercase tracking-wider block mb-1 ${mutedText}`}>
                  Language
                </label>
                <select
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  className={`w-full px-3 py-2.5 rounded-xl border text-sm outline-none ${inputClass}`}
                >
                  <option value="ts">TypeScript (.spec.ts)</option>
                  <option value="js">JavaScript (.spec.js)</option>
                </select>
              </div>
            </div>

            <div>
              <label className={`text-xs font-bold uppercase tracking-wider block mb-1 ${mutedText}`}>
                AI Prompt / Instructions
              </label>
              <textarea
                rows={4}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Describe the user flow, test data, assertions, and edge cases..."
                className={`w-full px-3.5 py-2.5 rounded-xl border text-sm outline-none resize-none ${inputClass}`}
              />
            </div>
          </div>

          {/* Scope Checkboxes */}
          <div>
            <label className={`text-xs font-bold uppercase tracking-wider block mb-2 ${mutedText}`}>
              Automation Scope
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {SCOPE_OPTIONS.map((item) => (
                <label
                  key={item.id}
                  className={`flex items-center gap-2.5 p-2.5 rounded-xl border cursor-pointer text-xs font-semibold transition-all ${
                    scope[item.id]
                      ? 'border-primary bg-primary/10 text-primary'
                      : isDark
                      ? 'border-white/10 bg-white/5 text-slate-300'
                      : 'border-slate-200 bg-slate-50 text-slate-700'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={Boolean(scope[item.id])}
                    onChange={() => toggleScope(item.id)}
                    className="accent-primary w-3.5 h-3.5"
                  />
                  <span>{item.label}</span>
                </label>
              ))}
            </div>
          </div>

          <button
            onClick={handleGenerate}
            disabled={isGenerating}
            className="w-full py-3 rounded-2xl bg-primary text-white font-bold text-sm flex items-center justify-center gap-2 hover:opacity-90 disabled:opacity-50 transition-all shadow-lg"
          >
            {isGenerating ? <RefreshCw size={16} className="animate-spin" /> : <Sparkles size={16} />}
            {isGenerating ? 'Generating Playwright Test...' : 'Generate Playwright Test with AI'}
          </button>
        </div>

        {/* Right: Code Editor, Actions, & Optional Local Runner */}
        <div className="lg:col-span-7 space-y-6">
          <div className={`p-6 rounded-3xl border-2 space-y-4 ${cardClass}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-black uppercase tracking-wider flex items-center gap-2">
                <FileCode2 size={16} className="text-primary" />
                Generated Script ({testName || 'untitled'}.spec.{language})
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={handleCopy}
                  disabled={!code}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 disabled:opacity-40 ${
                    isDark ? 'border-white/15 hover:bg-white/10' : 'border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
                <button
                  onClick={handleDownload}
                  disabled={!code}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 disabled:opacity-40 ${
                    isDark ? 'border-white/15 hover:bg-white/10' : 'border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  <Download size={13} />
                  Download .spec.{language}
                </button>
                <button
                  onClick={handleSave}
                  disabled={!code || isSaving}
                  className="px-3.5 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 text-white flex items-center gap-1.5 disabled:opacity-40 hover:bg-emerald-500"
                >
                  <Save size={13} />
                  {isSaving ? 'Saving...' : activeTestId ? 'Update' : 'Save'}
                </button>
              </div>
            </div>

            <textarea
              rows={16}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="// Your generated Playwright test will appear here..."
              spellCheck={false}
              className={`w-full p-4 rounded-2xl border font-mono text-xs leading-relaxed outline-none ${
                isDark
                  ? 'bg-slate-950 border-white/10 text-emerald-300 placeholder-slate-600'
                  : 'bg-slate-900 border-slate-700 text-emerald-300 placeholder-slate-500'
              }`}
            />

            {/* AI Refine Bar */}
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                value={refineInstruction}
                onChange={(e) => setRefineInstruction(e.target.value)}
                placeholder="Ask AI to refine this test (e.g., add retry logic, assert toast message)..."
                className={`flex-1 px-3.5 py-2 rounded-xl border text-xs outline-none ${inputClass}`}
              />
              <button
                onClick={() => handleRefine()}
                disabled={isRefining || !code}
                className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-40 hover:bg-indigo-500 shrink-0"
              >
                {isRefining ? <RefreshCw size={13} className="animate-spin" /> : <Wand2 size={13} />}
                {isRefining ? 'Refining...' : 'Refine with AI'}
              </button>
            </div>
            {refineFeedback && (
              <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-500 text-xs font-bold flex items-center gap-2">
                <CheckCircle2 size={14} />
                {refineFeedback}
              </div>
            )}
          </div>

          {/* Playwright Runner Panel (Local or GitHub Actions Cloud) */}
          {mode === 'local' && (
            <div className={`p-6 rounded-3xl border-2 space-y-4 ${cardClass}`}>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-sm font-black uppercase tracking-wider flex items-center gap-2">
                  <Terminal size={16} className="text-primary" />
                  {runnerMode === 'github-actions' ? 'Cloud Playwright Runner · GitHub Actions' : 'Local Playwright Runner'}
                </h3>
                <div className="flex items-center gap-3">
                  {runnerMode === 'local' && (
                    <label className={`flex items-center gap-1.5 text-xs font-semibold cursor-pointer ${mutedText}`}>
                      <input
                        type="checkbox"
                        checked={headed}
                        onChange={(e) => setHeaded(e.target.checked)}
                        className="accent-primary"
                      />
                      Headed Mode
                    </label>
                  )}
                  <button
                    onClick={handleRun}
                    disabled={isRunning || !code || (!canRunLocally && !canRunInCloud)}
                    className="px-4 py-2 rounded-xl bg-primary text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-40 hover:opacity-90"
                  >
                    {isRunning ? <RefreshCw size={13} className="animate-spin" /> : <Play size={13} />}
                    {isRunning ? 'Running...' : `Run on ${BROWSER_OPTIONS.find((b) => b.id === browser)?.label || browser}`}
                  </button>
                </div>
              </div>

              {!canRunLocally && !canRunInCloud && (
                <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-500 text-xs font-semibold">
                  Cloud Playwright runner is not configured yet. Add <code>GITHUB_TOKEN</code> in Vercel Environment Variables to run via GitHub Actions, or download the <code>.spec.{language}</code> file.
                </div>
              )}

              {/* Local Runner Connection Status & Quick Start */}
              <div className={`p-3 rounded-2xl border flex flex-wrap items-center justify-between gap-2 text-xs ${
                localRunnerOnline
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-500'
                  : isDark
                  ? 'border-white/10 bg-slate-900/50 text-slate-300'
                  : 'border-slate-200 bg-slate-50 text-slate-700'
              }`}>
                <div className="flex items-center gap-2 font-bold">
                  <span className={`w-2 h-2 rounded-full ${localRunnerOnline ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                  {localRunnerOnline
                    ? 'Local Runner Connected (http://localhost:5000)'
                    : 'Local Runner Offline — double-click start-local-runner.bat'}
                </div>
                <div className="flex items-center gap-2">
                  {!localRunnerOnline && (
                    <button
                      onClick={handleCopyStartCommand}
                      className={`px-2.5 py-1 rounded-lg border font-bold flex items-center gap-1 ${
                        isDark ? 'border-white/15 hover:bg-white/10' : 'border-slate-300 hover:bg-slate-200'
                      }`}
                    >
                      {copiedStartCmd ? <Check size={12} /> : <Copy size={12} />}
                      {copiedStartCmd ? 'Copied!' : 'Copy Start Command'}
                    </button>
                  )}
                  <button
                    onClick={checkLocalRunner}
                    disabled={checkingLocalRunner}
                    className={`px-2.5 py-1 rounded-lg border font-bold flex items-center gap-1 ${
                      isDark ? 'border-white/15 hover:bg-white/10' : 'border-slate-300 hover:bg-slate-200'
                    }`}
                  >
                    <RefreshCw size={12} className={checkingLocalRunner ? 'animate-spin' : ''} />
                    {checkingLocalRunner ? 'Checking...' : 'Check Status'}
                  </button>
                </div>
              </div>

              {lastRun && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`px-2.5 py-1 rounded-full flex items-center gap-1.5 ${
                        lastRun.status === 'PASS'
                          ? 'bg-emerald-500/15 text-emerald-500'
                          : lastRun.status === 'RUNNING'
                          ? 'bg-blue-500/15 text-blue-500'
                          : 'bg-rose-500/15 text-rose-500'
                      }`}>
                        {lastRun.status === 'PASS' ? <CheckCircle2 size={13} /> : lastRun.status === 'RUNNING' ? <Clock size={13} className="animate-pulse" /> : <AlertCircle size={13} />}
                        {lastRun.status}
                        {lastRun.status === 'RUNNING' && ` · ${Math.floor(elapsedSec / 60)}:${String(elapsedSec % 60).padStart(2, '0')}`}
                        {lastRun.durationMs ? ` (${(lastRun.durationMs / 1000).toFixed(1)}s)` : ''}
                      </span>
                      {githubMeta?.htmlUrl && (
                        <a
                          href={githubMeta.htmlUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-primary underline hover:opacity-80"
                        >
                          View on GitHub Actions ↗
                        </a>
                      )}
                    </div>
                    {(lastRun.status === 'FAIL' || lastRun.status === 'ERROR') && (
                      <button
                        onClick={() => handleRefine('Fix the failing selector or assertion based on the last run error log.', true)}
                        disabled={isRefining}
                        className="px-3 py-1 rounded-xl bg-rose-600 text-white text-xs font-bold flex items-center gap-1 hover:bg-rose-500 disabled:opacity-50"
                      >
                        {isRefining ? <RefreshCw size={12} className="animate-spin" /> : <Wand2 size={12} />}
                        {isRefining ? 'Fixing...' : 'Fix with AI'}
                      </button>
                    )}
                  </div>
                  {refineFeedback && (
                    <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-500 text-xs font-bold flex items-center gap-2">
                      <CheckCircle2 size={14} />
                      {refineFeedback}
                    </div>
                  )}

                  {/* Screenshots & Video Recordings (PASS and FAIL) */}
                  {localArtifacts.length > 0 && (
                    <div className={`p-3 rounded-2xl border space-y-3 text-xs ${
                      lastRun?.status === 'PASS'
                        ? 'border-emerald-500/30 bg-emerald-500/5'
                        : 'border-rose-500/30 bg-rose-500/5'
                    }`}>
                      <div className={`font-bold ${lastRun?.status === 'PASS' ? 'text-emerald-500' : 'text-rose-500'}`}>
                        Screenshots & Video Recordings ({localArtifacts.length})
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {localArtifacts.map((art, idx) =>
                          art.type === 'video' ? (
                            <div key={idx} className="space-y-1">
                              <video
                                controls
                                src={`${apiBase}${art.url}`}
                                className="w-full rounded-xl border border-white/10 bg-black"
                              />
                              <div className={`text-[11px] truncate ${mutedText}`}>{art.name}</div>
                            </div>
                          ) : (
                            <a
                              key={idx}
                              href={`${apiBase}${art.url}`}
                              target="_blank"
                              rel="noreferrer"
                              className="block space-y-1 group"
                            >
                              <img
                                src={`${apiBase}${art.url}`}
                                alt={art.name}
                                className="w-full rounded-xl border border-white/10 object-cover max-h-48 group-hover:opacity-90"
                              />
                              <div className={`text-[11px] truncate underline ${mutedText}`}>{art.name} ↗</div>
                            </a>
                          )
                        )}
                      </div>
                    </div>
                  )}

                  {/* Failure Recording, Screenshots & Trace Artifacts */}
                  {githubMeta?.artifacts?.length > 0 && (
                    <div className="p-3 rounded-2xl border border-rose-500/30 bg-rose-500/5 space-y-2 text-xs">
                      <div className="font-bold text-rose-500">
                        Failure Recording, Screenshots & Trace Available
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {githubMeta.artifacts.map((art) => (
                          <a
                            key={art.id}
                            href={art.url}
                            target="_blank"
                            rel="noreferrer"
                            className="px-3 py-1.5 rounded-xl bg-rose-600 text-white font-bold hover:bg-rose-500 inline-flex items-center gap-1.5"
                          >
                            Download {art.name} ({Math.max(1, Math.round((art.sizeBytes || 0) / 1024))} KB) ↗
                          </a>
                        ))}
                      </div>
                      <p className={`text-[11px] ${mutedText}`}>
                        The ZIP includes the <code>.webm</code> failure video, <code>.png</code> screenshot, <code>run.log</code>, and <code>trace.zip</code> (open at <code>trace.playwright.dev</code>).
                      </p>
                    </div>
                  )}

                  {/* Live GitHub Actions step-by-step progress */}
                  {githubMeta?.steps?.length > 0 && (
                    <div className={`p-3 rounded-2xl border grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs ${
                      isDark ? 'bg-slate-900/50 border-white/10' : 'bg-slate-50 border-slate-200'
                    }`}>
                      {githubMeta.steps.map((step, idx) => (
                        <div key={idx} className="flex items-center gap-2 font-medium truncate">
                          {step.status === 'completed' && step.conclusion === 'success' ? (
                            <CheckCircle2 size={13} className="text-emerald-500 shrink-0" />
                          ) : step.status === 'completed' && step.conclusion === 'failure' ? (
                            <AlertCircle size={13} className="text-rose-500 shrink-0" />
                          ) : step.status === 'in_progress' ? (
                            <RefreshCw size={13} className="text-blue-500 animate-spin shrink-0" />
                          ) : (
                            <Clock size={13} className="text-slate-400 shrink-0" />
                          )}
                          <span className="truncate">{step.name}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <div className="bg-slate-950 text-slate-200 rounded-2xl p-4 font-mono text-xs h-48 overflow-y-auto whitespace-pre-wrap border border-white/10">
                {runLogs || 'Live Playwright execution logs will stream here...'}
                <div ref={logEndRef} />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Saved Tests Library */}
      <div className={`p-6 rounded-3xl border-2 space-y-4 ${cardClass}`}>
        <h3 className="text-sm font-black uppercase tracking-wider">
          Saved Automation Tests ({savedTests.length})
        </h3>
        {savedTests.length === 0 ? (
          <p className={`text-sm ${mutedText}`}>No saved automation tests for this project yet.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {savedTests.map((t) => {
              const latest = t.runs?.[0];
              return (
                <div
                  key={t.id}
                  className={`p-4 rounded-2xl border flex flex-col justify-between gap-3 ${
                    activeTestId === t.id
                      ? 'border-primary bg-primary/5'
                      : isDark
                      ? 'border-white/10 bg-white/5'
                      : 'border-slate-200 bg-slate-50'
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h4 className="font-bold text-sm truncate">{t.name}</h4>
                      {latest && (
                        <span className={`text-[10px] font-black px-2 py-0.5 rounded-full shrink-0 ${
                          latest.status === 'PASS'
                            ? 'bg-emerald-500/15 text-emerald-500'
                            : latest.status === 'RUNNING'
                            ? 'bg-blue-500/15 text-blue-500'
                            : 'bg-rose-500/15 text-rose-500'
                        }`}>
                          {latest.status}
                        </span>
                      )}
                    </div>
                    <p className={`text-xs truncate mt-1 ${mutedText}`}>{t.targetUrl}</p>
                    <p className={`text-[11px] mt-1 ${mutedText}`}>
                      {BROWSER_OPTIONS.find((b) => b.id === t.browser)?.label || t.browser} · .{t.language}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => loadSavedTest(t)}
                      className="flex-1 py-1.5 rounded-xl bg-primary/10 text-primary text-xs font-bold hover:bg-primary/20"
                    >
                      Load
                    </button>
                    <button
                      onClick={() => handleDelete(t.id)}
                      className="p-1.5 rounded-xl text-rose-500 hover:bg-rose-500/10"
                      title="Delete"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default AutomationStudio;
