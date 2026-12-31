import { AttestorError, opidexAbi, type AttestorErrorCode } from '@opidex/protocol'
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
import type { EmailProfileRelay, SignedEmailClaim } from './types.ts'

const REFUSALS: Record<string, [AttestorErrorCode, string]> = {
  WrongClaimNumber: ['CLAIM_CONFLICT', 'This email account was claimed in the meantime. Try again'],
  EmailNotClaimed: ['EMAIL_NOT_CLAIMED', 'This email account is not claimed'],
  WrongEmailOwner: ['WRONG_EMAIL_OWNER', 'Your profile does not hold this email account'],
}

/** Sends email profile transactions from one shared address that pays the gas. */
export class ChainRelay implements EmailProfileRelay {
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
    if (await this.#isOpen(emailId)) return
    try {
      await this.#send(() =>
        this.#public.simulateContract({
          address: this.#contract,
          abi: opidexAbi,
          account: this.#sender,
          functionName: 'openEmailProfile',
          args: [emailId, signature],
        }),
      )
    } catch (error) {
      // Someone else may have opened the same profile first, which is just as good.
      if (!(await this.#isOpen(emailId))) throw error
    }
  }

  claim(claim: SignedEmailClaim, signature: Hex): Promise<void> {
    return this.#send(() =>
      this.#public.simulateContract({
        address: this.#contract,
        abi: opidexAbi,
        account: this.#sender,
        functionName: 'claimEmail',
        args: [claim, signature],
      }),
    )
  }

  release(emailId: Hex, ownerHash: Hex): Promise<void> {
    return this.#send(() =>
      this.#public.simulateContract({
        address: this.#contract,
        abi: opidexAbi,
        account: this.#sender,
        functionName: 'releaseEmail',
        args: [emailId, ownerHash],
      }),
    )
  }

  async #isOpen(emailId: Hex): Promise<boolean> {
    const { openedAt } = await this.#public.readContract({
      address: this.#contract,
      abi: opidexAbi,
      functionName: 'getEmailProfile',
      args: [emailId],
    })
    return openedAt !== 0n
  }

  async #send(simulate: () => Promise<{ request: unknown }>): Promise<void> {
    const hash = await this.#inTurn(async () => {
      const { request } = await simulate().catch(refuse)
      return this.#wallet
        .writeContract({ ...(request as WriteContractParameters), chain: null })
        .catch((error: unknown) => explain(simulate, error))
    })
    const receipt = await this.#public.waitForTransactionReceipt({ hash })
    if (receipt.status !== 'success') await explain(simulate, new Error(`Relay transaction ${hash} reverted`))
  }

  /** Everyone shares one sending address, so sends that overlap would pick the same nonce and fail. */
  #inTurn<T>(send: () => Promise<T>): Promise<T> {
    const turn = this.#lastSend.then(send)
    this.#lastSend = turn.catch(() => undefined)
    return turn
  }
}

/** Another transaction can win a race after the first simulation. Simulating again names the reason. */
async function explain(simulate: () => Promise<unknown>, error: unknown): Promise<never> {
  await simulate().catch(refuse)
  return refuse(error)
}

/** Turns the reverts a user can cause into refusals. Anything else is a fault. */
function refuse(error: unknown): never {
  const revert =
    error instanceof BaseError ? error.walk((cause) => cause instanceof ContractFunctionRevertedError) : null
  const name = revert instanceof ContractFunctionRevertedError ? revert.data?.errorName : undefined
  const refusal = name ? REFUSALS[name] : undefined
  if (refusal) throw new AttestorError(...refusal)
  // viem's full message holds the calldata, with the signature and owner hash. This one reaches the log.
  throw error instanceof BaseError ? new Error(`Relay failed: ${error.shortMessage}`) : error
}
