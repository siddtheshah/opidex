import { createServer, type IncomingMessage, type Server } from 'node:http'
import { AttestorError, type AttestorErrorCode, type Deployment } from '@opidex/protocol'
import type { EmailProfileService } from './email-service.ts'
import type { ReportService } from './report-service.ts'
import type { AttestorService } from './service.ts'
import type { VolumeService } from './volume-service.ts'

const MAX_BODY_BYTES = 64 * 1024

export function createAttestorServer(
  service: AttestorService,
  emails: EmailProfileService,
  reports: ReportService,
  volume: VolumeService,
  deployment: Deployment,
): Server {
  const routes: Record<string, (body: unknown) => Promise<unknown>> = {
    '/v1/reviews/ticket': (body) => service.signTicket(body),
    '/v1/entities/attest': (body) => service.attestEntity(body),
    '/v1/reviews': (body) => service.storeReview(body),
    '/v1/reports': (body) => reports.report(body),
    '/v1/reports/current': (body) => reports.currentReport(body),
    '/v1/volume': (body) => volume.attest(body),
    '/v1/emails/lookup': (body) => emails.lookUp(body),
    '/v1/emails/open': (body) => emails.open(body),
    '/v1/emails/bind': (body) => emails.bind(body),
  }

  const handle = async (request: IncomingMessage): Promise<{ status: number; body: unknown }> => {
    if (request.method === 'GET' && request.url === '/v1/config') return { status: 200, body: deployment }
    const route = Object.hasOwn(routes, request.url ?? '') ? routes[request.url ?? ''] : undefined
    if (!route) return failure(404, 'NOT_FOUND', 'Unknown route')
    if (request.method !== 'POST') return failure(405, 'METHOD_NOT_ALLOWED', 'Use POST')
    // Requiring JSON makes browsers preflight cross-origin calls, which this server never approves.
    if (!request.headers['content-type']?.startsWith('application/json')) {
      return failure(415, 'INVALID_REQUEST', 'Send application/json')
    }
    try {
      return { status: 200, body: await route(await readJson(request)) }
    } catch (error) {
      if (error instanceof AttestorError) {
        return failure(error.code.endsWith('_NOT_FOUND') ? 404 : 422, error.code, error.message)
      }
      console.error(error)
      return failure(500, 'INTERNAL_ERROR', 'The attestor failed to process this request')
    }
  }

  return createServer(async (request, response) => {
    const { status, body } = await handle(request)
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })
}

function failure(status: number, code: AttestorErrorCode, message: string) {
  return { status, body: { error: { code, message } } }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new AttestorError('INVALID_REQUEST', 'Request body is too large')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new AttestorError('INVALID_REQUEST', 'Request body is not valid JSON')
  }
}
