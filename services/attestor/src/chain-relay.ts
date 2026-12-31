import { AttestorError, opidexAbi, type AttestorErrorCode, type EmailClaim } from '@opidex/protocol'
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  http,
  zeroHash,
  type Account,
  type Address,
  type Hex,
  type WriteContractParameters,
} from 'viem'
import type { EmailProfileRelay } from './types.ts'

const REFUSALS: Record<string, [AttestorErrorCode, string]> = {
  WrongClaimNumber: ['CLAIM_CONFLICT', 'This email account was claimed in the meantime. Try again'],
  ClaimCodeExpired: ['CLAIM_EXPIRED', 'This claim took too long. Start again, and send a new message'],
  InvalidEmailProof: ['EMAIL_NOT_VERIFIED', 'This does not prove that you control the email account'],
  InvalidAttestation: ['INVALID_ATTESTATION', 'This email was not prepared by the attestor of this contract'],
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
    try {
      await this.#send(() =>
        this.#public.simulateContract({
          address: this.#contract,
          abi: opidexAbi,
          account: this.#sender,
          functionName: 'openEmailProfile',
          args: [emailId, signature],
        }),
        () => this.#isOpen(emailId),
      )
    } catch (error) {
      // The profile may be open already, which is just as good.
      if (!(await this.#isOpen(emailId))) throw error
    }
  }

  claim(claim: EmailClaim, signature: Hex, proof: Hex): Promise<void> {
    return this.#send(() =>
      this.#public.simulateContract({
        address: this.#contract,
        abi: opidexAbi,
        account: this.#sender,
        functionName: 'claimEmail',
        args: [claim, signature, proof],
      }),
      async () => (await this.#read(claim.emailId)).commitment === claim.commitment,
    )
  }

  release(emailId: Hex, ownerHash: Hex, releaseKey: Hex): Promise<void> {
    return this.#send(() =>
      this.#public.simulateContract({
        address: this.#contract,
        abi: opidexAbi,
        account: this.#sender,
        functionName: 'releaseEmail',
        args: [emailId, ownerHash, releaseKey],
      }),
      async () => (await this.#read(emailId)).commitment === zeroHash,
    )
  }

  async #isOpen(emailId: Hex): Promise<boolean> {
    return (await this.#read(emailId)).openedAt !== 0n
  }

  #read(emailId: Hex) {
    return this.#public.readContract({
      address: this.#contract,
      abi: opidexAbi,
      functionName: 'getEmailProfile',
      args: [emailId],
    })
  }

  /** `isDone` tells whether the chain already holds the wanted result. */
  async #send(simulate: () => Promise<{ request: unknown }>, isDone: () => Promise<boolean>): Promise<void> {
    const hash = await this.#inTurn(async () => {
      const { request } = await simulate().catch(refuse)
      return this.#wallet
        .writeContract({ ...(request as WriteContractParameters), chain: null })
        .catch((error: unknown) => settle(error, simulate, isDone))
    })
    if (!hash) return
    const receipt = await this.#public.waitForTransactionReceipt({ hash })
    if (receipt.status !== 'success') await settle(new Error(`Relay transaction ${hash} reverted`), simulate, isDone)
  }

  /** Everyone shares one sending address, so sends that overlap would pick the same nonce and fail. */
  #inTurn<T>(send: () => Promise<T>): Promise<T> {
    const turn = this.#lastSend.then(send)
    this.#lastSend = turn.catch(() => undefined)
    return turn
  }
}

/**
 * Handles a send that failed after its simulation passed. The node may have accepted it and only its answer was
 * lost, which counts as success. Otherwise another transaction won a race, and simulating again names the reason.
 */
async function settle(
  error: unknown,
  simulate: () => Promise<unknown>,
  isDone: () => Promise<boolean>,
): Promise<undefined> {
  if (await isDone().catch(refuse)) return undefined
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
  // This reaches the log. viem's messages can hold the calldata, with the release key, so keep only names.
  throw error instanceof BaseError ? new Error(`Relay failed: ${error.name}, ${name ?? error.walk().name}`) : error
}
