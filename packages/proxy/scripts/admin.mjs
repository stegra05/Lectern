#!/usr/bin/env node
/** Operator CLI for managing Lectern proxy pilot invites and accounts. */

import { execFileSync } from 'node:child_process'
import { parseArgs } from 'node:util'

const baseUrl = (process.env.LECTERN_PROXY_URL ?? 'https://api.lectern.stegra05.com').replace(
  /\/$/,
  '',
)

function readToken() {
  if (process.env.LECTERN_ADMIN_TOKEN) return process.env.LECTERN_ADMIN_TOKEN.trim()
  try {
    return execFileSync(
      'security',
      ['find-generic-password', '-s', 'Lectern', '-a', 'proxy_admin_token', '-w'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim()
  } catch {
    console.error(
      'Missing admin token. Set LECTERN_ADMIN_TOKEN or store it in macOS Keychain (service: Lectern, account: proxy_admin_token).',
    )
    process.exit(1)
  }
}

async function api(method, path, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${readToken()}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    console.error(`HTTP ${res.status}:`, JSON.stringify(data, null, 2))
    process.exit(1)
  }
  return data
}

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    credits: { type: 'string' },
    uses: { type: 'string' },
    days: { type: 'string' },
  },
})

const [cmd, arg1, arg2] = positionals

switch (cmd) {
  case 'invite': {
    if (!arg1) {
      console.error('Usage: admin invite <label> [--credits 500] [--uses 1] [--days 30]')
      process.exit(2)
    }
    const payload = {
      label: arg1,
      ...(values.credits ? { credits: Number(values.credits) } : {}),
      ...(values.uses ? { maxUses: Number(values.uses) } : {}),
      ...(values.days ? { expiresDays: Number(values.days) } : {}),
    }
    console.log(JSON.stringify(await api('POST', '/admin/invites', payload), null, 2))
    break
  }
  case 'invites': {
    console.log(JSON.stringify(await api('GET', '/admin/invites'), null, 2))
    break
  }
  case 'revoke': {
    if (!arg1) {
      console.error('Usage: admin revoke <prefix>')
      process.exit(2)
    }
    console.log(
      JSON.stringify(await api('DELETE', `/admin/invites/${encodeURIComponent(arg1)}`), null, 2),
    )
    break
  }
  case 'accounts': {
    console.log(JSON.stringify(await api('GET', '/admin/accounts'), null, 2))
    break
  }
  case 'topup': {
    if (!arg1 || !arg2) {
      console.error('Usage: admin topup <userIdOrEmail> <deltaCredits>')
      process.exit(2)
    }
    console.log(
      JSON.stringify(
        await api('POST', `/admin/accounts/${encodeURIComponent(arg1)}/credits`, {
          deltaCredits: Number(arg2),
        }),
        null,
        2,
      ),
    )
    break
  }
  case 'suspend': {
    if (!arg1 || (arg2 !== 'on' && arg2 !== 'off')) {
      console.error('Usage: admin suspend <userIdOrEmail> on|off')
      process.exit(2)
    }
    console.log(
      JSON.stringify(
        await api('POST', `/admin/accounts/${encodeURIComponent(arg1)}/suspend`, {
          suspended: arg2 === 'on',
        }),
        null,
        2,
      ),
    )
    break
  }
  default:
    console.error(
      'Commands: invite <label> | invites | revoke <prefix> | accounts | topup <id|email> <delta> | suspend <id|email> on|off',
    )
    process.exit(2)
}
