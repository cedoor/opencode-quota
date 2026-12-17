import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { Plugin } from '@opencode/plugin'
import { Rpc } from '@opencode/plugin/rpc'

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

async function claudeLogin() {
  const directory = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  if (process.platform === 'darwin' && directory === join(homedir(), '.claude')) {
    try {
      const { stdout } = await run('/usr/bin/security', ['find-generic-password', '-s', 'Claude Code-credentials', '-w'], { timeout: 3000 })
      const login = JSON.parse(stdout).claudeAiOauth
      if (login?.accessToken && !(login.expiresAt <= Date.now())) return login
    } catch {}
  }
  try {
    return JSON.parse(await readFile(join(directory, '.credentials.json'), 'utf8')).claudeAiOauth
  } catch {
    return undefined
  }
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

export default Plugin.define({
  id: 'quota',
  async setup(ctx) {
    await ctx.rpc.register(Quota, {
      async refresh(_input, { signal }) {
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
      },
    })
  },
})
