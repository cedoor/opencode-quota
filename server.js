import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Plugin } from '@opencode/plugin'
import { Rpc } from '@opencode/plugin/rpc'
import lockfile from 'proper-lockfile'

const Quota = Rpc.define({
  id: 'quota',
  methods: {
    refresh: {
      input: { type: 'object', additionalProperties: false },
      output: {
        type: 'object',
        properties: { providers: { type: 'array' }, generatedAtMs: { type: 'number' } },
        required: ['providers', 'generatedAtMs'],
      },
    },
  },
  events: {},
})
const PROVIDERS = { anthropic: 'Claude', openai: 'OpenAI' }
const resetTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
const run = promisify(execFile)

async function oauth(ctx, id) {
  const connection = await ctx.integration.connection.active(id)
  const credential = connection && await ctx.integration.connection.resolve(connection)
  if (credential?.type === 'oauth' && credential.access) return credential
}

async function usage(url, access, headers, signal) {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${access}`, ...headers },
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  })
  if (!response.ok) throw new Error(`Couldn't update (HTTP ${response.status}).`)
  return response.json()
}

function row(window, used, reset, account) {
  if (!Number.isFinite(used)) return []
  return [{ window, percentRemaining: 100 - used, resetsAt: new Date(reset).toJSON(), account }]
}

async function openai(ctx, signal) {
  const credential = await oauth(ctx, 'openai')
  if (!credential) return { error: 'Connect a ChatGPT subscription in OpenCode.' }
  const accountId = credential.metadata?.accountID ?? credential.metadata?.accountId
  const data = await usage('https://chatgpt.com/backend-api/wham/usage', credential.access,
    accountId ? { 'ChatGPT-Account-Id': accountId } : {}, signal)
  const windows = [data.rate_limit?.primary_window, data.rate_limit?.secondary_window]
  const account = typeof data.plan_type === 'string' ? data.plan_type.replace(/^./, c => c.toUpperCase()) : undefined
  const rows = [['five_hour', 18000], ['week', 604800]].flatMap(([window, seconds]) => {
    const quota = windows.find(value => value?.limit_window_seconds === seconds)
    const reset = quota?.reset_at ? quota.reset_at * 1000 : Date.now() + quota?.reset_after_seconds * 1000
    return row(window, quota?.used_percent, reset, account)
  })
  return { rows }
}

async function readClaudeCredentials(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return undefined
  }
}

function needsClaudeRefresh(login) {
  return login?.refreshToken
    && !(login.refreshTokenExpiresAt <= Date.now())
    && !(login.expiresAt > Date.now() + 60000)
}

async function claudeLogin() {
  const directory = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  if (process.platform === 'darwin' && directory === join(homedir(), '.claude')) {
    try {
      const { stdout } = await run('/usr/bin/security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], { timeout: 3000 })
      const login = JSON.parse(stdout).claudeAiOauth
      if (login?.accessToken && !(login.expiresAt <= Date.now())) return login
    } catch {}
  }
  const file = join(directory, '.credentials.json')
  const login = (await readClaudeCredentials(file))?.claudeAiOauth
  if (!needsClaudeRefresh(login)) return login

  // Claude Code also takes the legacy directory lock before refreshing.
  const controller = new AbortController()
  const release = await lockfile.lock(directory, {
    stale: 60000,
    update: 5000,
    retries: { retries: 4, minTimeout: 250, maxTimeout: 1000 },
    onCompromised: error => controller.abort(error),
  })
  try {
    const current = (await readClaudeCredentials(file))?.claudeAiOauth
    if (!needsClaudeRefresh(current)) return current
    return await refreshClaudeCredentials(file, directory, current, controller.signal)
  } finally {
    if (!controller.signal.aborted) await release()
  }
}

async function refreshClaudeCredentials(file, directory, login, signal) {
  const response = await fetch('https://platform.claude.com/v1/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'refresh_token',
      refresh_token: login.refreshToken,
      client_id: '9d1c250a-e61b-44d9-88ed-5944d1962f5e',
      scope: login.scopes?.join(' '),
    }),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  })
  if (!response.ok) return login
  const data = await response.json()
  if (typeof data.access_token !== 'string' || !data.access_token
    || !Number.isFinite(data.expires_in) || data.expires_in <= 0) return login

  // A new sign-in may replace the credentials while the request is in flight.
  const credentials = await readClaudeCredentials(file)
  const current = credentials?.claudeAiOauth
  if (current?.accessToken !== login.accessToken || current?.refreshToken !== login.refreshToken) return current
  signal.throwIfAborted()
  credentials.claudeAiOauth = {
    ...current,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || current.refreshToken,
    expiresAt: Date.now() + data.expires_in * 1000,
    ...data.refresh_token_expires_in && { refreshTokenExpiresAt: Date.now() + data.refresh_token_expires_in * 1000 },
  }
  const temporary = await mkdtemp(join(directory, '.quota-'))
  try {
    const updated = join(temporary, 'credentials.json')
    await writeFile(updated, JSON.stringify(credentials), { mode: 0o600 })
    await rename(updated, file)
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
  return credentials.claudeAiOauth
}

async function anthropic(ctx, signal) {
  const credential = await oauth(ctx, 'anthropic')
  const login = credential ? { accessToken: credential.access } : await claudeLogin()
  if (!login?.accessToken || login.expiresAt <= Date.now()) return { error: 'Sign in to Claude Code.' }
  const data = await usage('https://api.anthropic.com/api/oauth/usage', login.accessToken,
    { 'anthropic-beta': 'oauth-2025-04-20' }, signal)
  const plan = login.subscriptionType
  const account = typeof plan === 'string' ? plan.replace(/^./, c => c.toUpperCase()) : undefined
  const rows = [['five_hour', data.five_hour], ['week', data.seven_day]].flatMap(([window, quota]) =>
    row(window, quota?.utilization, Date.parse(quota?.resets_at), account))
  return { rows }
}

async function refresh(ctx, signal) {
  const providers = await Promise.all(Object.entries({ anthropic, openai }).map(async ([providerId, load]) => {
    try {
      return { providerId, rows: [], ...await load(ctx, signal) }
    } catch (error) {
      const message = error instanceof Error && /^Couldn't update \(HTTP \d+\)\.$/.test(error.message)
        ? error.message
        : "Couldn't update."
      return { providerId, rows: [], error: message }
    }
  }))
  return { providers, generatedAtMs: Date.now() }
}

function format({ providerId, rows, error }) {
  const lines = [PROVIDERS[providerId]]
  for (const { window, percentRemaining, resetsAt } of rows) {
    const remaining = Math.round(Math.max(0, Math.min(100, percentRemaining)))
    const reset = Date.parse(resetsAt)
    const suffix = Number.isFinite(reset) ? ` · Resets ${resetTime.format(reset)} UTC` : ''
    lines.push(`${window === 'week' ? 'Weekly' : '5-hour'}: ${remaining}% left${suffix}`)
  }
  if (error || !rows.length) lines.push(error || 'No data.')
  return lines.join('\n')
}

export default Plugin.define({
  id: 'quota',
  async setup(ctx) {
    await ctx.rpc.register(Quota, { refresh: (_input, { signal }) => refresh(ctx, signal) })
    await ctx.command.transform((editor) => {
      editor.add({
        name: 'quota',
        description: 'Show OpenAI and Claude quotas',
        async execute({ sessionID }) {
          const { providers } = await refresh(ctx, AbortSignal.timeout(15000))
          await ctx.session.form.create({
            sessionID,
            title: 'Quota',
            fields: [{
              key: 'done',
              type: 'string',
              title: providers.map(format).join('\n\n'),
              options: [{ value: 'ok', label: 'OK' }],
              custom: false,
            }],
          })
        },
      })
    })
  },
})
