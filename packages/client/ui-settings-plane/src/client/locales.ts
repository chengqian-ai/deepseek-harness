/** Localized copy for the Plane Personal Access Token settings section. */

export const en = {
  nav: 'Plane',
  title: 'Plane connection',
  description: 'Connect a Plane Personal Access Token to sign in with Plane and link your identity for future automated sessions.',
  statusConnected: 'Connected',
  statusDisconnected: 'Not connected',
  statusLoading: 'Loading…',
  originLabel: 'Plane server URL',
  originPlaceholder: 'https://plane.example.com',
  originLockedHint: 'Locked by Host configuration.',
  workspaceLabel: 'Workspace',
  tokenLabel: 'Personal access token (PAT)',
  tokenPlaceholder: 'plane_api_...',
  tokenStoredLabel: 'Saved token',
  saveButton: 'Verify and save',
  savingButton: 'Verifying…',
  testButton: 'Test connection',
  testingButton: 'Testing…',
  disconnectButton: 'Disconnect',
  disconnectingButton: 'Disconnecting…',
  signOutButton: 'Sign out',
  signingOutButton: 'Signing out…',
  savedSuccess: 'Plane token verified and saved.',
  testSuccess: 'Plane connection is healthy.',
  disconnectedSuccess: 'Plane token removed.',
  loadFailed: 'Could not load Plane connection status.',
  originRequired: 'Enter a valid Plane server URL.',
  tokenRequired: 'Enter your Plane personal access token.',
  requestFailed: 'Request failed. Please try again.',
} as const

export type PlaneSettingsKey = keyof typeof en

export const zh: Record<PlaneSettingsKey, string> = {
  nav: 'Plane',
  title: 'Plane 连接',
  description: '配置 Plane 个人访问令牌（PAT），用于 Plane 联合登录以及后续自动触发创建 Session 的身份关联。',
  statusConnected: '已连接',
  statusDisconnected: '未连接',
  statusLoading: '正在加载…',
  originLabel: 'Plane 服务地址',
  originPlaceholder: 'https://plane.example.com',
  originLockedHint: '已由服务端配置锁定。',
  workspaceLabel: '工作空间',
  tokenLabel: '个人访问令牌（PAT）',
  tokenPlaceholder: 'plane_api_...',
  tokenStoredLabel: '已保存令牌',
  saveButton: '验证并保存',
  savingButton: '正在验证…',
  testButton: '测试连接',
  testingButton: '测试中…',
  disconnectButton: '解除绑定',
  disconnectingButton: '正在解绑…',
  signOutButton: '退出登录',
  signingOutButton: '正在退出…',
  savedSuccess: 'Plane 令牌已验证并保存。',
  testSuccess: 'Plane 连接正常。',
  disconnectedSuccess: '已解除 Plane 令牌绑定。',
  loadFailed: '无法读取 Plane 连接状态。',
  originRequired: '请输入有效的 Plane 服务地址。',
  tokenRequired: '请输入 Plane 个人访问令牌。',
  requestFailed: '请求失败，请稍后重试。',
}

export const ja: Record<PlaneSettingsKey, string> = { ...en }
export const es: Record<PlaneSettingsKey, string> = { ...en }
export const fr: Record<PlaneSettingsKey, string> = { ...en }
export const de: Record<PlaneSettingsKey, string> = { ...en }
export const ru: Record<PlaneSettingsKey, string> = { ...en }
export const pt: Record<PlaneSettingsKey, string> = { ...en }
