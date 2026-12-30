import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import {
  arweaveIdFromHex,
  arweaveIdToHex,
  decodeCurrency,
  encodeCurrency,
  encodeReviewDocument,
  entityIdFor,
  hashContent,
  OpidexClient,
  parseReviewDocument,
  paymentKeyFor,
  REVIEW_LIMITS,
  type ReviewDocument,
} from '../src/index.ts'

const document: ReviewDocument = {
  schema: 'opidex-review/1',
  entityId: entityIdFor('mock', 'acct_1'),
  paymentKey: paymentKeyFor('mock', 'pi_1'),
  title: 'Never arrived',
  body: 'The movers did not show up.',
}

test('keys are separated by kind and source, with no ambiguity between fields', () => {
  assert.notEqual(entityIdFor('mock', 'x'), paymentKeyFor('mock', 'x'))
  assert.notEqual(paymentKeyFor('mock', 'x'), paymentKeyFor('stripe', 'x'))
  assert.notEqual(paymentKeyFor('ab', 'c'), paymentKeyFor('a', 'bc'))
  assert.throws(() => paymentKeyFor('mock', ''), { message: /needs a source and an ID/ })
})

test('a review encodes to the same bytes regardless of key order', () => {
  const reordered = Object.fromEntries(Object.entries(document).reverse()) as unknown as ReviewDocument
  assert.equal(hashContent(encodeReviewDocument(reordered)), hashContent(encodeReviewDocument(document)))
})

test('encoding drops fields outside the public schema', () => {
  const withExtra = { ...document, transactionId: 'pi_1' }
  assert.ok(!new TextDecoder().decode(encodeReviewDocument(withExtra)).includes('transactionId'))
})

test('review documents reject missing, blank and oversized text', () => {
  assert.throws(() => parseReviewDocument({ ...document, title: ' ' }), { message: 'Review title is required' })
  assert.throws(() => parseReviewDocument({ ...document, body: undefined }), { message: 'Review body is required' })
  assert.throws(() => parseReviewDocument({ ...document, body: 'x'.repeat(REVIEW_LIMITS.body + 1) }), {
    message: /longer than 5000/,
  })
  assert.throws(() => parseReviewDocument({ ...document, schema: 'opidex-review/2' }), { message: /Unsupported/ })
})

test('Arweave IDs survive the trip through bytes32', () => {
  for (const byte of ['00', 'fb', 'ff', '3e']) {
    const hex = `0x${byte.repeat(32)}` as const
    assert.equal(arweaveIdToHex(arweaveIdFromHex(hex)), hex)
  }
  assert.throws(() => arweaveIdToHex('too-short'), { message: /Invalid Arweave transaction ID/ })
})

test('currency codes are three uppercase letters', () => {
  assert.equal(decodeCurrency(encodeCurrency('USD')), 'USD')
  assert.throws(() => encodeCurrency('usd'), { message: /Invalid currency code/ })
})

test('a stopped attestor behind a proxy gives a clear error', async (t) => {
  const proxy = createServer((_request, response) => response.writeHead(502).end()).listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  t.after(() => { proxy.closeAllConnections(); proxy.close() })
  await assert.rejects(OpidexClient.connect(`http://127.0.0.1:${(proxy.address() as AddressInfo).port}`), {
    code: 'UNAVAILABLE',
    message: 'The attestor is not available (HTTP 502)',
  })
})
