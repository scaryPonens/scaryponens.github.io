import { pathToFileURL } from 'node:url'
import { serve } from '@hono/node-server'
import { getConnInfo } from '@hono/node-server/conninfo'
import { createCommentsApp } from './app.js'
import {
  ensureStorageReady,
  extractTrustedClientIp,
  resolveConfig,
  type ServiceConfig
} from './config.js'
import { CommentsStore } from './db.js'

export { createCommentsApp } from './app.js'
export {
  ensureStorageReady,
  extractTrustedClientIp,
  resolveConfig,
  isValidSlug,
  isOriginAllowed
} from './config.js'
export { CommentsStore } from './db.js'
export {
  buildCommentModerationLinks,
  buildSignedModUrl,
  countLeadingZeroBits,
  hashClientIp,
  issueFormToken,
  signModParams,
  verifyFormToken,
  verifyModParams,
  verifyPowSolution
} from './hmac.js'

export function startCommentsServer(
  env: NodeJS.ProcessEnv = process.env,
  onListen?: (info: { port: number; address: string }) => void
): {
  config: ServiceConfig
  store: CommentsStore
  close: () => Promise<void>
} {
  const config = resolveConfig(env)
  ensureStorageReady(config)
  const store = new CommentsStore(config.dbPath)

  const app = createCommentsApp({
    config,
    store,
    resolveClientIp: c => {
      let remoteAddress: string | null = null
      try {
        const info = getConnInfo(c)
        remoteAddress = info?.remote?.address || null
      } catch {
        // Fallback when called via app.request() in memory
      }
      return extractTrustedClientIp({
        xRealIp: c.req.header('x-real-ip'),
        xForwardedFor: c.req.header('x-forwarded-for'),
        remoteAddress
      })
    }
  })

  const hostname = (env.HOST || '0.0.0.0').trim()
  const server = serve(
    {
      fetch: app.fetch,
      port: config.port,
      hostname
    },
    info => {
      console.log(
        `[comments] listening on http://${hostname}:${info.port} (env=${config.nodeEnv}, db=${config.dbPath})`
      )
      if (onListen) {
        onListen({ port: info.port, address: info.address })
      }
    }
  )

  const shutdown = (): Promise<void> =>
    new Promise(resolve => {
      server.close(() => {
        try {
          store.close()
        } catch {
          // already closed
        }
        resolve()
      })
    })

  return { config, store, close: shutdown }
}

export function startCommentsServerAsync(env: NodeJS.ProcessEnv = process.env): Promise<{
  port: number
  apiUrl: string
  config: ServiceConfig
  store: CommentsStore
  close: () => Promise<void>
}> {
  return new Promise((resolve, reject) => {
    try {
      const handle = startCommentsServer(env, info => {
        const host =
          (env.HOST || '127.0.0.1').trim() === '0.0.0.0'
            ? '127.0.0.1'
            : (env.HOST || '127.0.0.1').trim()
        resolve({
          port: info.port,
          apiUrl: `http://${host}:${info.port}`,
          config: handle.config,
          store: handle.store,
          close: handle.close
        })
      })
    } catch (err) {
      reject(err)
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const running = startCommentsServer(process.env)
    const handleSignal = async () => {
      await running.close()
      process.exit(0)
    }
    process.once('SIGINT', handleSignal)
    process.once('SIGTERM', handleSignal)
  } catch (err) {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  }
}
