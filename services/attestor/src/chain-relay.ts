import { setTimeout as delay } from 'node:timers/promises'
import { AttestorError, opidexAbi, type SealedReport } from '@opidex/protocol'
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  http,
  type Account,
  type Address,
  type Hex,
  type WriteContractParameters,
} from 'viem'
import type { EmailProfileRelay, ReportRelay } from './types.ts'

/** How long a transaction may take to show up after the node's answer to it was lost. */
const LOST_ANSWER_MS = 3_000

/** Opens email profiles and sends payment reports from one shared address that pays the gas. */
export class ChainRelay implements EmailProfileRelay, ReportRelay {
  readonly #contract: Address
  readonly #sender: Account | Address
  readonly #public
  readonly #wallet
  #lastSend: Promise<unknown> = Promise.resolve()

  constructor(rpcUrl: string, contract: Address, sender: Account | Address) {
    this.#contract = contract
    this.#sender = sender
    this.#public = createPublicClient({ transport: http(rpcUrl), pollingInterval: 100 })
    this.#wallet = createWalletClient({ account: sender, transport: http(rpcUrl) })
  }

  async open(emailId: Hex, signature: Hex): Promise<void> {
    await this.#send(
      () =>
        this.#public.simulateContract({
          address: this.#contract,
          abi: opidexAbi,
          account: this.#sender,
          functionName: 'openEmailProfile',
          args: [emailId, signature],
        }),
      async () => (await this.#public.readContract({
          address: this.#contract,
          abi: opidexAbi,
          functionName: 'getEmailProfile',
          args: [emailId],
        })).openedAt !== 0n,
    )
  }

  async report({ reportId, deadlineWeek, mocked, sealedReport }: SealedReport, signature: Hex): Promise<void> {
    await this.#send(
      () =>
        this.#public.simulateContract({
          address: this.#contract,
          abi: opidexAbi,
          account: this.#sender,
          functionName: 'reportTransaction',
          args: [reportId, deadlineWeek, mocked, sealedReport, signature],
        }),
      async () =>
        (await this.#public.readContract({
          address: this.#contract,
          abi: opidexAbi,
          functionName: 'reportDeadlineWeek',
          args: [reportId],
        })) !== 0,
    )
  }

  /**
   * Sends a change that anyone may have made already, which is just as good. `isDone` tells whether the chain holds it,
   * so neither a lost race nor a lost answer from the node counts as a failure.
   */
  async #send(simulate: () => Promise<{ request: unknown }>, isDone: () => Promise<boolean>): Promise<void> {
    try {
      const hash = await this.#inTurn(async () =>
        this.#wallet.writeContract({ ...((await simulate()).request as WriteContractParameters), chain: null }),
      )
      const { status } = await this.#public.waitForTransactionReceipt({ hash })
      if (status !== 'success') throw new Error(`Relay transaction ${hash} reverted`)
    } catch (error) {
      // A contract that refuses has sent nothing. Any other failure can hide a transaction that is not mined yet.
      const deadline = Date.now() + (revertOf(error) ? 0 : LOST_ANSWER_MS)
      while (!(await isDone().catch(refuse))) {
        if (Date.now() >= deadline) refuse(error)
        await delay(200)
      }
    }
  }

  /** Everyone shares one sending address, so sends that overlap would pick the same nonce and fail. */
  #inTurn<T>(send: () => Promise<T>): Promise<T> {
    const turn = this.#lastSend.then(send)
    this.#lastSend = turn.catch(() => undefined)
    return turn
  }
}

/** Names a wrong signature as a refusal. Anything else is a fault. */
function refuse(error: unknown): never {
  const name = revertOf(error)?.data?.errorName
  if (name === 'InvalidAttestation') {
    throw new AttestorError('INVALID_ATTESTATION', 'This was not signed by the attestor of this contract')
  }
  // This reaches the log. viem's messages can hold the calldata, so keep only names.
  throw error instanceof BaseError ? new Error(`Relay failed: ${error.name}, ${name ?? error.walk().name}`) : error
}

function revertOf(error: unknown): ContractFunctionRevertedError | null {
  const cause = error instanceof BaseError && error.walk((inner) => inner instanceof ContractFunctionRevertedError)
  return cause instanceof ContractFunctionRevertedError ? cause : null
}
