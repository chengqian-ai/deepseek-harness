/** Standalone HTML login page rendered at `/auth/plane/login` for Plane PAT sign-in. */

/** Rendering inputs for the Plane PAT login page. */
export interface PlaneLoginPageOptions {
  /** Pre-configured Plane origin URL, or null when the user may enter one. */
  readonly origin: string | null
  /** Whether the origin is locked by Host configuration. */
  readonly originLocked: boolean
  /** Optional safe relative path to redirect to after login. */
  readonly returnTo: string
  /** Whether to prefer Chinese copy based on the request's `Accept-Language` header. */
  readonly zh: boolean
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Sanitize a `returnTo` query parameter so post-login redirection can never leave the current origin.
 * @param raw - raw query parameter value.
 * @returns safe relative path starting with `/`, defaulting to `/`.
 */
export function sanitizeReturnTo(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return '/'
  const trimmed = raw.trim()
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) return '/'
  if (/[\r\n\0]/.test(trimmed)) return '/'
  return trimmed
}

/**
 * Render the standalone Plane Personal Access Token login page.
 * @param options - origin configuration, safe redirect target, and language preference.
 * @returns complete HTML5 document string.
 */
export function renderPlaneLoginPage(options: PlaneLoginPageOptions): string {
  const { origin, originLocked, returnTo, zh } = options
  const copy = zh
    ? {
      title: '使用 Plane 登录 · DeepSeek Harness',
      heading: '连接 Plane 账号',
      subtitle: '输入 Plane 个人访问令牌（Personal Access Token）以验证身份并进入工作台。',
      originLabel: 'Plane 服务地址',
      originPlaceholder: 'https://plane.example.com',
      patLabel: '个人访问令牌（PAT）',
      patPlaceholder: 'plane_api_...',
      submit: '验证并登录',
      submitting: '正在验证令牌…',
      hint: '可在 Plane 个人设置 → Personal Access Tokens 中生成令牌；登录后也可在设置页更换。',
      emptyOrigin: '请填写有效的 Plane 服务地址（以 http:// 或 https:// 开头）。',
      emptyPat: '请输入 Plane 个人访问令牌。',
      networkError: '无法连接到服务端，请稍后重试。',
    }
    : {
      title: 'Sign in with Plane · DeepSeek Harness',
      heading: 'Sign in with Plane',
      subtitle: 'Enter your Plane Personal Access Token to verify your identity and open DeepSeek Harness.',
      originLabel: 'Plane server URL',
      originPlaceholder: 'https://plane.example.com',
      patLabel: 'Personal access token (PAT)',
      patPlaceholder: 'plane_api_...',
      submit: 'Verify and sign in',
      submitting: 'Verifying token…',
      hint: 'Generate a token in Plane Profile Settings → Personal Access Tokens. You can also update it later in Settings.',
      emptyOrigin: 'Enter a valid Plane server URL starting with http:// or https://.',
      emptyPat: 'Enter your Plane personal access token.',
      networkError: 'Could not reach the server. Please try again.',
    }

  const escapedOrigin = escapeHtml(origin ?? '')
  const escapedReturnTo = escapeHtml(returnTo)
  const originSection = originLocked && origin !== null
    ? `<input id="origin" name="origin" type="hidden" value="${escapedOrigin}" />`
    : `<div class="field">
        <label for="origin">${escapeHtml(copy.originLabel)}</label>
        <input
          id="origin"
          name="origin"
          type="url"
          value="${escapedOrigin}"
          placeholder="${escapeHtml(copy.originPlaceholder)}"
          autocomplete="url"
        />
      </div>`

  return `<!doctype html>
<html lang="${zh ? 'zh-CN' : 'en'}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(copy.title)}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f6f7f9;
      --card: #ffffff;
      --border: rgba(15, 23, 42, 0.12);
      --text: #0f172a;
      --muted: #64748b;
      --accent: #2563eb;
      --accent-hover: #1d4ed8;
      --input-bg: #ffffff;
      --error-bg: rgba(220, 38, 38, 0.08);
      --error-text: #b91c1c;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0f1117;
        --card: #171a23;
        --border: rgba(255, 255, 255, 0.12);
        --text: #f1f5f9;
        --muted: #94a3b8;
        --accent: #3b82f6;
        --accent-hover: #2563eb;
        --input-bg: #11131a;
        --error-bg: rgba(248, 113, 113, 0.12);
        --error-text: #fca5a5;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Hiragino Sans GB", sans-serif;
    }
    .card {
      width: 100%;
      max-width: 420px;
      padding: 28px;
      border-radius: 16px;
      background: var(--card);
      border: 1px solid var(--border);
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.08);
    }
    h1 { margin: 0 0 8px; font-size: 20px; font-weight: 600; }
    .subtitle { margin: 0 0 22px; font-size: 13px; line-height: 1.5; color: var(--muted); }
    .field { margin-bottom: 16px; }
    label { display: block; margin-bottom: 6px; font-size: 13px; font-weight: 500; }
    input {
      width: 100%;
      height: 40px;
      padding: 0 12px;
      border-radius: 10px;
      border: 1px solid var(--border);
      background: var(--input-bg);
      color: var(--text);
      font-size: 14px;
      outline: none;
    }
    input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.18); }
    input[readonly] { opacity: 0.72; cursor: not-allowed; }
    button {
      width: 100%;
      height: 40px;
      border: 0;
      border-radius: 10px;
      background: var(--accent);
      color: #ffffff;
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
    }
    button:hover:not(:disabled) { background: var(--accent-hover); }
    button:disabled { opacity: 0.6; cursor: wait; }
    .error {
      display: none;
      margin-bottom: 16px;
      padding: 10px 12px;
      border-radius: 10px;
      background: var(--error-bg);
      color: var(--error-text);
      font-size: 13px;
      line-height: 1.4;
    }
    .error.visible { display: block; }
    .hint { margin: 16px 0 0; font-size: 12px; line-height: 1.5; color: var(--muted); }
  </style>
</head>
<body>
  <main class="card">
    <h1>${escapeHtml(copy.heading)}</h1>
    <p class="subtitle">${escapeHtml(copy.subtitle)}</p>
    <div id="error" class="error" role="alert"></div>
    <form id="plane-login-form" novalidate>
      ${originSection}
      <div class="field">
        <label for="pat">${escapeHtml(copy.patLabel)}</label>
        <input
          id="pat"
          name="pat"
          type="password"
          placeholder="${escapeHtml(copy.patPlaceholder)}"
          autocomplete="current-password"
          autofocus
          required
        />
      </div>
      <input type="hidden" id="returnTo" value="${escapedReturnTo}" />
      <button id="submit" type="submit">${escapeHtml(copy.submit)}</button>
    </form>
    <p class="hint">${escapeHtml(copy.hint)}</p>
  </main>
  <script>
    const form = document.getElementById('plane-login-form');
    const originInput = document.getElementById('origin');
    const patInput = document.getElementById('pat');
    const returnToInput = document.getElementById('returnTo');
    const submitBtn = document.getElementById('submit');
    const errorBox = document.getElementById('error');
    const copy = ${JSON.stringify({
      submit: copy.submit,
      submitting: copy.submitting,
      emptyOrigin: copy.emptyOrigin,
      emptyPat: copy.emptyPat,
      networkError: copy.networkError,
    })};

    function showError(message) {
      errorBox.textContent = message;
      errorBox.classList.add('visible');
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      errorBox.classList.remove('visible');
      const origin = originInput.value.trim();
      const pat = patInput.value.trim();
      if (!origin) {
        showError(copy.emptyOrigin);
        originInput.focus();
        return;
      }
      if (!pat) {
        showError(copy.emptyPat);
        patInput.focus();
        return;
      }
      submitBtn.disabled = true;
      submitBtn.textContent = copy.submitting;
      try {
        const res = await fetch('/auth/plane/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ origin, pat, returnTo: returnToInput.value }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data || !data.ok) {
          showError((data && data.message) || copy.networkError);
          submitBtn.disabled = false;
          submitBtn.textContent = copy.submit;
          return;
        }
        window.location.assign(data.redirectTo || '/');
      } catch {
        showError(copy.networkError);
        submitBtn.disabled = false;
        submitBtn.textContent = copy.submit;
      }
    });
  </script>
</body>
</html>
`
}
